/**
 * Phase 4: GeminiLive message handling, with a fake Live connection injected (no network, no key).
 * Checks the glue around Gemini: transcripts, barge-in flush, tool calls → responses, reconnect on goAway with
 * context, rate-limit handling, mute. Real voice quality/latency still needs the real model (see docs/status.md).
 *
 *   pnpm --filter @cva/server p4
 */
import type { LiveConnectParameters, LiveServerMessage } from '@google/genai';
import { GeminiLive, type LiveSessionLike } from '../src/voice/GeminiLive.js';
import type { BrainEvents } from '../src/session/brain.js';
import type { ToolRouter } from '../src/agent/tools.js';
import { SessionLogger } from '../src/log/SessionLogger.js';

class FakeConn implements LiveSessionLike {
  sent: { kind: string; payload: unknown }[] = [];
  closed = false;
  constructor(readonly params: LiveConnectParameters) {}
  sendRealtimeInput(p: unknown) {
    this.sent.push({ kind: 'realtime', payload: p });
  }
  sendToolResponse(p: unknown) {
    this.sent.push({ kind: 'tool_response', payload: p });
  }
  sendClientContent(p: unknown) {
    this.sent.push({ kind: 'client_content', payload: p });
  }
  close() {
    this.closed = true;
  }
  emit(m: Partial<LiveServerMessage>) {
    this.params.callbacks.onmessage(m as LiveServerMessage);
  }
  drop(code: number, reason: string) {
    this.params.callbacks.onclose?.({ code, reason } as CloseEvent);
  }
}

function setup() {
  const conns: FakeConn[] = [];
  const events: { kind: string; data?: unknown }[] = [];
  const toolCalls: { name: string; args: unknown }[] = [];
  const router = {
    run: async (name: string, args: unknown) => {
      toolCalls.push({ name, args });
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, task_state: 'FORM_OPEN' };
    },
    contextSummary: () => 'Task state: FILLING. Form values so far: lastName=Santos.',
  } as unknown as ToolRouter;
  const ev: BrainEvents = {
    onTranscript: (role, text, final, turn) =>
      events.push({ kind: 'transcript', data: { role, text, final, turn } }),
    onAudio: (pcm) => events.push({ kind: 'audio', data: pcm.byteLength }),
    onFlush: () => events.push({ kind: 'flush' }),
    onMode: (m) => events.push({ kind: 'mode', data: m }),
    onError: (code, message) => events.push({ kind: 'error', data: { code, message } }),
    onMetric: (name, ms) => events.push({ kind: 'metric', data: { name, ms } }),
  };
  const live = new GeminiLive(router, new SessionLogger('p4', false), ev, async (p) => {
    const c = new FakeConn(p);
    conns.push(c);
    return c;
  });
  return { live, conns, events, toolCalls, last: () => conns.at(-1)! };
}

const audioPart = (bytes = 960) => ({
  modelTurn: {
    parts: [
      { inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(bytes).toString('base64') } },
    ],
  },
});
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

