'use strict';
// No microphone, API call or production data is used by this test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const base = path.join(__dirname, '../web');
const source = fs.readFileSync(path.join(base, 'assets/audio-data.js'), 'utf8');
const core = require(path.join(base, 'assets/audio-data.js'));

test('UTF-8 and strict Base64 preserve binary bytes', () => {
  assert.equal(core.inputBytes('\u00e6'.repeat(64), 'utf8').length, 128);
  assert.deepEqual([...core.inputBytes('AAECA/8=', 'base64')], [0, 1, 2, 3, 255]);
  for (const bad of ['A', 'YQ', 'YR==', 'YQ==\n', '!!!!', 'YQ--']) assert.throws(() => core.inputBytes(bad, 'base64'));
});

test('WAV has exact PCM16 samples, little-endian headers and correct size', () => {
  for (const rate of [44100, 48000]) {
    const bytes = Buffer.from(core.wavFromChunks([new Int16Array([-32768, -1]), new Int16Array([0, 1, 32767])], rate));
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
    assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
    assert.equal(bytes.readUInt32LE(24), rate);
    assert.equal(bytes.readUInt16LE(22), 1);
    assert.equal(bytes.readUInt16LE(34), 16);
    assert.equal(bytes.readUInt32LE(40), 10);
    assert.deepEqual(Array.from({ length: 5 }, (_, i) => bytes.readInt16LE(44 + 2 * i)), [-32768, -1, 0, 1, 32767]);
  }
  assert.throws(() => core.wavFromChunks([], 48000));
  assert.throws(() => core.wavFromChunks([new Int16Array(1)], 96000));
  assert.throws(() => core.wavFromChunks([new Int16Array(48000 * 40 + 1)], 48000));
  assert.throws(() => core.validateFile({ size: 8 * 1024 * 1024 + 1 }));
  assert.throws(() => core.validateFile(null));
});

test('worklet preserves opposite-phase stereo, clips samples, sends the tail and stops', () => {
  let Processor;
  const posts = [];
  vm.runInNewContext(fs.readFileSync(path.join(base, 'assets/audio-capture-worklet.js'), 'utf8'), {
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: value => posts.push(value) }; } },
    registerProcessor(name, value) { assert.equal(name, 'audio-data-capture'); Processor = value; },
    Int16Array, Math, sampleRate: 48000
  });
  const processor = new Processor();
  processor.process([[Float32Array.from([1, -1, .5]), Float32Array.from([-1, 1, -.5])]]);
  assert.equal(posts.length, 0);
  processor.port.onmessage({ data: 'stop' });
  assert.deepEqual([...posts[0].pcm], [32767, -32768, 16384]);
  assert.equal(posts[0].level, 1);
  assert.equal(posts[1].stopped, true);
  assert.equal(processor.process([]), false);
});

test('worklet enforces its own sample ceiling when the main thread does not respond', () => {
  let Processor;
  const posts = [];
  vm.runInNewContext(fs.readFileSync(path.join(base, 'assets/audio-capture-worklet.js'), 'utf8'), {
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: value => posts.push(value) }; } },
    registerProcessor(name, value) { Processor = value; }, Int16Array, Math, sampleRate: 48000
  });
  const processor = new Processor();
  assert.equal(processor.maxSamples, 48000 * 40);
  processor.maxSamples = 130;
  assert.equal(processor.process([[new Float32Array(128)]]), true);
  assert.equal(processor.process([[new Float32Array(128)]]), false);
  assert.equal(posts[0].pcm.length, 130);
  assert.equal(posts[1].limit, true);
  assert.equal(processor.process([[new Float32Array(128)]]), false);
});

