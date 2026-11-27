import { AUDIO_OUT_RATE } from '@cva/shared';

/**
 * Plays the agent's 24 kHz PCM16 chunks back to back with no gaps, and can stop instantly (flush) for barge-in.
 *
 * Output goes through a MediaStream into an <audio> element instead of straight to ctx.destination: Chrome's
 * echo canceller reliably references audio played that way, which keeps the agent's own voice from leaking into the
 * mic and interrupting itself when there are no headphones.
 */
export class AudioPlayer {
  private nextTime = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private readonly out: GainNode;
  private readonly el: HTMLAudioElement;
  readonly analyser: AnalyserNode;
  onPlayingChange?: (playing: boolean) => void;

  constructor(private readonly ctx: AudioContext) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.out = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();
    this.out.connect(this.analyser);
    this.out.connect(dest);
    this.el = new Audio();
    this.el.srcObject = dest.stream;
    this.el.autoplay = true;
  }

  /** Must run inside a user gesture (the Start button) so the browser allows audio. */
  async unlock(): Promise<void> {
    await this.ctx.resume();
    await this.el.play().catch(() => {});
  }

  get playing(): boolean {
    return this.sources.size > 0;
  }

  enqueue(pcm: ArrayBuffer): void {
    const int16 = new Int16Array(pcm);
    if (!int16.length) return;
    const buf = this.ctx.createBuffer(1, int16.length, AUDIO_OUT_RATE);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < int16.length; i++) ch[i] = int16[i]! / 0x8000;
    if (buf.sampleRate !== AUDIO_OUT_RATE)
      throw new Error(`AudioPlayer: expected ${AUDIO_OUT_RATE} Hz buffers`);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.out);
    // A small lead on the first chunk avoids clicks; later chunks are scheduled exactly back to back.
    const start = Math.max(this.ctx.currentTime + 0.03, this.nextTime);
    src.start(start);
    this.nextTime = start + buf.duration;
    const wasPlaying = this.playing;
    this.sources.add(src);
    if (!wasPlaying) this.onPlayingChange?.(true);
    src.onended = () => {
      this.sources.delete(src);
      if (!this.playing) this.onPlayingChange?.(false);
    };
  }

  /** Stop everything now and drop what's queued (barge-in). */
  flush(): void {
    for (const s of this.sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    const was = this.playing;
    this.sources.clear();
    this.nextTime = 0;
    if (was) this.onPlayingChange?.(false);
  }

  close(): void {
    this.flush();
    this.el.srcObject = null;
  }
}
