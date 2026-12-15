/* Capture mono PCM without playing the microphone back through the speakers. */
class AudioDataCapture extends AudioWorkletProcessor {
  constructor({ processorOptions = {} } = {}) {
    super();
    this.mode = processorOptions.mode || 'auto';
    this.method = processorOptions.method || 'fsk';
    this.buffer = new Int16Array(4096);
    this.used = 0;
    this.level = 0;
    this.running = true;
    this.samples = 0;
    this.maxSamples = Math.floor(sampleRate * 40);
    this.toneSamples = 0;
    this.lastToneSample = 0;
    // The twelve aisense-audio-v2 tones of each band: audible, high, ultrasound. A 128-sample block cannot tell
    // tones 200 Hz apart, but one of them still carries most of the energy, and so does a v1 tone.
    const dtmf = this.method === 'dtmf';
    const keyed = dtmf || this.method === 'ook' || this.method === 'morse';
    const frequencies = dtmf
      ? [0, 13200, 17900].flatMap(offset => [697, 770, 852, 941, 1209, 1336, 1477, 1633].map(f => offset + f))
      : keyed ? [600, 13600, 20400]
      : [800, 14000, 18000].flatMap(start => Array.from({ length: 12 }, (_, i) => start + 200 * i));
    this.coefficients = frequencies.map(frequency => 2 * Math.cos(2 * Math.PI * frequency / sampleRate));
    // Short pulses need a narrower frequency test than the 128-frame FSK blocks.
    // A single Morse dot lasts 60 ms and a single keypad symbol lasts 100 ms.
    if (keyed) {
      const size = Math.round(sampleRate * (dtmf ? .020 : .005));
      this.low = new Float32Array(size);
      this.high = new Float32Array(size);
      this.fill = this.lowEnergy = this.highEnergy = this.run = 0;
    }
    this.history = new Float64Array(4); // The last four input samples, for the high-pass filter.
    this.highpassed = new Float32Array(128);
    this.port.onmessage = event => {
      if (event.data === 'stop') {
        this.running = false;
        this.flush();
        this.port.postMessage({ stopped: true });
      }
    };
  }

  flush() {
    if (!this.used) return;
    const pcm = this.buffer.slice(0, this.used);
    this.port.postMessage({ pcm, level: this.level, toneSamples: this.toneSamples, lastToneSample: this.lastToneSample }, [pcm.buffer]);
    this.used = 0;
    this.level = 0;
  }

  // Goertzel power relative to block energy. Dual tones split their power between two peaks.
  hasTone(samples, length, energy, first, count = 12, threshold = .22) {
    if (energy / length <= 0.000009) return false;
    for (let k = first; k < first + count; k++) {
      const coefficient = this.coefficients[k];
      let previous = 0, before = 0;
      for (let i = 0; i < length; i++) {
        const next = samples[i] + coefficient * previous - before;
        before = previous; previous = next;
      }
      const power = previous * previous + before * before - coefficient * previous * before;
      if (power / (energy * length) > threshold) return true;
    }
    return false;
  }

  keyedBand(samples, energy, band) {
    if (this.method === 'dtmf') {
      // Both a keypad row and a column must be present in this same 20 ms window.
      return this.hasTone(samples, samples.length, energy, 8 * band, 4, .1)
        && this.hasTone(samples, samples.length, energy, 8 * band + 4, 4, .1);
    }
    return this.hasTone(samples, samples.length, energy, band, 1);
  }

  scanKeys(channel, frames) {
    for (let i = 0; i < frames; i++) {
      this.low[this.fill] = channel[i];
      this.high[this.fill++] = this.highpassed[i];
      this.lowEnergy += channel[i] * channel[i];
      this.highEnergy += this.highpassed[i] * this.highpassed[i];
      if (this.fill !== this.low.length) continue;
      const auto = this.mode === 'auto';
      const heard = ((auto || this.mode === 'audible') && this.keyedBand(this.low, this.lowEnergy, 0))
        || ((auto || this.mode === 'high') && this.keyedBand(this.high, this.highEnergy, 1))
        || ((auto || this.mode === 'ultrasound') && this.keyedBand(this.high, this.highEnergy, 2));
      if (heard) {
        this.lastToneSample = this.samples + i + 1;
        this.run += this.fill;
        // For a single dot/key, require sustained activity instead of adding unrelated clicks.
        this.toneSamples = this.method === 'ook' ? this.toneSamples + this.fill : Math.max(this.toneSamples, this.run);
      } else {
        this.run = 0;
      }
      this.fill = this.lowEnergy = this.highEnergy = 0;
    }
  }

  process(inputs) {
    if (!this.running) return false;
    const channels = inputs[0];
    if (!channels || !channels.length) return true;
    // Keep the strongest channel. Averaging opposite-phase stereo would erase
    // the data tones when a device ignores the requested mono constraint.
    let channel = channels[0];
    let energy = -1;
    for (const candidate of channels) {
      let candidateEnergy = 0;
      for (const value of candidate) candidateEnergy += value * value;
      if (candidateEnergy > energy) { channel = candidate; energy = candidateEnergy; }
    }
    const frames = Math.min(channel.length, this.maxSamples - this.samples);
    // High tones are judged after a fourth-order difference, (1 - z^-1)^4, as
    // on the server, so room noise and hum cannot hide a weak 15 or 19 kHz tone.
    if (this.highpassed.length < channel.length) this.highpassed = new Float32Array(channel.length);
    const history = this.history;
    let x1 = history[0], x2 = history[1], x3 = history[2], x4 = history[3];
    let highEnergy = 0;
    for (let i = 0; i < channel.length; i++) {
      const value = channel[i];
      const filtered = value - 4 * x1 + 6 * x2 - 4 * x3 + x4;
      x4 = x3; x3 = x2; x2 = x1; x1 = value;
      this.highpassed[i] = filtered;
      highEnergy += filtered * filtered;
    }
    history[0] = x1; history[1] = x2; history[2] = x3; history[3] = x4;
    // Detect activity only. The server decodes the recording. The hopped-tone
    // banks also cover the AFSK pairs and successive sections of a chirp.
    const auto = this.mode === 'auto';
    if (this.low) {
      this.scanKeys(channel, frames);
    } else if (((auto || this.mode === 'audible') && this.hasTone(channel, channel.length, energy, 0))
      || ((auto || this.mode === 'high') && this.hasTone(this.highpassed, channel.length, highEnergy, 12))
      || ((auto || this.mode === 'ultrasound') && this.hasTone(this.highpassed, channel.length, highEnergy, 24))) {
      this.toneSamples += frames;
      this.lastToneSample = this.samples + frames;
    }
    for (let i = 0; i < frames; i++) {
      const sample = Math.max(-1, Math.min(1, channel[i]));
      this.level = Math.max(this.level, Math.abs(sample));
      this.buffer[this.used++] = Math.round(sample * (sample < 0 ? 32768 : 32767));
      this.samples++;
      if (this.used === this.buffer.length) this.flush();
    }
    if (this.samples >= this.maxSamples) {
      this.running = false;
      this.flush();
      this.port.postMessage({ limit: true });
      return false;
    }
    return true;
  }
}

registerProcessor('audio-data-capture', AudioDataCapture);
