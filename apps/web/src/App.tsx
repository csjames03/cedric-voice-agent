import { useEffect, useRef, useState } from 'react';
import { ActionLog } from './components/ActionLog';
import { CrmView, type CrmViewHandle } from './components/CrmView';
import { StatePill } from './components/StatePill';
import { Transcript } from './components/Transcript';
import { useSession } from './useSession';

const debug = new URLSearchParams(location.search).has('debug');

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

export function App() {
  const view = useRef<CrmViewHandle>(null);
  const { state: s, start, stop, reset, sendText, setMuted, level } = useSession(view);
  const [text, setText] = useState('');
  const [lvl, setLvl] = useState(0);
  const running = s.phase === 'live' || s.phase === 'connecting';

  // Presence dot follows the voice level.
  useEffect(() => {
    if (!running || s.mode !== 'voice') return;
    let raf = 0;
    const tick = () => {
      setLvl(level());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running, s.mode, level]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    sendText(t);
    setText('');
  };

  const placeholder =
    s.phase === 'connecting'
      ? 'Opening the CRM…'
      : s.phase === 'busy'
        ? 'All demo slots are in use right now.'
        : 'The CRM will appear here once you start.';

  return (
    <div className="app">
      <header className="masthead">
        <h1>Voice guide for EspoCRM</h1>
        <p className="masthead__hint">
          Click <strong>Start talking</strong> and say “Help me add a new contact.” You can also fix a saved
          contact or move a deal to another stage. Interrupt any time to correct a value or ask a question.
        </p>
      </header>

      <main className="stage">
        <CrmView
          ref={view}
          live={s.live && running}
          acting={s.agent === 'acting'}
          placeholder={placeholder}
        />

        <aside className="side">
          <StatePill task={s.task} mode={running ? s.agent : 'idle'} level={lvl} />
          {s.record && (
            <a className="saved" href={s.record.url} target="_blank" rel="noreferrer">
              <strong>Saved: {s.record.name}</strong>
              <span>Open the record in EspoCRM (log in as admin if asked)</span>
            </a>
          )}
          <Transcript lines={s.lines} />
          <ActionLog entries={s.actions} debug={debug} />
        </aside>
      </main>

      <footer className="dock">
        {!running ? (
          <div className="dock__start">
            <button className="btn btn--primary" onClick={() => void start('voice')}>
              Start talking
            </button>
            <button className="btn btn--quiet" onClick={() => void start('text')}>
              Type instead
            </button>
          </div>
        ) : (
          <div className="dock__controls">
            {s.mode === 'voice' && (
              <button className="btn" aria-pressed={s.muted} onClick={() => setMuted(!s.muted)}>
                {s.muted ? 'Unmute mic' : 'Mute mic'}
              </button>
            )}
            <button className="btn" onClick={reset} disabled={s.phase !== 'live'}>
              Start over
            </button>
            <button className="btn btn--quiet" onClick={stop}>
              End session
            </button>
          </div>
        )}
        <form className="dock__type" onSubmit={submit}>
          <label htmlFor="say" className="sr-only">
            Type a message to the agent
          </label>
          <input
            id="say"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              s.mode === 'voice' ? 'Or type here' : 'Try: add contact Maria Santos, maria@acme.com'
            }
            disabled={s.phase !== 'live'}
            autoComplete="off"
          />
          <button className="btn" type="submit" disabled={s.phase !== 'live' || !text.trim()}>
            Send
          </button>
        </form>
        {(s.error || s.notice) && (
          <p className={`dock__note ${s.error ? 'dock__note--error' : ''}`} role="status">
            {s.error ?? s.notice}
          </p>
        )}
        {debug && (
          <dl className="metrics" data-testid="metrics">
            {Object.entries(s.metrics)
              .filter(
                ([k]) =>
                  k === 'response_start_ms' ||
                  k === 'turn_ms' ||
                  k === 'audio_in_hz' ||
                  k.startsWith('tool_ms'),
              )
              .map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>
                    median {median(v)} {k.endsWith('_hz') ? 'Hz' : 'ms'} (n={v.length})
                  </dd>
                </div>
              ))}
          </dl>
        )}
      </footer>
    </div>
  );
}
