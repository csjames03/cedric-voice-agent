import { GoogleGenAI, type Content, type FunctionCall, type Part } from '@google/genai';
import type { SessionLogger } from '../log/SessionLogger.js';
import { SYSTEM_PROMPT } from './systemPrompt.js';
import { listModels, pickTextModel } from '../voice/liveModels.js';
import { TOOL_DECLARATIONS } from './toolSchemas.js';
import type { ToolRouter } from './tools.js';

/** One model step: the content to keep in history, its text, and any tool calls. */
export interface ModelStep {
  content: Content;
  text: string;
  calls: FunctionCall[];
}

/** Anything that can take a conversation and produce the next model step (Gemini, or a script in tests). */
export interface ChatModel {
  generate(history: Content[]): Promise<ModelStep>;
}

export class GeminiChatModel implements ChatModel {
  private readonly ai: GoogleGenAI;
  /** Shared across sessions once a fallback was picked. */
  private static resolved: string | null = null;
  static TIMEOUT_MS = 25_000;
  private model: string;
  private triedFallback = false;

  constructor(
    private readonly apiKey: string,
    model: string,
  ) {
    // Pin v1beta: this SDK defaults to v1, which lags behind on newer models and features.
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
    this.model = GeminiChatModel.resolved ?? model;
  }

  async generate(history: Content[]): Promise<ModelStep> {
    try {
      return await this.call(history);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.triedFallback || !/\b404\b|NOT_FOUND|not found/i.test(msg)) throw e;
      // The configured text model isn't available to this key: pick one it can use.
      this.triedFallback = true;
      const pick = pickTextModel(await listModels(this.apiKey).catch(() => []), [this.model]);
      if (!pick)
        throw new Error(
          `Text model "${this.model}" not found for this API key and no fallback is available. Run \`pnpm models\`.`,
        );
      console.warn(
        `[text] "${this.model}" isn't available to this key; using "${pick}" (set GEMINI_TEXT_MODEL to silence this).`,
      );
      this.model = pick;
      GeminiChatModel.resolved = pick;
      return this.call(history);
    }
  }

  private async call(history: Content[]): Promise<ModelStep> {
    // Never hang the conversation on a slow or stuck request: fail loudly instead.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), GeminiChatModel.TIMEOUT_MS);
    let res;
    try {
      res = await this.ai.models.generateContent({
        model: this.model,
        contents: history,
        config: {
          systemInstruction: SYSTEM_PROMPT,
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          temperature: 0.3,
          abortSignal: abort.signal,
        },
      });
    } catch (e) {
      if (abort.signal.aborted) {
        throw new Error(
          `Text model "${this.model}" did not answer within ${GeminiChatModel.TIMEOUT_MS / 1000} s (it may be rate-limited).`,
        );
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
    // Keep the model's content as returned (including thought signatures, which newer models require back).
    const content = res.candidates?.[0]?.content ?? { role: 'model', parts: [] };
    return {
      content: { role: 'model', parts: content.parts ?? [] },
      text: res.text ?? '',
      calls: res.functionCalls ?? [],
    };
  }
}

export interface TextAgentEvents {
  onAgentText?: (text: string) => void;
  onThinking?: (thinking: boolean) => void;
}

/**
 * Typed-chat agent: user text in → model ⇄ tools until the model answers in text.
 * Used by the text harness (Phase 2) and the web UI's text mode (Phase 3).
 */
export class TextAgent {
  private history: Content[] = [];
  private busy: Promise<unknown> = Promise.resolve();
  static readonly MAX_STEPS = 12;

  constructor(
    private readonly model: ChatModel,
    private readonly router: ToolRouter,
    private readonly logger?: SessionLogger,
    private readonly events: TextAgentEvents = {},
  ) {}

  reset(): void {
    this.history = [];
  }

  /** Handles one user message. Messages are processed in order. Resolves with the agent's final reply. */
  send(text: string): Promise<string> {
    const run = this.busy.then(() => this.turn(text));
    this.busy = run.catch(() => {});
    return run;
  }

  private async turn(text: string): Promise<string> {
    this.logger?.log('user', { text });
    this.history.push({ role: 'user', parts: [{ text }] });
    const replies: string[] = [];
    this.events.onThinking?.(true);
    try {
      for (let step = 0; step < TextAgent.MAX_STEPS; step++) {
        const t0 = Date.now();
        const res = await this.model.generate(this.history);
        this.logger?.log(
          'model',
          { text: res.text, calls: res.calls.map((c) => ({ name: c.name, args: c.args })) },
          Date.now() - t0,
        );
        this.history.push(res.content);
        if (res.text.trim()) {
          replies.push(res.text.trim());
          this.events.onAgentText?.(res.text.trim());
        }
        if (!res.calls.length) return replies.join('\n');

        const parts: Part[] = [];
        for (const call of res.calls) {
          const result = await this.router.run(call.name ?? '', (call.args ?? {}) as Record<string, unknown>);
          parts.push({ functionResponse: { id: call.id, name: call.name, response: result } });
        }
        this.history.push({ role: 'user', parts });
      }
      const msg = 'Sorry, I got stuck there. Could you say that again?';
      this.events.onAgentText?.(msg);
      return [...replies, msg].join('\n');
    } finally {
      this.events.onThinking?.(false);
    }
  }
}