test('worklet detects actual data tones for automatic stop, not silence', () => {
  let Processor;
  vm.runInNewContext(fs.readFileSync(path.join(base, 'assets/audio-capture-worklet.js'), 'utf8'), {
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage() {} }; } },
    registerProcessor(name, value) { Processor = value; }, Int16Array, Math, sampleRate: 48000
  });
  // The v2 tones of all three bands, and the v1 ultrasound tones that are not on the v2 grid.
  for (const frequency of [...Array.from({ length: 12 }, (_, k) => 800 + 200 * k), ...Array.from({ length: 12 }, (_, k) => 14000 + 200 * k),
    ...Array.from({ length: 12 }, (_, k) => 18000 + 200 * k), 18500, 18900, 19300, 19700]) {
    const processor = new Processor();
    for (let block = 0; block < 400; block++) processor.process([[Float32Array.from({ length: 128 }, (_, i) => .25 * Math.sin(2 * Math.PI * frequency * (block * 128 + i) / 48000))]]);
    assert.ok(processor.toneSamples >= 48000);
    const last = processor.lastToneSample;
    for (let i = 0; i < 40; i++) processor.process([[new Float32Array(128)]]);
    assert.equal(processor.lastToneSample, last);
  }
});

test('worklet hears a weak high tone under louder low room noise, and the noise alone is not a tone', () => {
  let Processor;
  vm.runInNewContext(fs.readFileSync(path.join(base, 'assets/audio-capture-worklet.js'), 'utf8'), {
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage() {} }; } },
    registerProcessor(name, value) { Processor = value; }, Int16Array, Math, sampleRate: 48000
  });
  // Speakers can reproduce 15 to 20 kHz far weaker than 2 kHz, so the tone sits 23 dB
  // under brown noise and 50 Hz hum, as a microphone hears a room.
  let seed = 7919, walk = 0;
  const room = n => {
    seed = (seed * 48271) % 2147483647;
    walk = 0.995 * walk + (seed / 1073741823.5 - 1);
    return 0.1 * (walk / 5.78 + 0.5 * Math.sin(2 * Math.PI * 50 * n / 48000));
  };
  // Auto-stop needs a second of tone over a message of at least 4.3 s, and no 1.2 s without one. A weak tone at
  // the low edge of the high band (14 kHz) is heard in about nine blocks of ten here, which is plenty, so ask
  // for three of four and no gap longer than 0.1 s.
  for (const frequency of [14000, 14600, 15200, 16200, 18000, 18800, 19600, 20200]) {
    const processor = new Processor();
    let gap = 0, longest = 0;
    for (let block = 0; block < 400; block++) {
      const before = processor.toneSamples;
      processor.process([[Float32Array.from({ length: 128 }, (_, i) => {
        const n = block * 128 + i;
        return room(n) + .01 * Math.sin(2 * Math.PI * frequency * n / 48000);
      })]]);
      gap = processor.toneSamples > before ? 0 : gap + 128;
      longest = Math.max(longest, gap);
    }
    assert.ok(processor.toneSamples >= 0.75 * 400 * 128, frequency + ' Hz heard in ' + processor.toneSamples + ' of 51200 samples');
    assert.ok(longest < 4800, frequency + ' Hz left a gap of ' + longest + ' samples');
  }
  const quiet = new Processor();
  for (let block = 0; block < 400; block++) quiet.process([[Float32Array.from({ length: 128 }, (_, i) => room(block * 128 + i))]]);
  assert.ok(quiet.toneSamples < 4800);
});

test('auto-stop sees one Morse dot, on/off bits and a DTMF pair in each band at both sample rates', () => {
  for (const sampleRate of [44100, 48000]) {
    let Processor;
    vm.runInNewContext(fs.readFileSync(path.join(base, 'assets/audio-capture-worklet.js'), 'utf8'), {
      AudioWorkletProcessor: class { constructor() { this.port = { postMessage() {} }; } },
      registerProcessor(name, value) { Processor = value; }, Int16Array, Math, sampleRate
    });
    function measure(method, mode, hz, other = 0) {
      const processor = new Processor({ processorOptions: { method, mode } });
      const duration = method === 'morse' ? .06 : method === 'dtmf' ? .1 : 1.2;
      for (let i = 0; i < (duration + .05) * sampleRate; i += 128) {
        const samples = Float32Array.from({ length: 128 }, (_, j) => {
          const t = (i + j - 113) / sampleRate;
          if (t < 0 || t >= duration || (method === 'ook' && Math.floor(t * 100) % 2)) return 0;
          return .17 * (Math.sin(2 * Math.PI * hz * t) + Math.sin(2 * Math.PI * other * t));
        });
        processor.process([[samples]]);
      }
      return processor.toneSamples / sampleRate;
    }
    for (const [band, frequency, offset] of [['audible', 600, 0], ['high', 13600, 13200], ['ultrasound', 20400, 17900]]) {
      for (const mode of [band, 'auto']) {
        assert.ok(measure('morse', mode, frequency) >= .035, mode + ' dot');
        assert.ok(measure('ook', mode, frequency) >= .45, mode + ' on/off');
        assert.ok(measure('dtmf', mode, offset + 697, offset + 1209) >= .04, mode + ' pair');
        assert.ok(measure('dtmf', mode, offset + 697) < .04, mode + ' row only');
      }
    }
    assert.equal(measure('morse', 'high', 600), 0);
    assert.equal(measure('morse', 'audible', 800), 0);
  }
});

