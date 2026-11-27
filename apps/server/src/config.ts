import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';

// pnpm runs workspace scripts from apps/server, so also look for the .env at the repo root.
// (src/config.ts → ../../../.env; dist/src/config.js → ../../../../.env)
const here = dirname(fileURLToPath(import.meta.url));
const envFile = [
  resolve(process.cwd(), '.env'),
  resolve(here, '../../../.env'),
  resolve(here, '../../../../.env'),
].find((p) => existsSync(p));
if (envFile) loadEnv({ path: envFile });

function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  /** Text model for the harness and the web UI's text mode. */
  geminiTextModel: process.env.GEMINI_TEXT_MODEL || 'gemini-3.8-flash',
  /** Live (speech-to-speech) model. Check AI Studio for the current native-audio model name. */
  geminiLiveModel: process.env.GEMINI_LIVE_MODEL || 'gemini-3.8-live',
  geminiVoice: process.env.GEMINI_VOICE ?? 'Aoede',
  espoUrl: (process.env.ESPO_URL ?? 'https://demo.us.espocrm.com').replace(/\/+$/, ''),
  espoUser: process.env.ESPO_USER ?? 'admin',
  espoPass: process.env.ESPO_PASS ?? '1',
  maxSessions: num('MAX_SESSIONS', 3),
  idleTimeoutMs: num('IDLE_TIMEOUT_MS', 300_000),
  /** Hard cap per visitor session (abuse protection). */
  maxSessionMs: num('MAX_SESSION_MS', 600_000),
  /** Sessions one IP may start per 10 minutes. */
  sessionsPerIpPer10Min: num('SESSIONS_PER_IP_PER_10MIN', 6),
  port: num('PORT', 8080),
  headless: process.env.HEADLESS !== 'false',
  viewport: { width: 1280, height: 800 },
} as const;
