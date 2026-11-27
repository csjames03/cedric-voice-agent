/**
 * WebSocket protocol between the web app and the server. One socket per visitor session.
 *
 * JSON text messages carry control and events (ClientMessage / ServerMessage below).
 * Binary messages carry bulk data, with a 1-byte type prefix (BinaryKind):
 *   client→server  [0x01][PCM16 LE mono 16 kHz]   mic audio
 *   server→client  [0x02][PCM16 LE mono 24 kHz]   agent speech
 *   server→client  [0x03][JPEG bytes]             CRM screencast frame
 */

export type TaskState =
  'IDLE' | 'GATHERING' | 'FORM_OPEN' | 'FILLING' | 'CONFIRMING' | 'SAVING' | 'VERIFYING' | 'DONE';

export type AgentMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'acting';

export type SessionMode = 'voice' | 'text';

export const BinaryKind = {
  AudioIn: 0x01,
  AudioOut: 0x02,
  Frame: 0x03,
} as const;

export const AUDIO_IN_RATE = 16_000;
export const AUDIO_OUT_RATE = 24_000;

export interface ActionEntry {
  seq: number;
  ts: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** One plain-English line describing what happened, built from observed screen state. */
  summary: string;
  /** Values the screen showed after the action (if any). */
  observed?: Record<string, unknown>;
  durationMs: number;
}

export interface SavedRecord {
  id: string;
  name: string;
  url: string;
}

// ───────── client → server ─────────

export type ClientMessage =
  | { type: 'start'; mode: SessionMode }
  | { type: 'stop' }
  | { type: 'reset' }
  | { type: 'text_in'; text: string }
  | { type: 'mute'; muted: boolean }
  | { type: 'ping'; t: number };

// ───────── server → client ─────────

export type ServerMessage =
  | { type: 'ready'; sessionId: string; mode: SessionMode; viewport: { width: number; height: number } }
  | { type: 'busy'; message: string }
  | { type: 'transcript'; role: 'user' | 'agent'; text: string; final: boolean; turn: number }
  | { type: 'action'; entry: ActionEntry }
  | { type: 'state'; task_state: TaskState; mode: AgentMode }
  | { type: 'record'; record: SavedRecord }
  | { type: 'audio_flush' }
  | { type: 'metric'; name: string; ms: number }
  | { type: 'error'; code: ErrorCode; message: string }
  | { type: 'ended'; reason: string }
  | { type: 'pong'; t: number };

export type ErrorCode =
  'bad_request' | 'crm_unavailable' | 'model_unavailable' | 'rate_limited' | 'session_limit' | 'internal';

export function encodeBinary(kind: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.byteLength + 1);
  out[0] = kind;
  out.set(payload, 1);
  return out;
}
