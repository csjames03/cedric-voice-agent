import { AUDIO_IN_RATE } from '@cva/shared';

/**
 * Microphone → 16 kHz PCM16 chunks (~32 ms each), via an AudioWorklet.
 * Echo cancellation is on so the agent's own voice from the speakers doesn't count as the user talking.
 */
export class MicCapture {
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  readonly analyser: AnalyserNode;
  muted = false;

  constructor(
    private readonly ctx: AudioContext,
    private readonly onChunk: (pcm: ArrayBuffer) => void,
  ) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    await this.ctx.audioWorklet.addModule('/mic-worklet.js');
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'mic-capture', {
      processorOptions: { targetRate: AUDIO_IN_RATE },
    });
    this.node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      if (!this.muted) this.onChunk(e.data);
    };
    this.source.connect(this.analyser);
    this.source.connect(this.node);
    // Keep the worklet pulled by the graph without making it audible.
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    this.node.connect(sink).connect(this.ctx.destination);
  }

  stop(): void {
    this.node?.port.close();
    this.node?.disconnect();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node = null;
    this.source = null;
    this.stream = null;
  }
}
