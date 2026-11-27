import { useEffect, useRef } from 'react';

export interface Line {
  key: string;
  role: 'user' | 'agent';
  text: string;
  final: boolean;
}

export function Transcript({ lines }: { lines: Line[] }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [lines]);
  return (
    <section className="panel transcript" aria-label="Conversation">
      <h2 className="panel__title">Conversation</h2>
      <div className="panel__body" aria-live="polite">
        {lines.length === 0 && (
          <p className="empty">What you say and what the agent says will show up here.</p>
        )}
        {lines.map((l) => (
          <p key={l.key} className={`say say--${l.role} ${l.final ? '' : 'say--partial'}`}>
            <span className="say__who">{l.role === 'user' ? 'You' : 'Agent'}</span>
            {l.text}
          </p>
        ))}
        <div ref={end} />
      </div>
    </section>
  );
}
