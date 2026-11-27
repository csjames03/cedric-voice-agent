import type { AgentMode, ErrorCode } from '@cva/shared';
import type { ChatModel } from '../agent/TextAgent.js';
import { TextAgent } from '../agent/TextAgent.js';
import type { ToolRouter } from '../agent/tools.js';
import type { SessionLogger } from '../log/SessionLogger.js';

/** What a session needs from the conversational side, whether it's typed chat or live voice. */
export interface BrainEvents {
  onTranscript: (role: 'user' | 'agent', text: string, final: boolean, turn: number) => void;
  onAudio: (pcm24k: Buffer) => void;
  onFlush: () => void;
  onMode: (mode: AgentMode) => void;
  onError: (code: ErrorCode, message: string) => void;
  onMetric: (name: string, ms: number) => void;
}

export interface Brain {
  start(): Promise<void>;
  sendText(text: string): void;
  sendAudio(pcm16k: Buffer): void;
  /** Mic muted/unmuted (voice only). */
  setMuted(muted: boolean): void;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export function classifyModelError(e: unknown): { code: ErrorCode; message: string } {
  const msg = e instanceof Error ? e.message : String(e);
  if (/429|RESOURCE_EXHAUSTED|quota|rate/i.test(msg)) {
    return {
      code: 'rate_limited',
      message: 'The AI model is rate-limited right now (free tier). Please try again in a minute.',
    };
  }
  if (/\b404\b|not found/i.test(msg)) {
    return {
      code: 'model_unavailable',
      message: `The AI model name isn't available to this API key: ${msg.slice(0, 200)}`,
    };
  }
  return { code: 'model_unavailable', message: `The AI model is unavailable: ${msg.slice(0, 160)}` };
}

/** Typed chat: each text message is one TextAgent turn. */
export class TextBrain implements Brain {
  private readonly agent: TextAgent;
  private turn = 0;

  constructor(
    model: ChatModel,
    router: ToolRouter,
    logger: SessionLogger,
    private readonly ev: BrainEvents,
  ) {
    this.agent = new TextAgent(model, router, logger, {
      onAgentText: (t) => this.ev.onTranscript('agent', t, true, this.turn),
      onThinking: (on) => this.ev.onMode(on ? 'thinking' : 'idle'),
    });
  }

  async start(): Promise<void> {}

  sendText(text: string): void {
    const turn = ++this.turn;
    this.ev.onTranscript('user', text, true, turn);
    const t0 = Date.now();
    this.agent
      .send(text)
      .then(() => this.ev.onMetric('turn_ms', Date.now() - t0))
      .catch((e) => {
        const { code, message } = classifyModelError(e);
        console.error('[text] model error:', e instanceof Error ? e.message : e);
        this.ev.onError(code, message);
      });
  }

  sendAudio(): void {}
  setMuted(): void {}

  async reset(): Promise<void> {
    this.agent.reset();
    this.turn = 0;
  }

  async close(): Promise<void> {}
}
