import { AUDIO_IN_RATE, AUDIO_OUT_RATE } from '@cva/shared';
import { OfflineChatModel } from '../agent/OfflineChatModel.js';
import { TextAgent } from '../agent/TextAgent.js';
import type { ToolRouter } from '../agent/tools.js';
import type { SessionLogger } from '../log/SessionLogger.js';
import type { Brain, BrainEvents } from '../session/brain.js';

/**
 * Voice mode without Gemini (AGENT_MODEL=offline): for testing the AUDIO PIPELINE, not the conversation.
 *  - Measures incoming mic audio and reports its effective sample rate (should be 16000).
 *  - "Speaks" each agent line as a soft tone at 24 kHz, paced in real time like real speech.
 *  - New input while speaking = barge-in: stops at once and tells the client to flush.
 * Understanding comes from OfflineChatModel via typed text (it can't do speech recognition).
 */
export class OfflineVoice implements Brain {
  private readonly agent: TextAgent;
  private turn = 0;
  private samples = 0;
  private rateTimer: NodeJS.Timeout | null = null;
  private speakTimer: NodeJS.Timeout | null = null;
  private queue: Buffer[] = [];
  private phase = 0;

  constructor(
    router: ToolRouter,
    logger: SessionLogger,
    private readonly ev: BrainEvents,
  ) {
    this.agent = new TextAgent(new OfflineChatModel(), router, logger, {
      onAgentText: (t) => {
        this.ev.onTranscript('agent', t, true, this.turn);
        this.speak(t);
      },
      onThinking: (on) => on && this.ev.onMode('thinking'),
    });
  }

  async start(): Promise<void> {
    let last = Date.now();
    this.rateTimer = setInterval(() => {
      const now = Date.now();
      if (this.samples) this.ev.onMetric('audio_in_hz', Math.round((this.samples * 1000) / (now - last)));
      this.samples = 0;
      last = now;
    }, 2000);
  }

  sendAudio(pcm16k: Buffer): void {
    this.samples += pcm16k.byteLength / 2;
  }

  sendText(text: string): void {
    if (this.speakTimer || this.queue.length) this.bargeIn();
    this.turn++;
    this.ev.onTranscript('user', text, true, this.turn);
    void this.agent.send(text);
  }

  private bargeIn(): void {
    this.queue = [];
    if (this.speakTimer) clearInterval(this.speakTimer);
    this.speakTimer = null;
    this.ev.onFlush();
    this.ev.onMode('listening');
  }

  /** ~70 ms of tone per word, in 40 ms chunks. */
  private speak(text: string): void {
    const words = text.split(/\s+/).length;
    const total = Math.round(AUDIO_OUT_RATE * 0.07 * words);
    const chunk = AUDIO_OUT_RATE * 0.04;
    for (let off = 0; off < total; off += chunk) {
      const n = Math.min(chunk, total - off);
      const buf = Buffer.alloc(n * 2);
      for (let i = 0; i < n; i++) {
        this.phase += (2 * Math.PI * 330) / AUDIO_OUT_RATE;
        buf.writeInt16LE(Math.round(Math.sin(this.phase) * 3000), i * 2);
      }
      this.queue.push(buf);
    }
    if (this.speakTimer) return;
    this.ev.onMode('speaking');
    this.speakTimer = setInterval(() => {
      const next = this.queue.shift();
      if (next) this.ev.onAudio(next);
      if (!this.queue.length && this.speakTimer) {
        clearInterval(this.speakTimer);
        this.speakTimer = null;
        this.ev.onMode('listening');
      }
    }, 40);
  }

  setMuted(): void {}

  async reset(): Promise<void> {
    this.bargeIn();
    this.agent.reset();
  }

  async close(): Promise<void> {
    if (this.rateTimer) clearInterval(this.rateTimer);
    if (this.speakTimer) clearInterval(this.speakTimer);
  }
}

export const OFFLINE_VOICE_RATES = { in: AUDIO_IN_RATE, out: AUDIO_OUT_RATE };
