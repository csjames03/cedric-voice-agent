import {
  GoogleGenAI,
  Modality,
  type LiveConnectParameters,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import { AUDIO_IN_RATE, AUDIO_OUT_RATE } from '@cva/shared';
import { config } from '../config.js';
import { SYSTEM_PROMPT } from '../agent/systemPrompt.js';
import { TOOL_DECLARATIONS } from '../agent/toolSchemas.js';
import type { ToolRouter } from '../agent/tools.js';
import type { SessionLogger } from '../log/SessionLogger.js';
import { classifyModelError, type Brain, type BrainEvents } from '../session/brain.js';
import { parsePcmRate } from './audio.js';
import { KNOWN_LIVE_MODELS, listModels, pickLiveModel, type ModelInfo } from './liveModels.js';

/** Tools that only read: no need to wait for the agent to announce them. */
const READ_ONLY_TOOLS = new Set([
  'get_screen_state',
  'read_form',
  'get_action_log',
  'find_opportunity',
  'request_confirmation',
]);
export const NARRATION_LEAD_MS = Number(process.env.NARRATION_LEAD_MS ?? 700);
const NARRATION_WAIT_MS = Number(process.env.NARRATION_WAIT_MS ?? 900);

/** The model name is wrong or not available to this API key. Permanent: don't retry. */
export class ModelNotFoundError extends Error {}

/** The parts of a Live session we use (lets tests inject a fake connection). */
export type LiveSessionLike = Pick<
  Session,
  'sendRealtimeInput' | 'sendToolResponse' | 'sendClientContent' | 'close'
>;
export type LiveConnectFn = (params: LiveConnectParameters) => Promise<LiveSessionLike>;

/**
 * One Gemini Live (speech-to-speech) session per visitor.
 *  - Mic audio in (16 kHz PCM16) → Gemini; Gemini audio out (24 kHz PCM16) → client.
 *  - Gemini's VAD handles barge-in: on `interrupted` we tell the client to flush its player at once.
 *  - Tool calls run through the ToolRouter (atomic; an interruption stops the talking, not the acting).
 *  - Gemini closes connections after ~10 min (with a goAway first): we reconnect with the resumption handle, or
 *    start fresh and re-send a short summary of the task so the model doesn't lose context.
 * Everything Gemini-specific lives in this file.
 */
export class GeminiLive implements Brain {
  private session: LiveSessionLike | null = null;
  private resumeHandle: string | undefined;
  private closing = false;
  private reconnecting: Promise<void> | null = null;
  private muted = false;
  /** Bumped on every connect; events from an older connection are ignored. */
  private gen = 0;
  /** True once a connection has succeeded; before that, failures are reported by start() instead of retried. */
  private everConnected = false;

  // Transcript bookkeeping: Gemini streams transcription in pieces.
  private turn = 0;
  private userText = '';
  private agentText = '';
  private userTurnOpen = false;

  // Latency: last user transcription piece → first agent audio of the response.
  private lastUserSpeechAt = 0;
  private awaitingFirstAudio = false;
  private toolStart = 0;

  // Narration timing: when the agent's voice for the current model turn started.
  private turnAudioStartedAt = 0;
  private audioWaiters: (() => void)[] = [];

  constructor(
    private readonly router: ToolRouter,
    private readonly logger: SessionLogger,
    private readonly ev: BrainEvents,
    connectFn?: LiveConnectFn,
    listFn?: () => Promise<ModelInfo[]>,
  ) {
    if (connectFn) {
      this.connectFns = { default: connectFn };
    } else {
      // Newer Live models can show up on one API version before the other, so keep a client for each.
      const beta = new GoogleGenAI({ apiKey: config.geminiApiKey, httpOptions: { apiVersion: 'v1beta' } });
      const alpha = new GoogleGenAI({ apiKey: config.geminiApiKey, httpOptions: { apiVersion: 'v1alpha' } });
      this.connectFns = { v1beta: (p) => beta.live.connect(p), v1alpha: (p) => alpha.live.connect(p) };
    }
    const resolved = GeminiLive.resolved;
    this.version = resolved?.version ?? Object.keys(this.connectFns)[0]!;
    this.connectFn = this.connectFns[this.version]!;
    this.listFn = listFn ?? (connectFn ? null : () => listModels(config.geminiApiKey));
    this.model = resolved?.model ?? config.geminiLiveModel;
  }

  /** Model + API version that worked after a fallback; shared by later sessions in this process. */
  private static resolved: { model: string; version: string } | null = null;
  private readonly connectFns: Record<string, LiveConnectFn>;
  private connectFn: LiveConnectFn;
  private version: string;
  private readonly listFn: (() => Promise<ModelInfo[]>) | null;
  private model: string;

  /**
   * Connects with the configured model. If that 404s: the same model on the other API version, then the best
   * Live models the key's model list offers (each on every API version). Logs what it ended up using.
   */
  async start(): Promise<void> {
    const configured = this.model;
    const tried: string[] = [];
    const attempt = async (model: string, version: string): Promise<boolean> => {
      this.model = model;
      this.version = version;
      this.connectFn = this.connectFns[version]!;
      tried.push(`${model} (${version})`);
      try {
        await this.connect(false);
        return true;
      } catch (e) {
        if (e instanceof ModelNotFoundError) return false;
        throw e;
      }
    };
    const versions = Object.keys(this.connectFns);
    for (const v of versions) if (await attempt(configured, v)) return this.remember(configured, tried);

    const models = this.listFn ? await this.listFn().catch(() => null) : null;
    if (models) {
      const picks: string[] = [];
      for (let i = 0; i < 3; i++) {
        const p = pickLiveModel(models, [configured, ...picks]);
        if (!p) break;
        picks.push(p);
      }
      for (const m of picks)
        for (const v of versions) if (await attempt(m, v)) return this.remember(configured, tried);
    }
    // The key's list can leave Live models out: try the known IDs too (only with the real client).
    if (this.listFn) {
      const done = new Set(tried.map((t) => t.split(' ')[0]));
      for (const m of KNOWN_LIVE_MODELS.filter((k) => !done.has(k))) {
        for (const v of versions) if (await attempt(m, v)) return this.remember(configured, tried);
      }
    }
    throw new ModelNotFoundError(
      `No Gemini Live model worked for this API key (tried: ${tried.join(', ')}). ` +
        'Run `pnpm models` to see the exact Live model names your key lists, then set GEMINI_LIVE_MODEL in .env.',
    );
  }

  private remember(configured: string, tried: string[]): void {
    if (tried.length === 1) return; // the configured model worked first time
    GeminiLive.resolved = { model: this.model, version: this.version };
    this.logger.log('voice', {
      event: 'model_fallback',
      from: configured,
      to: this.model,
      apiVersion: this.version,
      tried,
    });
    console.warn(
      `[voice] using "${this.model}" on ${this.version} (configured "${configured}" didn't work). ` +
        `Set GEMINI_LIVE_MODEL=${this.model} in .env to skip this check.`,
    );
  }

  private async connect(isReconnect: boolean): Promise<void> {
    const fresh = !this.resumeHandle;
    const gen = ++this.gen;
    const t0 = Date.now();
    const model = this.model;
    try {
      this.session = await this.connectFn({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: SYSTEM_PROMPT,
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.geminiVoice } } },
          sessionResumption: this.resumeHandle ? { handle: this.resumeHandle } : {},
          contextWindowCompression: { slidingWindow: {} },
        },
        callbacks: {
          onopen: () => this.logger.log('voice', { event: 'open', reconnect: isReconnect, resumed: !fresh }),
          onmessage: (m) => gen === this.gen && this.onMessage(m),
          onerror: (e) => this.logger.log('error', { where: 'gemini_live', message: e.message ?? String(e) }),
          onclose: (e) => gen === this.gen && this.onClose(e.code, e.reason),
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // A 404 on the handshake means the model name isn't available to this key: retrying won't help.
      if (/\b404\b/.test(msg)) {
        throw new ModelNotFoundError(
          `Gemini Live model "${model}" was not found for this API key (HTTP 404). ` +
            'Run `pnpm models` to see which Live models it can use, then set GEMINI_LIVE_MODEL in .env.',
        );
      }
      throw e;
    }
    this.everConnected = true;
    this.logger.log('voice', { event: 'connected', model, ms: Date.now() - t0 });
    // A fresh session after a reconnect knows nothing: give it the task so far (not to be read aloud).
    if (isReconnect && fresh) {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: `[Context after a reconnect. Do not read this aloud.] ${this.router.contextSummary()}`,
              },
            ],
          },
        ],
        turnComplete: false,
      });
    }
    this.ev.onMode('listening');
  }

  private onClose(code: number, reason: string): void {
    this.logger.log('voice', { event: 'close', code, reason });
    this.session = null;
    // Before the first successful connection, start() reports the failure; don't race it with retries.
    if (this.closing || !this.everConnected) return;
    if (/quota|RESOURCE_EXHAUSTED|rate/i.test(reason)) {
      this.ev.onError(
        'rate_limited',
        'The AI voice model is rate-limited right now (free tier). Please try again in a minute.',
      );
      return;
    }
    void this.reconnect(`closed ${code} ${reason}`);
  }

  private reconnect(why: string): Promise<void> {
    if (this.reconnecting) return this.reconnecting;
    this.reconnecting = (async () => {
      this.logger.log('voice', { event: 'reconnect', why });
      const old = this.session;
      this.session = null;
      this.gen++; // ignore the old connection's close event
      old?.close();
      for (let attempt = 1; attempt <= 3 && !this.closing; attempt++) {
        try {
          await this.connect(true);
          return;
        } catch (e) {
          this.logger.log('error', { where: 'reconnect', attempt, message: String(e) });
          if (e instanceof ModelNotFoundError) {
            this.ev.onError('model_unavailable', e.message);
            return;
          }
          // A stale handle can fail: retry fresh (with the context summary).
          this.resumeHandle = undefined;
          await new Promise((r) => setTimeout(r, 500 * attempt));
        }
      }
      if (!this.closing) {
        const { code, message } = classifyModelError(new Error('could not reconnect to Gemini Live'));
        this.ev.onError(code, message);
      }
    })().finally(() => {
      this.reconnecting = null;
    });
    return this.reconnecting;
  }

  private onMessage(m: LiveServerMessage): void {
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) {
      this.resumeHandle = m.sessionResumptionUpdate.newHandle;
    }
    if (m.goAway) {
      this.logger.log('voice', { event: 'goAway', timeLeft: m.goAway.timeLeft });
      void this.reconnect('goAway');
      return;
    }
    if (m.toolCall?.functionCalls?.length) {
      void this.runTools(m.toolCall.functionCalls);
    }
    if (m.toolCallCancellation?.ids?.length) {
      // Tools are atomic and already ran (or are running) to completion. Log it; the next result tells the truth.
      this.logger.log('voice', { event: 'tool_call_cancellation', ids: m.toolCallCancellation.ids });
    }

    const sc = m.serverContent;
    if (!sc) return;

    if (sc.inputTranscription?.text) {
      if (!this.userTurnOpen) {
        this.userTurnOpen = true;
        this.userText = '';
        this.turn++;
      }
      this.userText += sc.inputTranscription.text;
      this.lastUserSpeechAt = Date.now();
      this.awaitingFirstAudio = true;
      this.ev.onTranscript('user', this.userText.trim(), false, this.turn);
    }

    if (sc.interrupted) {
      this.turnAudioStartedAt = 0;
      this.ev.onFlush();
      this.logger.log('voice', { event: 'interrupted' });
      this.finishAgentText();
      this.ev.onMode('listening');
    }

    for (const part of sc.modelTurn?.parts ?? []) {
      const data = part.inlineData;
      if (!data?.data || !data.mimeType?.startsWith('audio/')) continue;
      const rate = parsePcmRate(data.mimeType);
      if (rate && rate !== AUDIO_OUT_RATE) {
        this.logger.log('error', { where: 'audio_out', message: `unexpected sample rate ${rate}` });
      }
      this.closeUserTurn();
      if (this.awaitingFirstAudio && this.lastUserSpeechAt) {
        const ms = Date.now() - this.lastUserSpeechAt;
        this.awaitingFirstAudio = false;
        this.ev.onMetric('response_start_ms', ms);
        this.logger.log('metric', { name: 'user_speech_end→first_agent_audio' }, ms);
      }
      this.ev.onMode('speaking');
      if (!this.turnAudioStartedAt) {
        this.turnAudioStartedAt = Date.now();
        this.audioWaiters.splice(0).forEach((w) => w());
      }
      this.ev.onAudio(Buffer.from(data.data, 'base64'));
    }

    if (sc.outputTranscription?.text) {
      this.closeUserTurn();
      this.agentText += sc.outputTranscription.text;
      this.ev.onTranscript('agent', this.agentText.trim(), false, this.turn);
    }

    if (sc.turnComplete) {
      this.turnAudioStartedAt = 0;
      this.closeUserTurn();
      this.finishAgentText();
      this.ev.onMode('listening');
    }
  }

  private closeUserTurn(): void {
    if (!this.userTurnOpen) return;
    this.userTurnOpen = false;
    if (this.userText.trim()) {
      this.ev.onTranscript('user', this.userText.trim(), true, this.turn);
      this.logger.log('user', { text: this.userText.trim(), via: 'voice' });
    }
  }

  private finishAgentText(): void {
    if (!this.agentText.trim()) return;
    this.ev.onTranscript('agent', this.agentText.trim(), true, this.turn);
    this.logger.log('model', { text: this.agentText.trim(), via: 'voice' });
    this.agentText = '';
  }

  private async runTools(
    calls: { id?: string; name?: string; args?: Record<string, unknown> }[],
  ): Promise<void> {
    this.closeUserTurn();
    // Speak first, then act: the model often sends the tool call before (or with) its "I'll click X" sentence.
    // Hold actions until that sentence has started playing, so the highlight lands while it's being said.
    if (calls.some((c) => !READ_ONLY_TOOLS.has(c.name ?? ''))) await this.waitForNarration();
    this.ev.onMode('acting');
    const responses = [];
    for (const c of calls) {
      this.toolStart = Date.now();
      const result = await this.router.run(c.name ?? '', c.args ?? {});
      this.ev.onMetric(`tool_ms:${c.name}`, Date.now() - this.toolStart);
      responses.push({ id: c.id, name: c.name, response: result });
    }
    this.turnAudioStartedAt = 0; // the answer to the tool result is a new stretch of speech
    try {
      this.session?.sendToolResponse({ functionResponses: responses });
    } catch (e) {
      this.logger.log('error', { where: 'sendToolResponse', message: String(e) });
    }
    // Waiting for the answer to the tool result counts as response latency too.
    this.lastUserSpeechAt = Date.now();
    this.awaitingFirstAudio = true;
    this.ev.onMode('thinking');
  }

  /**
   * Waits until the agent's narration for this turn has been playing for NARRATION_LEAD_MS (default 700), or gives up
   * after NARRATION_WAIT_MS (default 900) with no speech. Logs how far ahead of the action the speech started.
   */
  private async waitForNarration(): Promise<void> {
    const t0 = Date.now();
    if (!this.turnAudioStartedAt) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, NARRATION_WAIT_MS);
        this.audioWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    if (this.turnAudioStartedAt) {
      const wait = this.turnAudioStartedAt + NARRATION_LEAD_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const lead = Date.now() - this.turnAudioStartedAt;
      this.ev.onMetric('narration_lead_ms', lead);
      this.logger.log('metric', { name: 'narration_lead_ms', held_ms: Date.now() - t0 }, lead);
    } else {
      this.ev.onMetric('narration_lead_ms', -1); // acted without any narration
      this.logger.log('metric', { name: 'narration_missing', held_ms: Date.now() - t0 }, 0);
    }
  }

  sendAudio(pcm16k: Buffer): void {
    if (this.muted || !this.session) return;
    this.session.sendRealtimeInput({
      audio: { data: pcm16k.toString('base64'), mimeType: `audio/pcm;rate=${AUDIO_IN_RATE}` },
    });
  }

  sendText(text: string): void {
    if (!this.session) return;
    this.turn++;
    this.ev.onTranscript('user', text, true, this.turn);
    this.logger.log('user', { text, via: 'text' });
    this.lastUserSpeechAt = Date.now();
    this.awaitingFirstAudio = true;
    // Typed text goes in as a client turn, as in Google's Live API samples for current models.
    this.session.sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true });
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    // Tell Gemini's VAD the stream paused so it doesn't wait on a half-finished utterance.
    if (muted) this.session?.sendRealtimeInput({ audioStreamEnd: true });
  }

  async reset(): Promise<void> {
    // A clean conversation: drop the resumption handle and reconnect fresh.
    this.resumeHandle = undefined;
    this.userText = '';
    this.agentText = '';
    this.userTurnOpen = false;
    this.ev.onFlush();
    const old = this.session;
    this.session = null;
    this.gen++; // ignore the old connection's close event
    old?.close();
    await this.connect(false);
  }

  async close(): Promise<void> {
    this.closing = true;
    this.gen++;
    this.session?.close();
    this.session = null;
  }
}
