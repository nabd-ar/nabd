class TapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = [];
    this.n = 0;
    this.on = true;
    this.port.onmessage = (e) => { if (e.data === 'stop') this.on = false; };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && this.on) {
      this.buf.push(new Float32Array(ch));
      this.n += ch.length;
      if (this.n >= 16384) {
        const out = new Float32Array(this.n);
        let o = 0;
        for (const b of this.buf) { out.set(b, o); o += b.length; }
        this.buf = [];
        this.n = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('tap', TapProcessor);
