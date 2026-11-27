import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ActionEntry, AgentMode, SavedRecord, ServerMessage, SessionMode, TaskState } from '@cva/shared';
import { AudioPlayer } from './audio/AudioPlayer';
import { MicCapture } from './audio/MicCapture';
import { CrmSocket } from './ws/client';
import type { Line } from './components/Transcript';
import type { CrmViewHandle } from './components/CrmView';

export type Phase = 'idle' | 'connecting' | 'live' | 'busy' | 'ended';

export interface State {
  phase: Phase;
  mode: SessionMode;
  task: TaskState;
  agent: AgentMode;
  lines: Line[];
  actions: ActionEntry[];
  record: SavedRecord | null;
  error: string | null;
  notice: string | null;
  muted: boolean;
  live: boolean;
  metrics: Record<string, number[]>;
}

const initial: State = {
  phase: 'idle',
  mode: 'voice',
  task: 'IDLE',
  agent: 'idle',
  lines: [],
  actions: [],
  record: null,
  error: null,
  notice: null,
  muted: false,
  live: false,
  metrics: {},
};

type Action =
  | { t: 'connecting'; mode: SessionMode }
  | { t: 'msg'; m: ServerMessage }
  | { t: 'frame' }
  | { t: 'speaking'; on: boolean }
  | { t: 'muted'; on: boolean }
  | { t: 'closed'; reason: string }
  | { t: 'error'; message: string }
  | { t: 'clear' };

function reducer(s: State, a: Action): State {
  switch (a.t) {
    case 'connecting':
      return { ...initial, phase: 'connecting', mode: a.mode };
    case 'frame':
      return s.live ? s : { ...s, live: true };
    case 'speaking':
      // The player knows best when the agent's voice is actually audible.
      if (a.on) return { ...s, agent: 'speaking' };
      return s.agent === 'speaking' ? { ...s, agent: s.mode === 'voice' ? 'listening' : 'idle' } : s;
    case 'muted':
      return { ...s, muted: a.on };
    case 'closed':
      return s.phase === 'busy'
        ? s
        : { ...s, phase: 'ended', agent: 'idle', notice: s.notice ?? `Session ended: ${a.reason}` };
    case 'error':
      return { ...s, error: a.message };
    case 'clear':
      return { ...s, lines: [], actions: [], record: null, error: null, task: 'IDLE' };
    case 'msg': {
      const m = a.m;
      switch (m.type) {
        case 'ready':
          return { ...s, phase: 'live', mode: m.mode };
        case 'busy':
          return { ...s, phase: 'busy', notice: m.message };
        case 'state':
          return {
            ...s,
            task: m.task_state,
            agent: s.agent === 'speaking' && m.mode !== 'acting' ? s.agent : m.mode,
          };
        case 'transcript': {
          const key = `${m.role}-${m.turn}`;
          const i = s.lines.findIndex((l) => l.key === key);
          const line: Line = { key, role: m.role, text: m.text, final: m.final };
          // Text mode sends several agent lines in one turn: append those instead of replacing.
          if (i > -1 && s.lines[i]!.final && m.final && m.role === 'agent' && s.mode === 'text') {
            const k2 = `${key}-${s.lines.length}`;
            return { ...s, lines: [...s.lines, { ...line, key: k2 }] };
          }
          if (i > -1) {
            const lines = s.lines.slice();
            lines[i] = line;
            return { ...s, lines };
          }
          return { ...s, lines: [...s.lines, line] };
        }
        case 'action':
          return { ...s, actions: [...s.actions, m.entry] };
        case 'record':
          return { ...s, record: m.record };
        case 'error':
          return { ...s, error: m.message };
        case 'ended':
          return { ...s, notice: `Session ended: ${m.reason}` };
        case 'metric': {
          const arr = (s.metrics[m.name] ?? []).concat(m.ms).slice(-50);
          return { ...s, metrics: { ...s.metrics, [m.name]: arr } };
        }
        default:
          return s;
      }
    }
  }
}

export function useSession(view: React.RefObject<CrmViewHandle | null>) {
  const [state, dispatch] = useReducer(reducer, initial);
  const sock = useRef<CrmSocket | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const player = useRef<AudioPlayer | null>(null);
  const mic = useRef<MicCapture | null>(null);

  const teardown = useCallback(() => {
    mic.current?.stop();
    player.current?.close();
    void ctx.current?.close().catch(() => {});
    sock.current?.close();
    mic.current = null;
    player.current = null;
    ctx.current = null;
    sock.current = null;
  }, []);

  useEffect(() => teardown, [teardown]);

  const start = useCallback(
    async (mode: SessionMode) => {
      teardown();
      dispatch({ t: 'connecting', mode });
      try {
        if (mode === 'voice') {
          // Created inside the click handler so the browser allows audio playback.
          const ac = new AudioContext();
          ctx.current = ac;
          const p = new AudioPlayer(ac);
          p.onPlayingChange = (on) => dispatch({ t: 'speaking', on });
          await p.unlock();
          player.current = p;
        }
        const s = new CrmSocket({
          onMessage: (m) => {
            if (m.type === 'audio_flush') player.current?.flush();
            dispatch({ t: 'msg', m });
          },
          onFrame: (jpeg) => {
            view.current?.draw(jpeg);
            dispatch({ t: 'frame' });
          },
          onAudio: (pcm) => player.current?.enqueue(pcm),
          onClose: (reason) => {
            mic.current?.stop();
            player.current?.flush();
            dispatch({ t: 'closed', reason });
          },
        });
        sock.current = s;
        await s.ready();
        if (mode === 'voice' && ctx.current) {
          const m = new MicCapture(ctx.current, (pcm) => s.sendAudio(pcm));
          await m.start();
          mic.current = m;
        }
        s.send({ type: 'start', mode });
      } catch (e) {
        const msg =
          e instanceof DOMException && e.name === 'NotAllowedError'
            ? 'Microphone access was blocked. Allow the mic in your browser, or use text mode.'
            : e instanceof Error
              ? e.message
              : String(e);
        dispatch({ t: 'error', message: msg });
        dispatch({ t: 'closed', reason: 'could not start' });
        teardown();
      }
    },
    [teardown, view],
  );

  const stop = useCallback(() => {
    sock.current?.send({ type: 'stop' });
    teardown();
  }, [teardown]);

  const reset = useCallback(() => {
    player.current?.flush();
    sock.current?.send({ type: 'reset' });
    dispatch({ t: 'clear' });
  }, []);

  const sendText = useCallback((text: string) => sock.current?.send({ type: 'text_in', text }), []);

  const setMuted = useCallback((on: boolean) => {
    if (mic.current) mic.current.muted = on;
    sock.current?.send({ type: 'mute', muted: on });
    dispatch({ t: 'muted', on });
  }, []);

  /** 0–1 loudness of whoever is talking, for the presence dot. */
  const level = useCallback((): number => {
    const a = player.current?.playing ? player.current.analyser : mic.current?.analyser;
    if (!a) return 0;
    const buf = new Uint8Array(a.fftSize);
    a.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / buf.length) * 4);
  }, []);

  return { state, start, stop, reset, sendText, setMuted, level };
}