function browser(direction, fetcher, options = {}) {
  const html = fs.readFileSync(path.join(base, `free-public-api-audio-${direction}-api-endpoint.html`), 'utf8');
  const elements = {};
  for (const match of html.matchAll(/\bid="([^"]+)"[^>]*>([^<]*)/g)) {
    elements[match[1]] = { value: '', textContent: match[2], dataset: {}, hidden: true, disabled: false, files: [], listeners: {},
      pause() {}, load() {}, play() {}, click() {}, removeAttribute() {}, addEventListener(name, fn) { this.listeners[name] = fn; } };
  }
  // The player as a browser drives it: play and pause say so, and options.refusePlay is a browser that wants a press first.
  const player = elements['audio-player'];
  const plays = [];
  if (player) {
    player.play = async () => {
      if (options.refusePlay && options.refusePlay()) throw Object.assign(new Error('refused'), { name: 'NotAllowedError' });
      player.ended = false;
      plays.push(player.src);
      player.listeners.play();
    };
    player.pause = () => player.listeners.pause();
  }
  const idle = [...html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*data-idle-control[^>]*>/g)].map(m => elements[m[1]]);
  const lab = { dataset: { audioTool: direction }, querySelectorAll: () => idle };
  elements['audio-method'].value = 'fsk';
  elements['audio-mode'].value = direction === 'encode' ? 'audible' : 'auto';
  if (elements['audio-data']) elements['audio-data'].value = 'Hello';
  if (elements['audio-input-encoding']) elements['audio-input-encoding'].value = 'utf8';
  const listeners = {};
  const calls = [];
  const nodes = [];
  const contexts = [];
  const revoked = [];
  const timers = new Map();
  let serial = 0;
  let stopped = 0;
  let micCalls = 0;
  const stream = { getTracks: () => [{ stop() { stopped++; }, addEventListener() {} }] };
  class Context {
    constructor() { this.sampleRate = 48000; this.state = 'suspended'; this.destination = {}; this.audioWorklet = { addModule: async url => assert.match(url, /audio-capture-worklet/) }; contexts.push(this); }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  }
  class Worklet {
    constructor(context, name, config) {
      this.options = config.processorOptions;
      this.port = { onmessage: null, postMessage: message => { if (message === 'stop' && this.port.onmessage) this.port.onmessage({ data: { stopped: true } }); }, close() {} };
      nodes.push(this);
    }
    connect() {}
    disconnect() {}
  }
  const clock = { now: 1e12 };
  const window = { AudioContext: Context, AudioWorkletNode: Worklet, isSecureContext: options.secure !== false,
    addEventListener(name, fn) { (listeners[name] ||= []).push(fn); } };
  vm.runInNewContext(source, {
    window, AudioWorkletNode: Worklet, document: { querySelector: () => lab, getElementById: id => elements[id] },
    navigator: { mediaDevices: { getUserMedia: async settings => { micCalls++; assert.equal(settings.audio.echoCancellation, false); return options.permission ? options.permission() : stream; } } },
    fetch: async (url, settings) => { calls.push({ url, settings }); if (!fetcher) throw new Error('Unexpected network'); return fetcher(url, settings); },
    URL: { createObjectURL: () => 'blob:test-' + (++serial), revokeObjectURL: url => revoked.push(url) },
    TextEncoder, Uint8Array, Int16Array, ArrayBuffer, DataView, Blob, AbortController, atob, btoa, Date: { now: () => clock.now },
    setTimeout(fn, delay) { const id = ++serial; timers.set(id, { fn, delay }); return id; }, clearTimeout(id) { timers.delete(id); },
    console
  });
  return { elements, calls, contexts, nodes, revoked, timers, stream, player, plays, clock,
    get stopped() { return stopped; }, get micCalls() { return micCalls; },
    fire(id, name = 'click', event = { preventDefault() {} }) { return elements[id].listeners[name](event); },
    key(key) { return elements['audio-keypad'].listeners.click({ target: { dataset: { key } } }); },
    async event(name, arg = {}) { for (const listener of listeners[name] || []) await listener(arg); },
    emit(samples) { nodes[0].port.onmessage({ data: { pcm: samples, level: .25 } }); }
  };
}
test('the level meter reads the peak in decibels from -60 to 0 dBFS', () => {
  assert.equal(core.meterValue(0), 0);
  assert.equal(core.meterValue(-1), 0);
  assert.equal(core.meterValue(Number.NaN), 0);
  assert.equal(core.meterValue(0.0001), 0);
  assert.equal(core.meterValue(0.001), 0);
  assert.equal(core.meterValue(1), 1);
  assert.equal(core.meterValue(2), 1);
  assert.ok(Math.abs(core.meterValue(10 ** -1.5) - 0.5) < 1e-12);
  // A high tone at -35 dBFS, which a linear meter shows as 2 %.
  assert.ok(Math.abs(core.meterValue(10 ** -1.75) - 25 / 60) < 1e-12);
});

