// Integrate native-rate samples over each output interval. Keep the
// fractional position between process() calls, including at 44.1 kHz.
class SpeechCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.need = this.step;
    this.sum = 0;
    this.buf = new Float32Array(640);
    this.n = 0;
    this.done = false;
    this.port.onmessage = () => {
      this.done = true;
      if (this.n) this.port.postMessage(this.buf.slice(0,this.n));
      this.port.postMessage(null);
    };
  }
  process(inputs) {
    if (this.done) return false;
    const c = inputs[0]?.[0];
    if (!c) return true;
    for (let i=0;i<c.length;i++) {
      let left = 1;
      while (left>1e-9) {
        const d=Math.min(this.need,left);
        this.sum+=c[i]*d;
        this.need-=d;
        left-=d;
        if(this.need<1e-9) {
          this.buf[this.n++]=this.sum/this.step;
          this.need=this.step;
          this.sum=0;
          if(this.n===this.buf.length) {
            this.port.postMessage(this.buf,[this.buf.buffer]);
            this.buf=new Float32Array(640);
            this.n=0;
          }
        }
      }
    }
    return true;
  }
}
registerProcessor('speech-local',SpeechCapture);
