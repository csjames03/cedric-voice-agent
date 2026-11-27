/* global AudioWorkletProcessor, sampleRate, registerProcessor */
// AudioWorklet: microphone (context rate, usually 48 kHz) → 16 kHz mono PCM16 chunks of ~32 ms.
// Plain JS in /public so it loads with audioWorklet.addModule() without a bundler step.
class MicCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.target = (options.processorOptions && options.processorOptions.targetRate) || 16000;
    this.ratio = sampleRate / this.target; // sampleRate is a global in the worklet scope
    this.chunk = 512; // 32 ms at 16 kHz
    this.out = new Int16Array(this.chunk);
    this.outLen = 0;
    this.pos = 0; // fractional read position into the incoming stream
    this.prev = 0; // last sample of the previous block, for interpolation across blocks
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    // Linear-interpolation resampler. The mic path is already band-limited by the browser's
    // noise suppression, so aliasing from skipping a low-pass filter is negligible for speech.
    while (this.pos < ch.length) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      const a = i === 0 ? this.prev : ch[i - 1];
      const b = ch[i];
      const s = Math.max(-1, Math.min(1, a + (b - a) * frac));
      this.out[this.outLen++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.outLen === this.chunk) {
        this.port.postMessage(this.out.buffer, [this.out.buffer]);
        this.out = new Int16Array(this.chunk);
        this.outLen = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    this.prev = ch[ch.length - 1];
    return true;
  }
}

registerProcessor('mic-capture', MicCapture);
