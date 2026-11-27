import type { WebSocket } from 'ws';
import {
  BinaryKind,
  encodeBinary,
  type AgentMode,
  type ClientMessage,
  type ServerMessage,
  type SessionMode,
  type TaskState,
} from '@cva/shared';
import { config } from '../config.js';
import { GeminiChatModel, type ChatModel } from '../agent/TextAgent.js';
import { OfflineChatModel } from '../agent/OfflineChatModel.js';
import { ToolRouter } from '../agent/tools.js';
import { SessionLogger } from '../log/SessionLogger.js';
import { GeminiLive } from '../voice/GeminiLive.js';
import { OfflineVoice } from '../voice/OfflineVoice.js';
import { isValidPcm16 } from '../voice/audio.js';
import type { Frame } from '../espo/screencast.js';
import { TextBrain, type Brain, type BrainEvents } from './brain.js';
import type { Lease, SessionManager } from './SessionManager.js';

/** Don't let stale frames pile up behind a slow connection: skip frames while this much is unsent. */
const MAX_BUFFERED_FOR_FRAMES = 1_000_000;
/** A CRM is mostly static; 15 fps is plenty and keeps bandwidth sane (the pulsing highlight alone is ~60 fps). */
const MIN_FRAME_GAP_MS = 1000 / 15;

function chatModel(): ChatModel | null {
  if (process.env.AGENT_MODEL === 'offline') return new OfflineChatModel();
  return config.geminiApiKey ? new GeminiChatModel(config.geminiApiKey, config.geminiTextModel) : null;
}

/** One visitor: one WebSocket, one CRM browser context, one brain (voice or text). */
export class Session {
  private lease: Lease | null = null;
  private router: ToolRouter | null = null;
  private brain: Brain | null = null;
  private logger: SessionLogger | null = null;
  private mode: AgentMode = 'idle';
  private ended = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private maxTimer: NodeJS.Timeout | null = null;
  private acting = false;
  private frameListener: ((f: Frame) => void) | null = null;
  private lastFrameSent = 0;
  private frameTimer: NodeJS.Timeout | null = null;
  private pendingFrame: Frame | null = null;

  constructor(
    private readonly ws: WebSocket,
    private readonly manager: SessionManager,
    private readonly ip: string,
  ) {
    ws.on('message', (data, isBinary) => this.onMessage(data as Buffer, isBinary));
    ws.on('close', () => void this.end('client disconnected'));
    ws.on('error', () => void this.end('socket error'));
  }