test('tones are none, heard or ended, and a click is not a message', () => {
  const rate = 48000;
  assert.equal(core.toneState(0, 0, rate, rate), 'none');
  assert.equal(core.toneState(rate * 0.05, rate, rate * 1.01, rate), 'none');
  assert.equal(core.toneState(rate * 0.2, rate, rate * 1.2, rate), 'hearing');
  assert.equal(core.toneState(rate * 2, rate, rate * 1.6, rate), 'ended');
});

const json = body => ({ ok: true, json: async () => body });
const wav = () => ({ ok: true, headers: { get: () => 'audio/wav' }, blob: async () => new Blob([core.wavFromChunks([new Int16Array(16)], 48000)], { type: 'audio/wav' }) });

test('the receiver shows when it hears tones and says so once', async () => {
  const page = browser('decode', () => json({ data_base64: 'QQ==', byte_length: 1, text: 'A' }));
  page.elements['audio-auto-stop'].checked = true;
  await page.fire('audio-listen');
  assert.equal(page.elements['audio-tones'].textContent, 'No tones yet');
  page.nodes[0].port.onmessage({ data: { pcm: new Int16Array(4800), level: .3, toneSamples: 9600, lastToneSample: 4800 } });
  assert.equal(page.elements['audio-tones'].dataset.state, 'hearing');
  assert.match(page.elements['audio-status'].textContent, /^Hearing tones\. Decoding starts after they end\.$/);
  page.elements['audio-status'].textContent = 'unchanged';
  page.nodes[0].port.onmessage({ data: { pcm: new Int16Array(4800), level: .3, toneSamples: 14400, lastToneSample: 9600 } });
  assert.equal(page.elements['audio-status'].textContent, 'unchanged', 'said once, not for every chunk');
  page.nodes[0].port.onmessage({ data: { pcm: new Int16Array(48000), level: .01, toneSamples: 14400, lastToneSample: 9600 } });
  assert.equal(page.elements['audio-tones'].textContent, 'Tones ended');
  await page.fire('audio-cancel');
});

test('a badge that says Hearing tones when listening is cancelled says Tones ended', async () => {
  const page = browser('decode', () => json({ data_base64: 'QQ==', byte_length: 1, text: 'A' }));
  await page.fire('audio-listen');
  page.nodes[0].port.onmessage({ data: { pcm: new Int16Array(4800), level: .3, toneSamples: 9600, lastToneSample: 4800 } });
  assert.equal(page.elements['audio-tones'].dataset.state, 'hearing');
  await page.fire('audio-cancel');
  assert.equal(page.elements['audio-tones'].textContent, 'Tones ended');
  assert.equal(page.calls.length, 0, 'cancel sends nothing');
});

