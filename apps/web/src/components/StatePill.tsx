import type { AgentMode, TaskState } from '@cva/shared';

const STEPS: { label: string; states: TaskState[] }[] = [
  { label: 'Open form', states: ['GATHERING', 'FORM_OPEN'] },
  { label: 'Fill in', states: ['FILLING'] },
  { label: 'Confirm', states: ['CONFIRMING'] },
  { label: 'Save', states: ['SAVING'] },
  { label: 'Verify', states: ['VERIFYING', 'DONE'] },
];

const MODE_LABEL: Record<AgentMode, string> = {
  idle: 'Ready',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  acting: 'Working in the CRM',
};

/** Where the agent is: what it's doing right now, and how far the contact has got. */
export function StatePill({ task, mode, level }: { task: TaskState; mode: AgentMode; level: number }) {
  const current = STEPS.findIndex((s) => s.states.includes(task));
  return (
    <section className="status" aria-label="Agent status">
      <div className={`presence presence--${mode}`} aria-live="polite">
        <span className="presence__dot" style={{ ['--level' as string]: level.toFixed(2) }} aria-hidden />
        <span className="presence__label">{MODE_LABEL[mode]}</span>
      </div>
      <ol className="steps" aria-label="Progress creating the contact">
        {STEPS.map((s, i) => {
          const done = task === 'DONE' || (current > -1 && i < current);
          const now = i === current && task !== 'DONE';
          return (
            <li
              key={s.label}
              className={`step ${done ? 'step--done' : ''} ${now ? 'step--now' : ''}`}
              aria-current={now ? 'step' : undefined}
            >
              <span className="step__n">{i + 1}</span>
              {s.label}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
