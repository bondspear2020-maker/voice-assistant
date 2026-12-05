// Забирает звук с микрофона в аудиопотоке и отдаёт кусками (по умолчанию 4096 сэмплов; размер задаётся в processorOptions.chunk).
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const size = (options && options.processorOptions && options.processorOptions.chunk) || 4096;
    this.buf = new Float32Array(size);
    this.len = 0;
    this.port.onmessage = (e) => { if (e.data === 'flush') this.flush(); };
  }
  flush() {
    if (this.len) this.port.postMessage(this.buf.slice(0, this.len));
    this.len = 0;
    this.port.postMessage('flushed');
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.len++] = ch[i];
        if (this.len === this.buf.length) {
          this.port.postMessage(this.buf.slice());
          this.len = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('capture', CaptureProcessor);