test('sender does nothing before a press, counts bytes and uses JSON', async () => {
  const page = browser('encode', wav);
  assert.equal(page.calls.length, 0);
  assert.equal(page.plays.length, 0);
  await page.fire('audio-encode-form', 'submit');
  assert.equal(page.calls[0].url, 'https://aisenseapi.com/services/v1/audio_encode');
  assert.deepEqual(JSON.parse(page.calls[0].settings.body), { data: 'Hello', input_encoding: 'utf8', mode: 'audible' });
  assert.equal(page.elements['audio-output'].hidden, false);
  page.elements['audio-data'].value = '\u00e6'.repeat(65);
  page.fire('audio-data', 'input');
  await page.fire('audio-encode-form', 'submit');
  assert.equal(page.calls.length, 1);
  assert.equal(page.plays.length, 1);
  assert.match(page.elements['audio-status'].textContent, /128 bytes/);
  await page.event('pagehide');
  assert.equal(page.revoked.length, 1);
});

test('one press makes the sound and plays it, and the same button stops it and plays it again', async () => {
  const page = browser('encode', wav);
  const { 'audio-play': button, 'audio-status': status } = page.elements;
  const press = after => { page.clock.now += after; return page.fire('audio-encode-form', 'submit'); };
  await press(0);
  assert.deepEqual(page.plays, [page.player.src]);
  assert.equal(button.textContent, 'Stop');
  await press(200);
  assert.equal(button.textContent, 'Stop', 'the second click of a double click stops nothing');
  await press(400);
  assert.equal(button.textContent, 'Play again');
  await press(200);
  assert.equal(button.textContent, 'Play again', 'and does not start again what the first one stopped');
  assert.match(status.textContent, /^Stopped/);
  page.player.currentTime = 3;
  await press(400);
  assert.equal(page.player.currentTime, 0);
  assert.equal(page.plays.length, 2);
  page.player.ended = true;
  page.fire('audio-player', 'pause');
  page.fire('audio-player', 'ended');
  assert.equal(button.textContent, 'Play again');
  assert.match(status.textContent, /^Not received\?/);
  assert.equal(page.calls.length, 1, 'an unchanged message is made once');
  page.elements['audio-data'].value = 'Other';
  page.fire('audio-data', 'input');
  assert.equal(button.textContent, 'Play sound');
  await press(600);
  assert.equal(page.calls.length, 2);
  assert.equal(page.plays.length, 3);
});

test('a sound the browser will not start is ready behind the same button', async () => {
  let refuse = true;
  const page = browser('encode', wav, { refusePlay: () => refuse });
  await page.fire('audio-encode-form', 'submit');
  assert.equal(page.elements['audio-output'].hidden, false);
  assert.match(page.elements['audio-status'].textContent, /^The sound is ready\. Press Play sound/);
  refuse = false;
  await page.fire('audio-encode-form', 'submit');
  assert.equal(page.plays.length, 1);
  assert.equal(page.calls.length, 1);
});

test('Download WAV makes the sound when there is none, never plays it, and is a plain link after that', async () => {
  const page = browser('encode', wav);
  const link = page.elements['audio-download'];
  const press = () => { let stopped = false; const done = page.fire('audio-download', 'click', { preventDefault() { stopped = true; } }); return Promise.resolve(done).then(() => stopped); };
  let saved = 0;
  link.click = () => saved++;
  assert.equal(await press(), true);
  assert.equal(saved, 1);
  assert.match(link.href, /^blob:/);
  assert.equal(await press(), false);
  assert.equal(page.calls.length, 1);
  assert.equal(page.plays.length, 0);
  const broken = browser('encode', () => ({ ok: false, status: 503, json: async () => ({ error: 'Not now.' }) }));
  broken.elements['audio-download'].click = () => assert.fail('nothing to save');
  await broken.fire('audio-download');
  assert.match(broken.elements['audio-status'].textContent, /Not now/);
});

