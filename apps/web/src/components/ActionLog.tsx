import { useEffect, useRef } from 'react';
import type { ActionEntry } from '@cva/shared';

/** Receipts: every action the agent took in the CRM and what the screen showed after. */
export function ActionLog({ entries, debug }: { entries: ActionEntry[]; debug: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [entries]);
  const shown = entries.filter((e) => e.tool !== 'get_action_log' || debug);
  return (
    <section className="panel actions" aria-label="Actions taken in the CRM">
      <h2 className="panel__title">What the agent did</h2>
      <ol className="panel__body receipts">
        {shown.length === 0 && (
          <li className="empty">
            Each click and keystroke in the CRM is listed here, with what the screen showed after it.
          </li>
        )}
        {shown.map((e) => (
          <li key={e.seq} className={`receipt ${e.ok ? 'receipt--ok' : 'receipt--fail'}`}>
            <span className="receipt__mark" aria-label={e.ok ? 'succeeded' : 'did not succeed'}>
              {e.ok ? '✓' : '✗'}
            </span>
            <span className="receipt__text">{e.summary}</span>
            {debug && (
              <span className="receipt__meta">
                {e.tool} · {e.durationMs} ms
              </span>
            )}
          </li>
        ))}
        <div ref={end} />
      </ol>
    </section>
  );
}
