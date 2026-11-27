import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { join, resolve } from 'node:path';

export type LogType =
  'session' | 'user' | 'model' | 'tool_call' | 'tool_result' | 'state' | 'metric' | 'error' | 'voice';

export interface LogLine {
  ts: number;
  session: string;
  type: LogType;
  data: unknown;
  latency_ms?: number;
}

export const LOG_DIR = resolve(process.env.LOG_DIR ?? 'logs');

/** One JSONL file per session: logs/<session>.jsonl. Replay with scripts/replay-log.ts. */
export class SessionLogger {
  private stream: WriteStream | null;
  readonly path: string;

  constructor(
    readonly session: string,
    enabled = true,
  ) {
    this.path = join(LOG_DIR, `${session}.jsonl`);
    if (enabled) {
      mkdirSync(LOG_DIR, { recursive: true });
      this.stream = createWriteStream(this.path, { flags: 'a' });
    } else {
      this.stream = null;
    }
  }

  log(type: LogType, data: unknown, latency_ms?: number): void {
    const line: LogLine = { ts: Date.now(), session: this.session, type, data };
    if (latency_ms !== undefined) line.latency_ms = Math.round(latency_ms);
    this.stream?.write(JSON.stringify(line) + '\n');
  }

  close(): Promise<void> {
    return new Promise((r) => {
      if (!this.stream) return r();
      this.stream.end(() => r());
      this.stream = null;
    });
  }
}