test('new sender methods preserve the chosen band and restore the binary input after text-only methods', async () => {
  const page = browser('encode', wav);
  const fields = page.elements;
  fields['audio-mode'].value = 'ultrasound';
  fields['audio-input-encoding'].value = 'base64';
  await page.fire('audio-input-encoding', 'change');
  for (const method of ['chirp', 'morse', 'dtmf', 'ook', 'afsk']) {
    const textOnly = ['morse', 'dtmf'].includes(method);
    fields['audio-method'].value = method;
    await page.fire('audio-method', 'change');
    assert.equal(fields['audio-output'].hidden, true);
    assert.match(fields['audio-mode-note'].textContent, /experimental/);
    const data = textOnly ? '99' : 'AAECA/8=';
    fields['audio-data'].value = data;
    await page.fire('audio-encode-form', 'submit');
    assert.deepEqual(JSON.parse(page.calls.at(-1).settings.body), {
      method, mode: 'ultrasound', input_encoding: textOnly ? 'utf8' : 'base64', data
    });
    assert.equal(fields['audio-input-encoding'].disabled, textOnly);
    assert.equal(fields['audio-output'].hidden, false);
  }
});

test('keypad accepts taps without playing or submitting, preserves drafts and blocks invalid text', async () => {
  const page = browser('encode', wav);
  const fields = page.elements;
  fields['audio-method'].value = 'dtmf';
  await page.fire('audio-method', 'change');
  assert.equal(fields['audio-keypad'].hidden, false);
  for (const key of ['clear', '0', 'A', '*', 'delete', '#']) page.key(key);
  assert.equal(fields['audio-data'].value, '0A#');
  assert.equal(page.calls.length, 0);
  assert.equal(page.plays.length, 0);
  await page.fire('audio-encode-form', 'submit');
  assert.equal(JSON.parse(page.calls[0].settings.body).data, '0A#');
  page.key('B');
  assert.equal(fields['audio-output'].hidden, true);
  fields['audio-method'].value = 'morse';
  await page.fire('audio-method', 'change');
  assert.equal(fields['audio-data'].value, 'Hello');
  fields['audio-data'].value = 'A  B';
  await page.fire('audio-encode-form', 'submit');
  fields['audio-method'].value = 'dtmf';
  await page.fire('audio-method', 'change');
  assert.equal(fields['audio-data'].value, '0A#B');
  fields['audio-data'].value = '12 A';
  await page.fire('audio-encode-form', 'submit');
  assert.equal(page.calls.length, 1);
});

test('new receiver routes use explicit methods, distinguish unverified text and pass settings to the worklet', async () => {
  for (const method of ['chirp', 'ook', 'afsk', 'morse', 'dtmf']) {
    const textOnly = method === 'morse' || method === 'dtmf';
    const mode = textOnly ? 'auto' : 'high';
    const page = browser('decode', () => json({
      method, mode: 'high', integrity: textOnly ? 'none' : 'crc32', data_base64: 'QQ==', byte_length: 1, text: 'A'
    }));
    page.elements['audio-method'].value = method;
    page.elements['audio-mode'].value = mode;
    await page.fire('audio-method', 'change');
    await page.fire('audio-listen');
    assert.equal(page.nodes[0].options.method, method);
    assert.equal(page.nodes[0].options.mode, mode);
    page.emit(new Int16Array([1, 2, 3]));
    await page.fire('audio-stop');
    assert.equal(page.calls[0].url, 'https://aisenseapi.com/services/v1/audio_decode/' + mode + '/' + method);
    assert.match(page.elements['audio-result-meta'].textContent, textOnly ? /No checksum/ : /Integrity check passed/);
    if (textOnly) assert.doesNotMatch(page.elements['audio-result-meta'].textContent, /passed/);
    page.elements['audio-file'].files = [{ size: 48 }];
    await page.fire('audio-file-form', 'submit');
    assert.equal(page.calls[1].url, page.calls[0].url);
    page.elements['audio-method'].value = 'fsk';
    await page.fire('audio-method', 'change');
    assert.equal(page.elements['audio-output'].hidden, true);
  }
});

