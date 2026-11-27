import type { ActionEntry, SavedRecord, TaskState } from '@cva/shared';
import type { OpportunityApiRecord } from '../espo/api.js';
import type {
  ContactFieldName,
  ContactFields,
  EspoDriver,
  FormSnapshot,
  OpportunitySnapshot,
} from '../espo/EspoDriver.js';
import { CONTACT_FIELD_ORDER, displayToIso, normalizeSalutation } from '../espo/EspoDriver.js';
import type { SessionLogger } from '../log/SessionLogger.js';
import { ActionLog } from './actionLog.js';
import { ALLOWED, TaskStateMachine, type TaskKind, type ToolName } from './stateMachine.js';

export type ToolArgs = Record<string, unknown>;
export type ToolResult = Record<string, unknown> & { ok: boolean; task_state: TaskState };

export const FIELD_LABEL: Record<ContactFieldName, string> = {
  salutation: 'Salutation',
  firstName: 'First Name',
  lastName: 'Last Name',
  email: 'Email',
  phone: 'Phone',
  title: 'Title',
  addressStreet: 'Street',
  addressCity: 'City',
  addressState: 'State',
  addressPostalCode: 'Postal Code',
  addressCountry: 'Country',
  birthday: 'Birthday',
  description: 'Description',
};

/** "maria@acme.com" → "m-a-r-i-a at a-c-m-e dot c-o-m", for reading emails aloud. */
export function spellEmail(email: string): string {
  const spell = (s: string) =>
    s
      .split('.')
      .map((p) => p.split('').join('-'))
      .join(' dot ');
  const [local = '', domain = ''] = email.split('@');
  return domain ? `${spell(local)} at ${spell(domain)}` : spell(local);
}

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  return typeof v === 'string' ? v : String(v);
}

const label = (k: string) => FIELD_LABEL[k as ContactFieldName] ?? (k === 'account' ? 'Account' : k);

/** Non-empty contact form values as plain strings (birthday as YYYY-MM-DD), for the model and the log. */
function formValues(form: FormSnapshot, dateFormat: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(form)) if (typeof v === 'string' && v) values[k] = v;
  if (values.birthday) values.birthday = displayToIso(values.birthday, dateFormat) ?? values.birthday;
  if (form.accounts.length) values.account = form.accounts.map((a) => a.name).join(', ');
  const title = form.accounts[0]?.title;
  if (title) values.title = title;
  return values;
}

function describeOpp(o: OpportunityApiRecord) {
  return {
    id: o.id,
    name: o.name,
    account: o.accountName ?? '',
    stage: o.stage,
    amount: o.amount !== null ? `${o.amount} ${o.amountCurrency ?? ''}`.trim() : '',
    close_date: o.closeDate ?? '',
  };
}

export interface RouterEvents {
  onAction?: (e: ActionEntry) => void;
  onState?: (state: TaskState) => void;
  onRecord?: (r: SavedRecord) => void;
  onActing?: (acting: boolean) => void;
}

interface Task {
  kind: TaskKind;
  /** The saved record being edited (edit_contact / move_opportunity). */
  id?: string;
  /** For opportunities: name and stage before the change, for the read-back. */
  name?: string;
  stageBefore?: string;
}

/**
 * Runs every tool call: checks the state gate, validates args, calls the driver, reads the screen back,
 * moves the state machine, and appends to the action log. Tools run one at a time and are never cancelled
 * half-way (an interruption stops the talking, not the acting).
 *
 * Three kinds of task share one state machine and the same safety steps
 * (open → change → read back → explicit yes → save → check the saved record):
 *   create_contact, edit_contact, move_opportunity.
 */
export class ToolRouter {
  readonly sm = new TaskStateMachine();
  readonly actions = new ActionLog();
  private queue: Promise<unknown> = Promise.resolve();
  private task: Task = { kind: 'create_contact' };
  /** What the user asked for, kept so a lost form (expired CRM session) can be rebuilt. */
  private intended: { fields: ContactFields; account?: string; stage?: string } = { fields: {} };
  private confirmed: FormSnapshot | null = null;
  private confirmedStage: string | null = null;
  private lastSaved: SavedRecord | null = null;
  /** Last contact saved or edited in this session: the default for "change the phone on it". */
  private lastContact: { id: string; name: string } | null = null;