  private send(msg: ServerMessage): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private sendBinary(kind: number, payload: Uint8Array): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(encodeBinary(kind, payload), { binary: true });
  }

  private setMode(mode: AgentMode): void {
    // While a tool runs, "acting" wins over whatever the brain reports.
    const m = this.acting ? 'acting' : mode;
    if (m === this.mode) return;
    this.mode = m;
    this.sendState();
  }

  private sendState(state?: TaskState): void {
    this.send({ type: 'state', task_state: state ?? this.router?.state ?? 'IDLE', mode: this.mode });
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.end('idle timeout'), config.idleTimeoutMs);
  }

  private onMessage(data: Buffer, isBinary: boolean): void {
    if (this.ended) return;
    if (isBinary) {
      if (data[0] === BinaryKind.AudioIn) {
        const pcm = data.subarray(1);
        if (isValidPcm16(pcm)) this.brain?.sendAudio(pcm);
        this.touch();
      }
      return;
    }
    let msg: ClientMessage;
    try {
      msg = JSON.parse(data.toString('utf8')) as ClientMessage;
    } catch {
      return this.send({ type: 'error', code: 'bad_request', message: 'Invalid JSON' });
    }
    this.touch();
    switch (msg.type) {
      case 'start':
        void this.start(msg.mode === 'text' ? 'text' : 'voice');
        break;
      case 'text_in':
        if (typeof msg.text === 'string' && msg.text.trim())
          this.brain?.sendText(msg.text.trim().slice(0, 2000));
        break;
      case 'mute':
        this.brain?.setMuted(!!msg.muted);
        break;
      case 'reset':
        void this.reset();
        break;
      case 'stop':
        void this.end('stopped by user');
        break;
      case 'ping':
        this.send({ type: 'pong', t: msg.t });
        break;
    }
  }

  private async start(mode: SessionMode): Promise<void> {
    if (this.lease) return;
    const acq = await this.manager.acquire(this.ip);
    if (!acq.ok) {
      if (acq.reason === 'busy') this.send({ type: 'busy', message: acq.message });
      else
        this.send({
          type: 'error',
          code: acq.reason === 'rate_limited' ? 'session_limit' : 'crm_unavailable',
          message: acq.message,
        });
      this.ws.close();
      return;
    }
    if (this.ended) {
      await acq.lease.release();
      return;
    }
    const lease = (this.lease = acq.lease);
    const logger = (this.logger = new SessionLogger(lease.id));
    logger.log('session', { event: 'start', mode, ip: this.ip });

    const router = (this.router = new ToolRouter(lease.driver, logger, {
      onAction: (entry) => this.send({ type: 'action', entry }),
      onState: (s) => this.sendState(s),
      onRecord: (record) => this.send({ type: 'record', record }),
      onActing: (on) => {
        this.acting = on;
        this.setMode(on ? 'acting' : mode === 'voice' ? 'listening' : 'thinking');
      },
    }));

    // Live CRM view.
    const sc = lease.driver.screencast;
    const flushFrame = () => {
      this.frameTimer = null;
      const f = this.pendingFrame;
      this.pendingFrame = null;
      if (!f) return;
      if (this.ws.bufferedAmount > MAX_BUFFERED_FOR_FRAMES) {
        // Connection is backed up: try again shortly with whatever is newest then.
        this.pendingFrame = f;
        this.frameTimer = setTimeout(flushFrame, MIN_FRAME_GAP_MS);
        return;
      }
      this.lastFrameSent = Date.now();
      this.sendBinary(BinaryKind.Frame, Buffer.from(f.jpegBase64, 'base64'));
    };
    // Throttle to 15 fps, always keeping the newest frame so the final state of an action is never skipped.
    this.frameListener = (f: Frame) => {
      this.pendingFrame = f;
      if (this.frameTimer) return;
      const wait = Math.max(0, MIN_FRAME_GAP_MS - (Date.now() - this.lastFrameSent));
      this.frameTimer = setTimeout(flushFrame, wait);
    };
    sc.on('frame', this.frameListener);
    await sc.start();
    if (sc.latest) this.frameListener(sc.latest);

    const ev: BrainEvents = {
      onTranscript: (role, text, final, turn) => this.send({ type: 'transcript', role, text, final, turn }),
      onAudio: (pcm) => this.sendBinary(BinaryKind.AudioOut, pcm),
      onFlush: () => {
        this.send({ type: 'audio_flush' });
        logger.log('voice', { event: 'flush_sent' });
      },
      onMode: (m) => this.setMode(m),
      onError: (code, message) => {
        logger.log('error', { code, message });
        this.send({ type: 'error', code, message });
      },
      onMetric: (name, ms) => {
        logger.log('metric', { name }, ms);
        this.send({ type: 'metric', name, ms });
      },
    };

    try {
      if (mode === 'voice') {
        if (process.env.AGENT_MODEL === 'offline') this.brain = new OfflineVoice(router, logger, ev);
        else if (!config.geminiApiKey) throw new Error('Voice needs GEMINI_API_KEY on the server');
        else this.brain = new GeminiLive(router, logger, ev);
      } else {
        const model = chatModel();
        if (!model) throw new Error('Text mode needs GEMINI_API_KEY (or AGENT_MODEL=offline)');
        this.brain = new TextBrain(model, router, logger, ev);
      }
      await this.brain.start();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.log('error', { where: 'brain_start', message: msg });
      this.send({ type: 'error', code: 'model_unavailable', message: msg });
    }

    this.maxTimer = setTimeout(() => void this.end('session time limit reached'), config.maxSessionMs);
    this.send({ type: 'ready', sessionId: lease.id, mode, viewport: config.viewport });
    this.setMode(mode === 'voice' ? 'listening' : 'idle');
    this.sendState();
  }

  private async reset(): Promise<void> {
    if (!this.router) return;
    this.logger?.log('session', { event: 'reset' });
    await this.router.reset();
    await this.brain
      ?.reset()
      .catch((e) => this.send({ type: 'error', code: 'model_unavailable', message: String(e) }));
    this.sendState();
  }

  async end(reason: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    if (this.frameTimer) clearTimeout(this.frameTimer);
    this.send({ type: 'ended', reason });
    this.logger?.log('session', { event: 'end', reason });
    await this.brain?.close().catch(() => {});
    if (this.frameListener && this.lease) this.lease.driver.screencast.off('frame', this.frameListener);
    await this.lease?.release();
    await this.logger?.close();
    if (this.ws.readyState === this.ws.OPEN) this.ws.close();
  }
}
