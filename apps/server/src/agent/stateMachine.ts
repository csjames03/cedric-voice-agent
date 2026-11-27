import type { TaskState } from '@cva/shared';

export type ToolName =
  | 'get_screen_state'
  | 'open_create_contact'
  | 'set_fields'
  | 'set_account'
  | 'read_form'
  | 'request_confirmation'
  | 'save_record'
  | 'verify_record'
  | 'cancel_task'
  | 'get_action_log'
  | 'point_to'
  | 'open_contact_for_edit'
  | 'find_opportunity'
  | 'open_opportunity'
  | 'set_stage';

/** What the current task is. The same states and safety steps apply to all three. */
export type TaskKind = 'create_contact' | 'edit_contact' | 'move_opportunity';

/** Tools that only make sense for some kinds of task. */
const KIND_ONLY: Partial<Record<ToolName, { kinds: TaskKind[]; hint: string }>> = {
  set_fields: {
    kinds: ['create_contact', 'edit_contact'],
    hint: 'this task is an opportunity; use set_stage',
  },
  set_account: {
    kinds: ['create_contact', 'edit_contact'],
    hint: 'this task is an opportunity; use set_stage',
  },
  set_stage: { kinds: ['move_opportunity'], hint: 'this task is a contact; use set_fields' },
};

const ANY: readonly TaskState[] = [
  'IDLE',
  'GATHERING',
  'FORM_OPEN',
  'FILLING',
  'CONFIRMING',
  'SAVING',
  'VERIFYING',
  'DONE',
];

/** Which task states each tool may run in. The code enforces this, not the prompt. */
export const ALLOWED: Record<ToolName, readonly TaskState[]> = {
  get_screen_state: ANY,
  get_action_log: ANY,
  point_to: ANY,
  open_create_contact: ['IDLE', 'GATHERING', 'DONE'],
  open_contact_for_edit: ['IDLE', 'GATHERING', 'DONE'],
  find_opportunity: ['IDLE', 'GATHERING', 'DONE'],
  open_opportunity: ['IDLE', 'GATHERING', 'DONE'],
  set_stage: ['FORM_OPEN', 'FILLING', 'CONFIRMING'],
  set_fields: ['FORM_OPEN', 'FILLING', 'CONFIRMING'],
  set_account: ['FORM_OPEN', 'FILLING', 'CONFIRMING'],
  read_form: ['FORM_OPEN', 'FILLING', 'CONFIRMING'],
  request_confirmation: ['FILLING', 'CONFIRMING'],
  save_record: ['CONFIRMING'],
  verify_record: ['VERIFYING', 'DONE'],
  // Before SAVING nothing is in the database, so cancelling is clean. After that, the record exists.
  cancel_task: ['IDLE', 'GATHERING', 'FORM_OPEN', 'FILLING', 'CONFIRMING'],
};

/** What the model should do instead, shown when a call is rejected. */
const HINTS: Partial<Record<ToolName, Partial<Record<TaskState, string>>>> = {
  save_record: {
    FILLING: 'call request_confirmation, read the values back, and wait for an explicit yes first',
    FORM_OPEN: 'fill the fields, then call request_confirmation and wait for an explicit yes',
    IDLE: 'there is no open form; call open_create_contact first',
    DONE: 'the contact is already saved',
    SAVING: 'a save is already in progress',
    VERIFYING: 'the record is saved; call verify_record',
  },
  request_confirmation: {
    FORM_OPEN: 'set at least the last name with set_fields first',
    IDLE: 'call open_create_contact first',
  },
  set_fields: {
    IDLE: 'open a form first: open_create_contact, or open_contact_for_edit for a saved contact',
    GATHERING: 'open a form first: open_create_contact, or open_contact_for_edit for a saved contact',
    DONE: 'the record is already saved; to change it, call open_contact_for_edit (no arguments = the contact just saved)',
  },
  set_account: {
    IDLE: 'open a form first: open_create_contact, or open_contact_for_edit for a saved contact',
    GATHERING: 'open a form first: open_create_contact, or open_contact_for_edit for a saved contact',
    DONE: 'the record is already saved; to change it, call open_contact_for_edit (no arguments = the contact just saved)',
  },
  set_stage: {
    IDLE: 'call find_opportunity, then open_opportunity first',
    GATHERING: 'call open_opportunity first',
    DONE: 'the change is already saved; call open_opportunity to change it again',
  },
  cancel_task: {
    SAVING: 'the record is being saved and can no longer be cancelled',
    VERIFYING: 'the record is already saved; it cannot be cancelled',
    DONE: 'the record is already saved; it cannot be cancelled',
  },
  open_create_contact: {
    FORM_OPEN: 'a form is already open; finish it or call cancel_task first',
    FILLING: 'a form is already open with values in it; finish it or call cancel_task first',
    CONFIRMING: 'a form is waiting for confirmation; finish it or call cancel_task first',
  },
  open_contact_for_edit: {
    FORM_OPEN: 'a form is already open; finish it or call cancel_task first',
    FILLING: 'a form is already open with values in it; finish it or call cancel_task first',
    CONFIRMING: 'a form is waiting for confirmation; finish it or call cancel_task first',
  },
  open_opportunity: {
    FORM_OPEN: 'a form is already open; finish it or call cancel_task first',
    FILLING: 'a form is already open with values in it; finish it or call cancel_task first',
    CONFIRMING: 'a form is waiting for confirmation; finish it or call cancel_task first',
  },
  find_opportunity: {
    FORM_OPEN: 'a form is open; finish it or call cancel_task first',
    FILLING: 'a form is open; finish it or call cancel_task first',
    CONFIRMING: 'a form is open; finish it or call cancel_task first',
  },
};

export interface Transition {
  from: TaskState;
  to: TaskState;
  reason: string;
  ts: number;
}

export class TaskStateMachine {
  private current: TaskState = 'IDLE';
  readonly history: Transition[] = [];
  onChange?: (t: Transition) => void;

  get state(): TaskState {
    return this.current;
  }

  /** null if allowed, otherwise a clear error message the model can learn from. */
  check(tool: ToolName, kind?: TaskKind): string | null {
    if (!ALLOWED[tool].includes(this.current)) {
      const hint = HINTS[tool]?.[this.current];
      return `${tool} not allowed in ${this.current}${hint ? `; ${hint}` : ''}`;
    }
    const only = KIND_ONLY[tool];
    if (only && kind && !only.kinds.includes(kind)) return `${tool} not allowed for ${kind}; ${only.hint}`;
    return null;
  }

  to(next: TaskState, reason: string): void {
    if (next === this.current) return;
    const t: Transition = { from: this.current, to: next, reason, ts: Date.now() };
    this.current = next;
    this.history.push(t);
    this.onChange?.(t);
  }

  reset(reason = 'reset'): void {
    this.to('IDLE', reason);
  }
}