type T = { name: string; run: () => Promise<string | true> };
const tests: T[] = [
  {
    name: 'Narration first: an action waits until the agent has been speaking ~700 ms',
    async run() {
      const { live, last, toolCalls, events } = setup();
      await live.start();
      const t0 = Date.now();
      let startedAt = 0;
      const origLen = toolCalls.length;
      last().emit({ toolCall: { functionCalls: [{ id: 'n1', name: 'open_create_contact', args: {} }] } });
      await tick(200);
      last().emit({ serverContent: audioPart() }); // speech starts 200 ms after the call
      while (toolCalls.length === origLen && Date.now() - t0 < 3000) await tick(10);
      startedAt = Date.now() - t0;
      const lead = events.find(
        (e) => e.kind === 'metric' && (e.data as { name: string }).name === 'narration_lead_ms',
      );
      const ms = (lead?.data as { ms: number } | undefined)?.ms ?? -99;
      return (startedAt >= 880 && startedAt < 1200 && ms >= 690) || JSON.stringify({ startedAt, ms });
    },
  },
  {
    name: 'Read-only tools (read_form, find_opportunity…) run at once, no narration wait',
    async run() {
      const { live, last, toolCalls } = setup();
      await live.start();
      const t0 = Date.now();
      last().emit({ toolCall: { functionCalls: [{ id: 'r1', name: 'read_form', args: {} }] } });
      while (!toolCalls.length && Date.now() - t0 < 2000) await tick(5);
      const ms = Date.now() - t0;
      return ms < 100 || `waited ${ms} ms`;
    },
  },
  {
    name: 'Bad model name (HTTP 404 on handshake) → one clear error, no retry loop',
    async run() {
      let attempts = 0;
      const live = new GeminiLive(
        { contextSummary: () => '' } as unknown as ToolRouter,
        new SessionLogger('p4', false),
        { onTranscript() {}, onAudio() {}, onFlush() {}, onMode() {}, onError() {}, onMetric() {} },
        async (p) => {
          attempts++;
          // Like the real SDK: the socket closes, then connect() rejects.
          p.callbacks.onclose?.({ code: 1006, reason: '' } as CloseEvent);
          throw new Error('Live connection failed before setup completed: Unexpected server response: 404');
        },
      );
      const err = await live.start().then(
        () => null,
        (e: Error) => e,
      );
      await tick(1500);
      return (
        (attempts === 1 && /GEMINI_LIVE_MODEL/.test(err?.message ?? '')) ||
        JSON.stringify({ attempts, err: err?.message })
      );
    },
  },
  {
    name: "Configured model 404s → picks an available Live model from the key's list and connects",
    async run() {
      const tried: string[] = [];
      const models = [
        { name: 'gemini-3.5-flash-lite', displayName: '', actions: ['generateContent'] },
        { name: 'gemini-3.5-live-translate-preview', displayName: '', actions: ['bidiGenerateContent'] },
        { name: 'gemini-3.1-flash-live-preview', displayName: '', actions: ['bidiGenerateContent'] },
        { name: 'gemini-3.9-live-extended-thinking', displayName: '', actions: ['bidiGenerateContent'] },
      ];
      const live = new GeminiLive(
        { contextSummary: () => '' } as unknown as ToolRouter,
        new SessionLogger('p4', false),
        { onTranscript() {}, onAudio() {}, onFlush() {}, onMode() {}, onError() {}, onMetric() {} },
        async (p) => {
          tried.push(p.model);
          if (tried.length === 1) throw new Error('Unexpected server response: 404');
          return new FakeConn(p);
        },
        async () => models,
      );
      const err = await live.start().then(
        () => null,
        (e: Error) => e.message,
      );
      return (!err && tried[1] === 'gemini-3.1-flash-live-preview') || JSON.stringify({ tried, err });
    },
  },
  {
    name: 'Config: audio out, tools, both transcriptions, resumption, compression',
    async run() {
      const { live, last } = setup();
      await live.start();
      const c = last().params;
      const cfg = c.config!;
      const ok =
        cfg.responseModalities?.[0] === 'AUDIO' &&
        !!cfg.inputAudioTranscription &&
        !!cfg.outputAudioTranscription &&
        !!cfg.sessionResumption &&
        !!cfg.contextWindowCompression &&
        JSON.stringify(cfg.tools).includes('save_record');
      return ok || JSON.stringify(cfg).slice(0, 300);
    },
  },
  {
    name: 'Mic audio is forwarded as 16 kHz PCM; muting stops it and signals stream end',
    async run() {
      const { live, last } = setup();
      await live.start();
      live.sendAudio(Buffer.alloc(1024));
      live.setMuted(true);
      live.sendAudio(Buffer.alloc(1024));
      const s = last().sent;
      const audio = s.filter((x) => JSON.stringify(x.payload).includes('audio/pcm;rate=16000'));
      const end = s.some((x) => JSON.stringify(x.payload).includes('audioStreamEnd'));
      return (audio.length === 1 && end) || JSON.stringify(s).slice(0, 300);
    },
  },
  {
    name: 'Transcripts: user partials then final; agent text final on turnComplete; latency metric',
    async run() {
      const { live, last, events } = setup();
      await live.start();
      last().emit({ serverContent: { inputTranscription: { text: 'help me add ' } } });
      last().emit({ serverContent: { inputTranscription: { text: 'a contact' } } });
      await tick(30);
      last().emit({ serverContent: audioPart() });
      last().emit({ serverContent: { outputTranscription: { text: 'Sure, ' } } });
      last().emit({ serverContent: { outputTranscription: { text: "I'll open the form." } } });
      last().emit({ serverContent: { turnComplete: true } });
      const tr = events
        .filter((e) => e.kind === 'transcript')
        .map((e) => e.data as { role: string; text: string; final: boolean });
      const userFinal = tr.find((t) => t.role === 'user' && t.final);
      const agentFinal = tr.find((t) => t.role === 'agent' && t.final);
      const metric = events.find(
        (e) => e.kind === 'metric' && (e.data as { name: string }).name === 'response_start_ms',
      );
      return (
        (userFinal?.text === 'help me add a contact' &&
          agentFinal?.text === "Sure, I'll open the form." &&
          !!metric) ||
        JSON.stringify(tr)
      );
    },
  },
  {
    name: 'Barge-in: `interrupted` flushes the client player at once',
    async run() {
      const { live, last, events } = setup();
      await live.start();
      last().emit({ serverContent: audioPart() });
      const t0 = Date.now();
      last().emit({ serverContent: { interrupted: true } });
      const flush = events.findIndex((e) => e.kind === 'flush');
      return (flush > -1 && Date.now() - t0 < 50) || JSON.stringify(events);
    },
  },
  {
    name: 'Tool call → router → tool response with matching id; mode acting then thinking',
    async run() {
      const { live, last, events, toolCalls } = setup();
      await live.start();
      last().emit({ toolCall: { functionCalls: [{ id: 'fc1', name: 'open_create_contact', args: {} }] } });
      await tick(1100); // no narration in this test: waits the max (900 ms), then acts
      const resp = last().sent.find((x) => x.kind === 'tool_response')?.payload as {
        functionResponses: { id: string; name: string }[];
      };
      const modes = events.filter((e) => e.kind === 'mode').map((e) => e.data);
      return (
        (toolCalls[0]?.name === 'open_create_contact' &&
          resp?.functionResponses[0]?.id === 'fc1' &&
          modes.includes('acting') &&
          modes.at(-1) === 'thinking') ||
        JSON.stringify({ toolCalls, resp, modes })
      );
    },
  },
  {
    name: 'goAway → reconnect with the resumption handle (no context re-send needed)',
    async run() {
      const { live, conns, last } = setup();
      await live.start();
      last().emit({ sessionResumptionUpdate: { resumable: true, newHandle: 'h-123' } });
      last().emit({ goAway: { timeLeft: '5s' } });
      await tick(30);
      const second = conns[1];
      const handle = (second?.params.config?.sessionResumption as { handle?: string } | undefined)?.handle;
      const resent = second?.sent.some((x) => x.kind === 'client_content');
      return (
        (conns.length === 2 && conns[0]!.closed && handle === 'h-123' && !resent) ||
        JSON.stringify({ n: conns.length, handle, resent })
      );
    },
  },
  {
    name: 'Unexpected close without a handle → fresh session primed with the task summary',
    async run() {
      const { live, conns, last } = setup();
      await live.start();
      last().drop(1011, 'internal error');
      await tick(30);
      const prime = conns[1]?.sent.find((x) => x.kind === 'client_content');
      return (
        (conns.length === 2 && JSON.stringify(prime).includes('lastName=Santos')) ||
        JSON.stringify(conns[1]?.sent)
      );
    },
  },
  {
    name: 'Quota close → rate_limited error, no reconnect loop',
    async run() {
      const { live, conns, last, events } = setup();
      await live.start();
      last().drop(1011, 'RESOURCE_EXHAUSTED: quota exceeded');
      await tick(30);
      const err = events.find((e) => e.kind === 'error')?.data as { code: string } | undefined;
      return (conns.length === 1 && err?.code === 'rate_limited') || JSON.stringify({ n: conns.length, err });
    },
  },
  {
    name: 'Reset: fresh connection, old close event ignored (no double reconnect)',
    async run() {
      const { live, conns } = setup();
      await live.start();
      const first = conns[0]!;
      await live.reset();
      first.drop(1000, 'closed by client'); // late close from the old connection
      await tick(30);
      return conns.length === 2 || `connections: ${conns.length}`;
    },
  },
];

let failed = 0;
for (const t of tests) {
  let r: string | true;
  try {
    r = await t.run();
  } catch (e) {
    r = `threw: ${e instanceof Error ? e.stack : String(e)}`;
  }
  if (r === true) console.log(`✓ ${t.name}`);
  else {
    failed++;
    console.log(`✗ ${t.name}\n    ${r}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