  constructor(
    private readonly driver: EspoDriver,
    private readonly logger?: SessionLogger,
    private readonly events: RouterEvents = {},
  ) {
    this.sm.onChange = (t) => {
      this.logger?.log('state', t);
      this.events.onState?.(t.to);
    };
    this.actions.onAppend = (e) => this.events.onAction?.(e);
  }

  get state(): TaskState {
    return this.sm.state;
  }

  get kind(): TaskKind {
    return this.task.kind;
  }

  get savedRecord(): SavedRecord | null {
    return this.lastSaved;
  }

  /** Short context for re-priming a model after a reconnect. */
  contextSummary(): string {
    const parts = Object.entries(this.intended.fields)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${v}`);
    if (this.intended.account) parts.push(`account=${this.intended.account}`);
    if (this.intended.stage) parts.push(`stage=${this.intended.stage}`);
    return (
      `Task: ${this.task.kind}${this.task.name ? ` (${this.task.name})` : ''}, state ${this.sm.state}. ` +
      (parts.length ? `Values so far: ${parts.join(', ')}. ` : '') +
      (this.lastSaved ? `Last saved: ${this.lastSaved.name} (${this.lastSaved.id}). ` : '') +
      `Recent actions: ${
        this.actions
          .forModel(5)
          .map((a) => a.what)
          .join(' | ') || 'none'
      }.`
    );
  }

  /** Clears the task (Reset button). Leaves any open form without saving. */
  async reset(): Promise<void> {
    await this.serial(async () => {
      await this.leaveForm();
      this.newTask({ kind: 'create_contact' });
      this.lastSaved = null;
      this.lastContact = null;
      this.actions.clear();
      this.sm.reset('user reset');
    });
  }

  run(name: string, args: ToolArgs = {}): Promise<ToolResult> {
    return this.serial(() => this.runNow(name, args));
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  private newTask(t: Task): void {
    this.task = t;
    this.intended = { fields: {} };
    this.confirmed = null;
    this.confirmedStage = null;
  }

  private async leaveForm(): Promise<void> {
    const v = (await this.driver.getScreenState()).view;
    if (v === 'create') await this.driver.cancel();
    if (v === 'edit' || v === 'opportunity_edit') await this.driver.cancelEdit();
  }

  private async runNow(name: string, args: ToolArgs): Promise<ToolResult> {
    const t0 = Date.now();
    this.logger?.log('tool_call', { name, args, state: this.sm.state, kind: this.task.kind });

    let result: ToolResult;
    let summary: string;
    let observed: Record<string, unknown> | undefined;

    if (!(name in ALLOWED)) {
      result = this.out(false, { error: `Unknown tool ${name}` });
      summary = `Tried unknown tool ${name}`;
    } else {
      const gate = this.sm.check(name as ToolName, this.task.kind);
      if (gate) {
        result = this.out(false, { error: gate });
        summary = `Refused ${name}: ${gate}`;
      } else {
        this.events.onActing?.(true);
        try {
          ({ result, summary, observed } = await this.exec(name as ToolName, args));
        } catch (e) {
          // Only broken infrastructure gets here (the driver returns expected failures as data).
          const msg = e instanceof Error ? e.message : String(e);
          result = this.out(false, {
            error: 'crm_unavailable',
            detail: msg.slice(0, 200),
            say: 'The CRM is not responding right now. Tell the user and suggest trying again in a moment.',
          });
          summary = `${name} failed: the CRM did not respond`;
        } finally {
          this.events.onActing?.(false);
        }
      }
    }

    const durationMs = Date.now() - t0;
    this.actions.append({ tool: name, args, ok: result.ok, summary, observed, durationMs });
    this.logger?.log('tool_result', { name, result }, durationMs);
    return result;
  }

  private out(ok: boolean, data: Record<string, unknown> = {}): ToolResult {
    return { ok, ...data, task_state: this.sm.state };
  }

  // ───────── session-expiry recovery ─────────

  /**
   * Makes sure the CRM session is alive. If it expired while a form was open, logs in again, reopens the form and
   * re-enters what the user asked for. Returns a note for the model when it had to recover.
   */
  private async ensureSession(): Promise<string | null> {
    const auth = await this.driver.ensureLoggedIn({ quick: true });
    if (!auth.ok) throw new Error(`CRM login failed: ${auth.error ?? 'unknown'}`);
    if (!auth.reloggedIn) return null;
    const formStates: TaskState[] = ['FORM_OPEN', 'FILLING', 'CONFIRMING'];
    if (!formStates.includes(this.sm.state)) return 'The CRM session had expired; I logged in again.';

    const { kind, id } = this.task;
    const open =
      kind === 'create_contact'
        ? await this.driver.openCreateContact()
        : await this.driver.openRecordForEdit(kind === 'edit_contact' ? 'Contact' : 'Opportunity', id ?? '');
    if (!open.ok) throw new Error(`Could not reopen the form: ${'error' in open ? open.error : ''}`);
    const { fields, account, stage } = this.intended;
    if (kind === 'move_opportunity') {
      if (stage) await this.driver.setStage(stage);
    } else {
      if (account) await this.driver.setAccount(account);
      if (Object.keys(fields).length) await this.driver.setFields(fields);
    }
    this.confirmed = null;
    this.confirmedStage = null;
    const changed = Object.keys(fields).length || account || stage;
    this.sm.to(changed ? 'FILLING' : 'FORM_OPEN', 'recovered after CRM session expired');
    return 'The CRM session had expired. I logged in again, reopened the form and re-entered the values. Check them with read_form and confirm again before saving.';
  }

  // ───────── the tools ─────────

  private async exec(
    name: ToolName,
    args: ToolArgs,
  ): Promise<{ result: ToolResult; summary: string; observed?: Record<string, unknown> }> {
    const d = this.driver;
    const recovered = name === 'get_action_log' ? null : await this.ensureSession();
    const withRecovery = (r: ToolResult) => (recovered ? { ...r, recovered } : r);
    const df = d.dateFormat;

    switch (name) {
      case 'get_screen_state':
      case 'read_form': {
        const s = await d.getScreenState();
        const screen: Record<string, unknown> = { view: s.view };
        if (s.fields) screen.form = formValues(s.fields, df);
        if (s.opportunity)
          screen.opportunity = {
            name: s.opportunity.name,
            account: s.opportunity.account,
            stage: s.opportunity.stage,
          };
        return {
          result: withRecovery(this.out(true, { task: this.task.kind, screen, errors: s.errors ?? [] })),
          summary: name === 'read_form' ? 'Read the form' : `Looked at the screen (${s.view} view)`,
        };
      }

      // ── create a contact ──
      case 'open_create_contact': {
        this.newTask({ kind: 'create_contact' });
        this.sm.to('GATHERING', 'user wants a contact');
        const r = await d.openCreateContact();
        if (!r.ok) {
          this.sm.to('IDLE', 'could not open form');
          return {
            result: this.out(false, { error: r.error ?? 'Could not open the form' }),
            summary: `Could not open the Create Contact form: ${r.error}`,
          };
        }
        this.sm.to('FORM_OPEN', 'form open');
        return {
          result: withRecovery(this.out(true, { fields_on_form: r.fieldsPresent })),
          summary: 'Opened the Contacts list and clicked Create Contact; the empty form is showing',
        };
      }

      // ── edit a saved contact ──
      case 'open_contact_for_edit': {
        let id = str(args.id)?.trim();
        const query = str(args.name)?.trim();
        let name = '';
        if (!id && query) {
          const found = await d.api.searchContacts(query);
          if (!found.ok)
            return {
              result: this.out(false, { error: found.error }),
              summary: `Contact search failed: ${found.error}`,
            };
          if (found.data.length === 0) {
            return {
              result: this.out(false, {
                status: 'not_found',
                say: `No contact matching "${query}". It may have been removed by the demo reset.`,
              }),
              summary: `Searched contacts for "${query}": no match`,
            };
          }
          if (found.data.length > 1) {
            const candidates = found.data.map((c) => ({
              id: c.id,
              name: c.name,
              account: c.accountName ?? '',
              email: c.emailAddress ?? '',
            }));
            return {
              result: this.out(false, {
                status: 'candidates',
                candidates,
                say: 'Several contacts match. Ask which one (use the account or email to tell them apart), then call again with its id.',
              }),
              summary: `Searched contacts for "${query}": ${found.data.length} matches; picked none`,
            };
          }
          id = found.data[0]!.id;
          name = found.data[0]!.name;
        }
        if (!id && this.lastContact) ({ id, name } = this.lastContact);
        if (!id) {
          return {
            result: this.out(false, {
              error: 'Which contact? Pass a name (or id). No contact was saved in this session yet.',
            }),
            summary: 'Could not open a contact for editing: none given',
          };
        }
        this.newTask({ kind: 'edit_contact', id });
        this.sm.to('GATHERING', 'user wants to edit a contact');
        const r = await d.openRecordForEdit('Contact', id);
        if (!r.ok) {
          this.sm.to('IDLE', 'could not open record');
          return {
            result: this.out(false, { error: r.error }),
            summary: `Could not open the contact for editing: ${r.error}`,
          };
        }
        const form = await d.readForm();
        name = name || [form.firstName, form.lastName].filter(Boolean).join(' ');
        this.task.name = name;
        this.sm.to('FORM_OPEN', 'edit mode');
        return {
          result: withRecovery(this.out(true, { editing: name, id, current_values: formValues(form, df) })),
          summary: `Opened the saved contact "${name}" and clicked Edit`,
          observed: formValues(form, df),
        };
      }

      case 'set_fields': {
        const fields: ContactFields = {};
        for (const f of CONTACT_FIELD_ORDER) {
          const v = str(args[f]);
          if (v !== undefined) fields[f] = v.trim();
        }
        if (!Object.keys(fields).length) {
          return {
            result: this.out(false, { error: 'No fields given' }),
            summary: 'set_fields called with no fields',
          };
        }
        if (fields.salutation !== undefined && normalizeSalutation(fields.salutation) === null) {
          return {
            result: this.out(false, { error: 'salutation must be one of Mr., Ms., Mrs., Dr.' }),
            summary: `Rejected salutation "${fields.salutation}"`,
          };
        }
        const wasConfirming = this.sm.state === 'CONFIRMING';
        const results = await d.setFields(fields);
        for (const r of results) if (r.ok) this.intended.fields[r.field] = r.expected;
        this.confirmed = null;
        this.sm.to('FILLING', wasConfirming ? 'correction after read-back' : 'fields set');
        const allOk = results.every((r) => r.ok);
        const observed = Object.fromEntries(results.map((r) => [r.field, r.observed]));
        const summary = results
          .map((r) =>
            r.ok
              ? `Set ${FIELD_LABEL[r.field]} to "${r.observed}"`
              : `Could not set ${FIELD_LABEL[r.field]} to "${r.expected}"${r.note ? ` (${r.note})` : ''}${r.observed !== null ? `; screen shows "${r.observed}"` : ''}`,
          )
          .join('; ');
        return {
          result: withRecovery(
            this.out(allOk, {
              fields: results.map((r) => ({
                field: r.field,
                screen_shows: r.observed,
                ok: r.ok,
                note: r.note,
              })),
              ...(wasConfirming
                ? {
                    note: 'Values changed after the read-back: call request_confirmation again before saving.',
                  }
                : {}),
            }),
          ),
          summary,
          observed,
        };
      }

      case 'set_account': {
        const query = str(args.name)?.trim() ?? '';
        if (!query)
          return {
            result: this.out(false, { error: 'name is required' }),
            summary: 'set_account with no name',
          };
        const wasConfirming = this.sm.state === 'CONFIRMING';
        const r = await d.setAccount(query);
        if (r.status === 'selected') {
          this.intended.account = r.account.name;
          this.confirmed = null;
          this.sm.to('FILLING', wasConfirming ? 'correction after read-back' : 'account set');
          return {
            result: withRecovery(
              this.out(true, {
                status: 'selected',
                account: r.account.name,
                ...(wasConfirming
                  ? { note: 'Changed after the read-back: call request_confirmation again.' }
                  : {}),
              }),
            ),
            summary: `Linked the account "${r.account.name}"`,
            observed: { account: r.account.name },
          };
        }
        if (this.sm.state === 'FORM_OPEN') this.sm.to('FILLING', 'account lookup');
        if (r.status === 'candidates') {
          return {
            result: withRecovery(
              this.out(false, {
                status: 'candidates',
                candidates: r.candidates,
                say: 'Ask the user which one they mean.',
              }),
            ),
            summary: `Searched accounts for "${query}": ${r.candidates.length} possible matches (${r.candidates.join(', ')}); picked none`,
          };
        }
        if (r.status === 'not_found') {
          return {
            result: withRecovery(
              this.out(false, { status: 'not_found', say: 'No account with that name exists in the CRM.' }),
            ),
            summary: `Searched accounts for "${query}": no match`,
          };
        }
        return {
          result: this.out(false, { status: 'error', error: r.message }),
          summary: `Account lookup failed: ${r.message}`,
        };
      }

      // ── move an opportunity ──
      case 'find_opportunity': {
        const query = str(args.query)?.trim() ?? '';
        if (!query)
          return {
            result: this.out(false, { error: 'query is required' }),
            summary: 'find_opportunity with no query',
          };
        const r = await d.api.searchOpportunities(query);
        if (!r.ok)
          return {
            result: this.out(false, { error: r.error }),
            summary: `Opportunity search failed: ${r.error}`,
          };
        const matches = r.data.map(describeOpp);
        const say =
          matches.length === 0
            ? 'No opportunity matches. Ask for another name or the account.'
            : matches.length === 1
              ? 'One match: call open_opportunity with its id.'
              : 'Several match. Read the options (name, account, amount, stage) and ask which one. Never pick for the user.';
        return {
          result: this.out(matches.length > 0, { matches, say }),
          summary: `Searched opportunities for "${query}": ${matches.length} match${matches.length === 1 ? '' : 'es'}${matches.length ? ` (${matches.map((m) => `${m.name}${m.amount ? `, ${m.amount}` : ''}`).join('; ')})` : ''}`,
        };
      }

      case 'open_opportunity': {
        const id = str(args.id)?.trim();
        if (!id)
          return {
            result: this.out(false, { error: 'id is required (from find_opportunity)' }),
            summary: 'open_opportunity with no id',
          };
        this.newTask({ kind: 'move_opportunity', id });
        this.sm.to('GATHERING', 'user wants to move an opportunity');
        const r = await d.openRecordForEdit('Opportunity', id);
        if (!r.ok) {
          this.sm.to('IDLE', 'could not open record');
          return {
            result: this.out(false, { error: r.error }),
            summary: `Could not open the opportunity: ${r.error}`,
          };
        }
        const api = await d.api.getOpportunity(id);
        const form = await d.readOpportunityForm();
        const name = (api.ok && api.data.name) || form.name;
        this.task.name = name;
        this.task.stageBefore = form.stage;
        this.sm.to('FORM_OPEN', 'edit mode');
        return {
          result: withRecovery(
            this.out(true, {
              opportunity: name,
              account: (api.ok && api.data.accountName) || form.account,
              current_stage: form.stage,
              stages: form.stageOptions,
            }),
          ),
          summary: `Opened the opportunity "${name}" and clicked Edit (stage now "${form.stage}")`,
          observed: { stage: form.stage },
        };
      }

      case 'set_stage': {
        const stage = str(args.stage)?.trim() ?? '';
        const wasConfirming = this.sm.state === 'CONFIRMING';
        const r = await d.setStage(stage);
        if (!r.ok) {
          return {
            result: this.out(false, { error: r.note ?? 'Could not set the stage', stages: r.options }),
            summary: `Could not set the stage to "${stage}"${r.note ? ` (${r.note})` : ''}`,
          };
        }
        this.intended.stage = r.observed ?? stage;
        this.confirmedStage = null;
        this.sm.to('FILLING', wasConfirming ? 'correction after read-back' : 'stage set');
        return {
          result: withRecovery(
            this.out(true, {
              stage: r.observed,
              ...(wasConfirming
                ? { note: 'Changed after the read-back: call request_confirmation again.' }
                : {}),
            }),
          ),
          summary: `Set Stage from "${this.task.stageBefore}" to "${r.observed}"`,
          observed: { stage: r.observed },
        };
      }

      // ── shared: read back, save, check ──
      case 'request_confirmation': {
        const s = await d.getScreenState();
        if (this.task.kind === 'move_opportunity') {
          if (s.view !== 'opportunity_edit' || !s.opportunity) {
            return {
              result: this.out(false, { error: `The opportunity form is not on screen (view: ${s.view})` }),
              summary: 'Could not confirm: form not on screen',
            };
          }
          this.confirmedStage = s.opportunity.stage;
          this.sm.to('CONFIRMING', 'read-back');
          const values = {
            opportunity: this.task.name ?? s.opportunity.name,
            stage_before: this.task.stageBefore ?? '',
            stage_after: s.opportunity.stage,
          };
          return {
            result: this.out(true, {
              values,
              say: 'Read this change back and ask the user to confirm before saving.',
            }),
            summary: `Read the change back for confirmation: "${values.opportunity}" from "${values.stage_before}" to "${values.stage_after}"`,
            observed: values,
          };
        }
        const want = this.task.kind === 'create_contact' ? 'create' : 'edit';
        if (s.view !== want || !s.fields) {
          return {
            result: this.out(false, { error: `The form is not on screen (view: ${s.view})` }),
            summary: 'Could not confirm: form not on screen',
          };
        }
        const form = s.fields;
        if (!form.lastName.trim()) {
          return {
            result: this.out(false, {
              error: 'Last name is required before confirming. Ask the user for it.',
            }),
            summary: 'Could not ask for confirmation: last name is empty',
          };
        }
        this.confirmed = form;
        this.sm.to('CONFIRMING', 'read-back');
        const values = formValues(form, df);
        const changed =
          this.task.kind === 'edit_contact'
            ? Object.fromEntries(Object.keys(this.intended.fields).map((k) => [k, values[k] ?? '']))
            : undefined;
        return {
          result: this.out(true, {
            values,
            ...(changed ? { changed } : {}),
            ...(form.email ? { email_spelled: spellEmail(form.email) } : {}),
            say:
              this.task.kind === 'edit_contact'
                ? 'Read back what changed and ask the user to confirm before saving.'
                : 'Read these values back and ask the user to confirm before saving.',
          }),
          summary: `Read the ${changed ? 'changes' : 'values'} back for confirmation: ${Object.entries(
            changed ?? values,
          )
            .map(([k, v]) => `${label(k)} "${v}"`)
            .join(', ')}`,
          observed: values,
        };
      }

      case 'save_record': {
        if (args.user_confirmed !== true) {
          return {
            result: this.out(false, {
              error: 'save_record needs user_confirmed: true. Ask the user to confirm first.',
            }),
            summary: 'Refused to save: the user had not confirmed',
          };
        }
        // The form must still show exactly what the user confirmed.
        if (this.task.kind === 'move_opportunity') {
          const now = (await d.readOpportunityForm()).stage;
          if (this.confirmedStage !== null && now !== this.confirmedStage) {
            this.sm.to('FILLING', 'form changed since read-back');
            return {
              result: this.out(false, {
                error: 'The stage changed since the read-back. Call request_confirmation again.',
              }),
              summary: 'Did not save: the stage changed after the read-back',
            };
          }
        } else {
          const now = await d.readForm();
          if (this.confirmed && JSON.stringify(now) !== JSON.stringify(this.confirmed)) {
            this.sm.to('FILLING', 'form changed since read-back');
            return {
              result: this.out(false, {
                error: 'The form changed since the read-back. Call request_confirmation again.',
              }),
              summary: 'Did not save: the form changed after the read-back',
            };
          }
        }
        this.sm.to('SAVING', 'user confirmed');
        const failed = (errors: { field: string | null; message: string }[]) => {
          this.sm.to('FILLING', 'validation error');
          const msgs = errors.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message));
          return {
            result: this.out(false, {
              errors,
              say: 'Nothing was saved. Explain the error and ask for a fix.',
            }),
            summary: `Clicked Save but the CRM showed an error, so nothing was saved: ${msgs.join('; ')}`,
          };
        };
        if (this.task.kind === 'create_contact') {
          const r = await d.save();
          if (!r.ok) return failed(r.errors);
          this.lastSaved = { id: r.id, name: '', url: r.url };
          this.task.id = r.id;
          this.sm.to('VERIFYING', 'saved');
          return {
            result: this.out(true, {
              id: r.id,
              say: 'Saved. Now call verify_record before telling the user.',
            }),
            summary: `Clicked Save; the CRM opened the new record ${r.id}`,
          };
        }
        const r = await d.saveEdit();
        if (!r.ok) return failed(r.errors);
        this.sm.to('VERIFYING', 'saved');
        return {
          result: this.out(true, {
            id: this.task.id,
            say: 'Saved. Now call verify_record before telling the user.',
          }),
          summary: `Clicked Save on "${this.task.name}"; the CRM left edit mode`,
        };
      }

      case 'verify_record': {
        const id = str(args.id) || this.task.id || this.lastSaved?.id;
        if (!id)
          return {
            result: this.out(false, { error: 'No saved record to verify' }),
            summary: 'Nothing to verify',
          };

        if (this.task.kind === 'move_opportunity') {
          const v = await d.verifyOpportunity(id, this.confirmedStage ?? undefined);
          if (v.match && v.api) {
            const record: SavedRecord = { id, name: v.api.name, url: v.url };
            this.lastSaved = record;
            this.sm.to('DONE', 'verified');
            this.events.onRecord?.(record);
            return {
              result: this.out(true, {
                verified: true,
                stored: { name: v.api.name, stage: v.api.stage, probability: v.api.probability },
                record_url: v.url,
              }),
              summary: `Checked the opportunity on screen and through the CRM API: "${v.api.name}" is now in stage "${v.api.stage}" (probability ${v.api.probability}%)`,
              observed: { stage: v.api.stage },
            };
          }
          return {
            result: this.out(false, {
              verified: false,
              mismatches: v.mismatches,
              say: 'The change was saved but does not match what was confirmed. Tell the user exactly what differs.',
            }),
            summary: `Checked the opportunity ${id}: it does not match (${v.mismatches.join('; ')})`,
          };
        }

        const c = this.confirmed;
        const expected = c
          ? {
              salutation: c.salutation,
              firstName: c.firstName,
              lastName: c.lastName,
              email: c.email,
              phone: c.phone,
              addressStreet: c.addressStreet,
              addressCity: c.addressCity,
              addressState: c.addressState,
              addressPostalCode: c.addressPostalCode,
              addressCountry: c.addressCountry,
              birthday: c.birthday,
              description: c.description,
              ...(c.accounts[0] ? { account: c.accounts[0].name, title: c.accounts[0].title } : {}),
            }
          : undefined;
        const v = await d.verifyRecord(id, expected);
        const storedName = v.api?.name ?? v.ui?.name ?? '';
        if (v.match) {
          const record: SavedRecord = { id, name: storedName, url: v.url };
          this.lastSaved = record;
          this.lastContact = { id, name: storedName };
          this.sm.to('DONE', 'verified');
          this.events.onRecord?.(record);
          const a = v.api!;
          const stored: Record<string, string> = {
            name: storedName,
            email: a.emailAddress ?? '',
            phone: a.phoneNumber ?? '',
            account: Object.values(a.accountsNames).join(', '),
          };
          const address = [
            a.addressStreet,
            a.addressCity,
            a.addressState,
            a.addressPostalCode,
            a.addressCountry,
          ]
            .filter(Boolean)
            .join(', ');
          if (address) stored.address = address;
          if (a.birthday) stored.birthday = a.birthday;
          if (a.description) stored.description = a.description;
          return {
            result: this.out(true, { verified: true, stored, record_url: v.url }),
            summary: `Checked the ${this.task.kind === 'edit_contact' ? 'updated' : 'saved'} record on screen and through the CRM API: "${storedName}" is stored correctly`,
            observed: { id, name: storedName },
          };
        }
        return {
          result: this.out(false, {
            verified: false,
            mismatches: v.mismatches,
            say: 'The record was saved but does not match what was confirmed. Tell the user exactly what differs.',
          }),
          summary: `Checked the saved record ${id}: it does not match (${v.mismatches.join('; ')})`,
        };
      }

      case 'cancel_task': {
        const s = await d.getScreenState();
        const onForm = ['create', 'edit', 'opportunity_edit'].includes(s.view);
        if (onForm) {
          const r = s.view === 'create' ? await d.cancel() : await d.cancelEdit();
          if (!r.ok)
            return {
              result: this.out(false, { error: r.error }),
              summary: `Tried to cancel but: ${r.error}`,
            };
        }
        const what =
          this.task.kind === 'create_contact' ? 'nothing was saved' : 'the saved record was not changed';
        this.newTask({ kind: 'create_contact' });
        this.sm.to('IDLE', 'cancelled');
        return {
          result: this.out(true, { saved: false, say: `Cancelled; ${what}.` }),
          summary: onForm ? `Clicked Cancel and closed the form; ${what}` : `Cancelled the task; ${what}`,
        };
      }

      case 'get_action_log': {
        const n = Math.min(Math.max(Number(args.last) || 20, 1), 50);
        return {
          result: this.out(true, { actions: this.actions.forModel(n) }),
          summary: 'Looked up the action log',
        };
      }

      case 'point_to': {
        const target = str(args.target) ?? '';
        const r = await d.pointTo(target);
        return {
          result: withRecovery(this.out(r.ok, r.ok ? { highlighted: target } : { error: r.error })),
          summary: r.ok
            ? `Highlighted ${target} without clicking it`
            : `Could not point to ${target}: ${r.error}`,
        };
      }
    }
  }
}

export type { OpportunitySnapshot };
