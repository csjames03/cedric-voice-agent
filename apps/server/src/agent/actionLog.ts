import type { ActionEntry } from '@cva/shared';

/**
 * Every tool call, in order, with what the screen showed afterwards.
 * This is the single source for "what did you do?", and it's what the UI's Actions panel shows.
 */
export class ActionLog {
  private entries: ActionEntry[] = [];
  private seq = 0;
  onAppend?: (e: ActionEntry) => void;

  append(e: Omit<ActionEntry, 'seq' | 'ts'>): ActionEntry {
    const entry: ActionEntry = { ...e, seq: ++this.seq, ts: Date.now() };
    this.entries.push(entry);
    this.onAppend?.(entry);
    return entry;
  }

  all(): readonly ActionEntry[] {
    return this.entries;
  }

  last(n = 20): ActionEntry[] {
    return this.entries.slice(-n);
  }

  /** Compact form for the model: just what happened, in plain words. */
  forModel(n = 20): { step: number; ok: boolean; what: string }[] {
    return this.last(n).map((e) => ({ step: e.seq, ok: e.ok, what: e.summary }));
  }

  clear(): void {
    this.entries = [];
    this.seq = 0;
  }
}