test('a mismatched method or missing checksum does not produce a verified success', async () => {
  for (const [method, integrity] of [['morse', 'none'], ['chirp', 'none']]) {
    const page = browser('decode', () => json({ method, integrity, data_base64: 'QQ==', byte_length: 1, text: 'A' }));
    page.elements['audio-method'].value = 'chirp';
    page.elements['audio-file'].files = [{ size: 48 }];
    await page.fire('audio-file-form', 'submit');
    assert.equal(page.elements['audio-output'].hidden, true);
    assert.match(page.elements['audio-status'].textContent, /did not match/);
  }
});

test('recording starts on click, stops tracks before upload and writes safe text', async () => {
  let page;
  page = browser('decode', (url, request) => {
    assert.ok(page.stopped > 0);
    assert.equal(url, 'https://aisenseapi.com/services/v1/audio_decode/auto');
    assert.equal(request.headers['Content-Type'], 'audio/wav');
    assert.equal(request.body.size, 44 + 8);
    const text = '<script>alert(1)</script>';
    return json({ data_base64: btoa(text), byte_length: text.length, text, mode: 'audible' });
  });
  assert.equal(page.micCalls, 0);
  await page.fire('audio-listen');
  assert.equal(page.micCalls, 1);
  page.emit(new Int16Array([1, 2, 3, 4]));
  await page.fire('audio-stop');
  assert.equal(page.calls.length, 1);
  assert.equal(page.contexts[0].state, 'closed');
  assert.equal(page.elements['audio-result-text'].textContent, '<script>alert(1)</script>');
  assert.equal(page.elements['audio-output'].hidden, false);
});

test('editing the sender invalidates the previous sound instead of sending stale data', async () => {
  const page = browser('encode', wav);
  await page.fire('audio-encode-form', 'submit');
  page.elements['audio-data'].value = 'Changed';
  page.fire('audio-data', 'input');
  assert.equal(page.elements['audio-output'].hidden, true);
  assert.equal(page.revoked.length, 1);
  assert.match(page.elements['audio-status'].textContent, /Press Play sound/);
});

test('cancel discards recording without calling decode', async () => {
  const page = browser('decode');
  await page.fire('audio-listen');
  page.emit(new Int16Array([1, 2, 3]));
  await page.fire('audio-cancel');
  assert.equal(page.calls.length, 0);
  assert.ok(page.stopped > 0);
  assert.equal(page.contexts[0].state, 'closed');
});

test('permission rejection closes context and restores controls', async () => {
  const page = browser('decode', null, { permission: () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); } });
  await page.fire('audio-listen');
  assert.equal(page.contexts[0].state, 'closed');
  assert.equal(page.elements['audio-listen'].disabled, false);
  assert.match(page.elements['audio-status'].textContent, /denied/);
});

test('cancellation during the permission prompt closes a late-arriving stream', async () => {
  let resolvePermission;
  const page = browser('decode', null, { permission: () => new Promise(resolve => { resolvePermission = resolve; }) });
  const pending = page.fire('audio-listen');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.equal(typeof resolvePermission, 'function');
  await page.fire('audio-cancel');
  resolvePermission(page.stream);
  await pending;
  assert.ok(page.stopped > 0);
  assert.equal(page.calls.length, 0);
  assert.equal(page.contexts[0].state, 'closed');
});

test('navigation stops microphone and invalid oversized uploads never leave browser', async () => {
  const page = browser('decode');
  await page.fire('audio-listen');
  await page.event('pagehide');
  assert.ok(page.stopped > 0);
  await page.event('pageshow', { persisted: true });
  assert.equal(page.elements['audio-stop'].disabled, true);
  page.elements['audio-file'].files = [{ size: core.MAX_WAV_BYTES + 1 }];
  await page.fire('audio-file-form', 'submit');
  assert.equal(page.calls.length, 0);
  assert.match(page.elements['audio-status'].textContent, /8 MiB/);
});

test('API failures are shown and controls remain usable', async () => {
  const page = browser('encode', () => ({ ok: false, status: 429, json: async () => ({ error: 'Please wait before trying again.' }) }));
  await page.fire('audio-encode-form', 'submit');
  assert.match(page.elements['audio-status'].textContent, /Please wait/);
  assert.equal(page.elements['audio-data'].disabled, false);
  assert.equal(page.timers.size, 0);
});
