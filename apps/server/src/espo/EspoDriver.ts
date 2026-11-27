import type { BrowserContext, Locator, Page } from 'playwright';
import { EspoApi, type ContactApiRecord, type OpportunityApiRecord } from './api.js';
import { highlight } from './highlight.js';
import { Screencast } from './screencast.js';
import {
  APP_SHELL,
  CONTACT_FORM,
  CONTACT_VIEW_RE,
  ERRORS,
  LIST_CREATE_BUTTON,
  LOGIN,
  MODAL,
  OPPORTUNITY_FORM,
  OPPORTUNITY_VIEW_RE,
  POINTABLE,
  RECORD_VIEW,
  ROUTES,
} from './selectors.js';

// ───────────────────────── Types ─────────────────────────

export type ContactFieldName =
  | 'salutation'
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phone'
  | 'title'
  | 'addressStreet'
  | 'addressCity'
  | 'addressState'
  | 'addressPostalCode'
  | 'addressCountry'
  | 'birthday'
  | 'description';

/** Fields typed straight into an input/textarea (no special widget). */
const TEXT_FIELDS = {
  firstName: CONTACT_FORM.firstName,
  lastName: CONTACT_FORM.lastName,
  email: CONTACT_FORM.email,
  phone: CONTACT_FORM.phone,
  addressStreet: CONTACT_FORM.addressStreet,
  addressCity: CONTACT_FORM.addressCity,
  addressState: CONTACT_FORM.addressState,
  addressPostalCode: CONTACT_FORM.addressPostalCode,
  addressCountry: CONTACT_FORM.addressCountry,
  description: CONTACT_FORM.description,
} as const;

export const CONTACT_FIELD_ORDER: ContactFieldName[] = [
  'salutation',
  'firstName',
  'lastName',
  'email',
  'phone',
  'title',
  'addressStreet',
  'addressCity',
  'addressState',
  'addressPostalCode',
  'addressCountry',
  'birthday',
  'description',
];
export type ContactFields = Partial<Record<ContactFieldName, string>>;

export interface FieldResult {
  field: ContactFieldName;
  expected: string;
  observed: string | null;
  ok: boolean;
  note?: string;
}

export interface FieldError {
  field: string | null;
  message: string;
}

export type ScreenView =
  | 'login'
  | 'list'
  | 'create'
  | 'record'
  | 'edit'
  | 'opportunity'
  | 'opportunity_edit'
  | 'not_found'
  | 'other';

export interface FormSnapshot {
  salutation: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  addressStreet: string;
  addressCity: string;
  addressState: string;
  addressPostalCode: string;
  addressCountry: string;
  /** As shown in the input, in the app's date format. */
  birthday: string;
  description: string;
  accounts: { id: string; name: string; title: string }[];
}

export interface OpportunitySnapshot {
  name: string;
  account: string;
  stage: string;
  stageOptions: string[];
}

export interface ScreenState {
  view: ScreenView;
  url: string;
  recordId?: string;
  fields?: FormSnapshot;
  opportunity?: OpportunitySnapshot;
  errors?: FieldError[];
}

export type SimpleResult = { ok: true } | { ok: false; error: string };
export type EditSaveResult = { ok: true } | { ok: false; errors: FieldError[] };

export interface OpportunityVerifyResult {
  match: boolean;
  id: string;
  url: string;
  uiStage: string | null;
  api: OpportunityApiRecord | null;
  mismatches: string[];
}

export type SetAccountResult =
  | { status: 'selected'; account: { id: string; name: string } }
  | { status: 'candidates'; query: string; candidates: string[] }
  | { status: 'not_found'; query: string }
  | { status: 'error'; message: string };

export type SaveResult = { ok: true; id: string; url: string } | { ok: false; errors: FieldError[] };

export interface RecordUi {
  name: string;
  email: string;
  phone: string;
  accounts: string;
}

export interface VerifyResult {
  match: boolean;
  id: string;
  url: string;
  ui: RecordUi | null;
  api: ContactApiRecord | null;
  mismatches: string[];
}

export interface DriverOptions {
  baseUrl: string;
  username?: string;
  password?: string;
  /** Highlight duration before clicks (buttons, menu items), ms. 0 disables highlighting. */
  highlightMs?: number;
  /** Shorter highlight before typing into a field, so filling several fields stays fast. */
  fieldHighlightMs?: number;
  /** Default timeout for waits, ms. */
  timeoutMs?: number;
}

// ───────────────────────── Helpers ─────────────────────────

const SALUTATIONS: Record<string, string> = {
  '': '',
  mr: 'Mr.',
  mister: 'Mr.',
  ms: 'Ms.',
  miss: 'Ms.',
  mrs: 'Mrs.',
  missus: 'Mrs.',
  dr: 'Dr.',
  doctor: 'Dr.',
};

export function normalizeSalutation(v: string): string | null {
  const key = v.trim().toLowerCase().replace(/\.$/, '');
  return key in SALUTATIONS ? SALUTATIONS[key]! : null;
}

const digits = (s: string) => s.replace(/\D/g, '');
const clean = (s: string | null | undefined) => (s ?? '').replace(/\u00a0/g, ' ').trim();
/** The record view shows "None" for empty values. */
const uiValue = (s: string | null | undefined) => (clean(s) === 'None' ? '' : clean(s));

function valuesMatch(field: ContactFieldName, expected: string, observed: string): boolean {
  if (field === 'email') return expected.trim().toLowerCase() === observed.trim().toLowerCase();
  if (field === 'phone') return digits(expected) === digits(observed) && digits(expected).length > 0;
  // Espo keeps line breaks in the street but may normalise \r\n.
  return expected.trim().replace(/\r\n/g, '\n') === observed.trim().replace(/\r\n/g, '\n');
}

/**
 * Dates: tools take ISO (YYYY-MM-DD); the input wants the app's format (e.g. MM/DD/YYYY).
 * Accepts ISO or an already-formatted date. Returns null if it can't parse.
 */
export function isoToDisplay(value: string, format: string): string | null {
  const v = value.trim();
  if (!v) return '';
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (!iso) return /^\d{1,2}[./-]\d{1,2}[./-]\d{4}$/.test(v) ? v : null;
  const [, y, m, d] = iso;
  const mm = m!.padStart(2, '0');
  const dd = d!.padStart(2, '0');
  return format.replace('YYYY', y!).replace('MM', mm).replace('DD', dd);
}

export function displayToIso(value: string, format: string): string | null {
  const v = value.trim();
  if (!v) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const order = format.match(/YYYY|MM|DD/g) ?? ['MM', 'DD', 'YYYY'];
  const parts = v.split(/[./-]/);
  if (parts.length !== 3) return null;
  const map: Record<string, string> = {};
  order.forEach((k, i) => (map[k] = parts[i] ?? ''));
  if (!map.YYYY || !map.MM || !map.DD) return null;
  return `${map.YYYY}-${map.MM.padStart(2, '0')}-${map.DD.padStart(2, '0')}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ───────────────────────── Driver ─────────────────────────

/**
 * Drives the EspoCRM web UI: create a contact, edit a saved contact, move an opportunity to another stage.
 * Rules:
 *  - Every action highlights its target first, then acts, then READS BACK what the screen shows.
 *  - Expected failures (validation errors, ambiguous account, ...) are returned as data, never thrown.
 *  - Only broken infrastructure (browser/page crashed) throws.
 */
export class EspoDriver {
  readonly page: Page;
  readonly api: EspoApi;
  readonly screencast: Screencast;
  private readonly opts: Required<DriverOptions>;
  /** The app's date format, read from the API at login. */
  dateFormat = 'MM/DD/YYYY';

  private constructor(
    readonly context: BrowserContext,
    page: Page,
    opts: DriverOptions,
  ) {
    this.page = page;
    this.opts = {
      username: 'admin',
      password: '1',
      highlightMs: 600,
      fieldHighlightMs: 300,
      timeoutMs: 10_000,
      ...opts,
      baseUrl: opts.baseUrl.replace(/\/+$/, ''),
    };
    this.api = new EspoApi(context, this.opts.baseUrl);
    this.screencast = new Screencast(page);
    page.setDefaultTimeout(this.opts.timeoutMs);
    // Native dialogs would block the page forever. Accept them; Espo doesn't use them in this flow.
    page.on('dialog', (d) => void d.accept().catch(() => {}));
  }

  /** Creates a driver on its own page inside the given (per-visitor) context. */
  static async create(context: BrowserContext, opts: DriverOptions): Promise<EspoDriver> {
    // tsx/esbuild (keepNames) wraps named inner functions in `__name(...)`, which doesn't exist inside the page
    // when Playwright serializes an evaluate() callback. Define a no-op so dev runs (tsx) behave like the build.
    // Passed as a string so the bundler can't rewrite it.
    await context.addInitScript('globalThis.__name = globalThis.__name || ((f) => f);');
    const page = await context.newPage();
    return new EspoDriver(context, page, opts);
  }

  private url(hash = ''): string {
    return `${this.opts.baseUrl}/${hash}`;
  }

  private async hl(target: Locator, kind: 'click' | 'field' = 'click'): Promise<void> {
    const ms =
      kind === 'field' ? Math.min(this.opts.fieldHighlightMs, this.opts.highlightMs) : this.opts.highlightMs;
    if (ms > 0) await highlight(target, ms);
  }

  private currentHash(): string {
    try {
      return new URL(this.page.url()).hash;
    } catch {
      return '';
    }
  }

  // ───────── Auth ─────────

  async login(): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.page.goto(this.url(), { waitUntil: 'domcontentloaded' });
      const form = this.page.locator(LOGIN.form);
      const shell = this.page.locator(APP_SHELL);
      await Promise.race([form.waitFor({ state: 'visible' }), shell.waitFor({ state: 'visible' })]);
      if (await form.isVisible()) {
        const user = this.page.locator(LOGIN.username);
        if ((await user.evaluate((el) => el.tagName)) === 'SELECT') {
          await user.selectOption(this.opts.username).catch(() => {});
        } else {
          await user.fill(this.opts.username);
        }
        const pass = this.page.locator(LOGIN.password);
        if ((await pass.getAttribute('type')) !== 'hidden') await pass.fill(this.opts.password);
        await this.page.locator(LOGIN.submit).click();
        await shell.waitFor({ state: 'visible' });
      }
      const authed = await this.api.isAuthenticated();
      if (authed) this.dateFormat = await this.api.getDateFormat().catch(() => this.dateFormat);
      return authed ? { ok: true } : { ok: false, error: 'Logged in UI but API returned 401' };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  private authCheckedAt = 0;

  /**
   * Detects a logged-out page or an expired API session and logs in again.
   * `quick`: skip the API probe if it passed in the last 15 s and no login form is showing (saves a round trip on
   * every tool call; an expired session still shows up as the login form or a failed action).
   */
  async ensureLoggedIn(
    opts: { quick?: boolean } = {},
  ): Promise<{ ok: boolean; reloggedIn: boolean; error?: string }> {
    const onLoginPage = await this.page
      .locator(LOGIN.form)
      .isVisible()
      .catch(() => false);
    const onBlank = this.page.url() === 'about:blank';
    if (!onLoginPage && !onBlank) {
      if (opts.quick && Date.now() - this.authCheckedAt < 15_000) return { ok: true, reloggedIn: false };
      if (await this.api.isAuthenticated()) {
        this.authCheckedAt = Date.now();
        return { ok: true, reloggedIn: false };
      }
    }
    const r = await this.login();
    if (r.ok) this.authCheckedAt = Date.now();
    return { ...r, reloggedIn: true };
  }

  /**
   * Goes to a route inside the app. Changing the hash in the already-loaded app is much faster than page.goto,
   * which reloads the whole single-page app (5+ s on the demo).
   */
  private async navigateHash(hash: string): Promise<void> {
    if (this.currentHash() === hash) return;
    const appLoaded =
      this.page.url().startsWith(this.opts.baseUrl) &&
      (await this.page
        .locator(APP_SHELL)
        .isVisible()
        .catch(() => false));
    if (appLoaded) {
      await this.page.evaluate((h) => {
        location.hash = h;
      }, hash);
      await this.page.waitForFunction((h) => location.hash === h, hash, { timeout: this.opts.timeoutMs });
    } else {
      await this.page.goto(this.url(hash));
    }
  }

  /** True while a saved record is in edit mode (inputs showing, Save visible). */
  private async inEditMode(): Promise<boolean> {
    return this.page
      .locator(RECORD_VIEW.saveButton)
      .first()
      .isVisible()
      .catch(() => false);
  }

  // ───────── Reading the screen ─────────

  async getScreenState(): Promise<ScreenState> {
    const url = this.page.url();
    const hash = this.currentHash();
    if (
      await this.page
        .locator(LOGIN.form)
        .isVisible()
        .catch(() => false)
    )
      return { view: 'login', url };
    if (
      await this.page
        .locator(RECORD_VIEW.notFound)
        .first()
        .isVisible()
        .catch(() => false)
    )
      return { view: 'not_found', url };
    const viewMatch = CONTACT_VIEW_RE.exec(hash);
    if (viewMatch) {
      if (await this.inEditMode()) {
        return {
          view: 'edit',
          url,
          recordId: viewMatch[1],
          fields: await this.readForm(),
          errors: await this.readErrors(),
        };
      }
      return { view: 'record', url, recordId: viewMatch[1] };
    }
    const oppMatch = OPPORTUNITY_VIEW_RE.exec(hash);
    if (oppMatch) {
      const editing = await this.inEditMode();
      return {
        view: editing ? 'opportunity_edit' : 'opportunity',
        url,
        recordId: oppMatch[1],
        ...(editing
          ? { opportunity: await this.readOpportunityForm(), errors: await this.readErrors() }
          : {}),
      };
    }
    if (/^#Contact\/create/.test(hash)) {
      return { view: 'create', url, fields: await this.readForm(), errors: await this.readErrors() };
    }
    if (/^#Contact\/?(\?.*)?$/.test(hash)) return { view: 'list', url };
    return { view: 'other', url };
  }

  async readForm(): Promise<FormSnapshot> {
    return this.page.evaluate((S) => {
      const q = <T extends Element>(sel: string) => document.querySelector<T>(sel);
      const val = (sel: string) => q<HTMLInputElement>(sel)?.value ?? '';
      const sal = q<HTMLSelectElement & { selectize?: { getValue(): string } }>(S.salutation);
      const accounts = [...document.querySelectorAll<HTMLElement>(S.accountsSelected)].map((item) => ({
        id: item.dataset.id ?? '',
        name: (item.querySelector(S.accountItemName)?.textContent ?? '').replace(/\u00a0/g, ' ').trim(),
        title: item.querySelector<HTMLInputElement>('input.role')?.value ?? '',
      }));
      return {
        salutation: sal?.selectize ? sal.selectize.getValue() : (sal?.value ?? ''),
        firstName: val(S.firstName),
        lastName: val(S.lastName),
        email: val(S.email),
        phone: val(S.phone),
        addressStreet: val(S.addressStreet),
        addressCity: val(S.addressCity),
        addressState: val(S.addressState),
        addressPostalCode: val(S.addressPostalCode),
        addressCountry: val(S.addressCountry),
        birthday: val(S.birthday),
        description: val(S.description),
        accounts,
      };
    }, CONTACT_FORM_PLAIN);
  }

  async readErrors(): Promise<FieldError[]> {
    return this.page.evaluate((E) => {
      const cells = [...document.querySelectorAll<HTMLElement>(E.errorCell)].map(
        (c) => c.dataset.name ?? null,
      );
      const msgs = [...document.querySelectorAll<HTMLElement>(E.popover)]
        .filter((p) => p.offsetParent !== null || getComputedStyle(p).display !== 'none')
        .map((p) => p.innerText.trim())
        .filter(Boolean);
      const n = Math.max(cells.length, msgs.length);
      const out: { field: string | null; message: string }[] = [];
      for (let i = 0; i < n; i++) out.push({ field: cells[i] ?? null, message: msgs[i] ?? 'Invalid value' });
      return out;
    }, ERRORS);
  }

  // ───────── Actions ─────────

  /** Goes to the Contacts list, highlights "Create Contact", clicks it, and waits for the form. */
  async openCreateContact(): Promise<{ ok: boolean; fieldsPresent: string[]; error?: string }> {
    const auth = await this.ensureLoggedIn();
    if (!auth.ok) return { ok: false, fieldsPresent: [], error: `Login failed: ${auth.error}` };
    try {
      if (!/^#Contact\/?$/.test(this.currentHash())) await this.navigateHash(ROUTES.contactList);
      const btn = this.page.locator(LIST_CREATE_BUTTON).first();
      if (
        await btn.waitFor({ state: 'visible', timeout: 5000 }).then(
          () => true,
          () => false,
        )
      ) {
        await this.hl(btn);
        await btn.click();
      } else {
        await this.navigateHash(ROUTES.contactCreate);
      }
      await this.page.locator(CONTACT_FORM.lastName).waitFor({ state: 'visible' });
      const present: string[] = [];
      for (const [name, sel] of Object.entries({
        salutation: CONTACT_FORM.salutation,
        firstName: CONTACT_FORM.firstName,
        lastName: CONTACT_FORM.lastName,
        email: CONTACT_FORM.email,
        phone: CONTACT_FORM.phone,
        account: CONTACT_FORM.accountsInput,
      })) {
        if ((await this.page.locator(sel).count()) > 0) present.push(name);
      }
      return { ok: true, fieldsPresent: present };
    } catch (e) {
      return { ok: false, fieldsPresent: [], error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Fills each given field, then reads it back from the DOM. */
  async setFields(fields: ContactFields): Promise<FieldResult[]> {
    const results: FieldResult[] = [];
    for (const field of CONTACT_FIELD_ORDER) {
      const value = fields[field];
      if (value === undefined) continue;
      results.push(await this.setOneField(field, value));
    }
    return results;
  }

  private async setOneField(field: ContactFieldName, value: string): Promise<FieldResult> {
    const fail = (note: string, observed: string | null = null): FieldResult => ({
      field,
      expected: value,
      observed,
      ok: false,
      note,
    });
    try {
      if (field === 'salutation') return await this.setSalutation(value);
      if (field === 'title') return await this.setTitle(value);
      if (field === 'birthday') return await this.setBirthday(value);

      const input = this.page.locator(TEXT_FIELDS[field]).first();
      if (!(await input.isVisible().catch(() => false)))
        return fail('Field not on screen. Is a contact form open?');
      await this.hl(input, 'field');
      await input.fill(value);
      // Espo reads some fields on 'change' (e.g. email). fill() only fires 'input'.
      await input.dispatchEvent('change');
      const observed = await input.inputValue();
      return { field, expected: value, observed, ok: valuesMatch(field, value, observed) };
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  }

  private async setSalutation(value: string): Promise<FieldResult> {
    const normalized = normalizeSalutation(value);
    if (normalized === null) {
      return {
        field: 'salutation',
        expected: value,
        observed: null,
        ok: false,
        note: 'Allowed: Mr., Ms., Mrs., Dr. (or empty)',
      };
    }
    const visible = this.page.locator(POINTABLE.salutation!).first();
    await this.hl(visible, 'field');
    const observed = await this.page.locator(CONTACT_FORM.salutation).evaluate((el, v) => {
      const s = el as HTMLSelectElement & { selectize?: { setValue(v: string): void; getValue(): string } };
      if (s.selectize) {
        s.selectize.setValue(v);
        return s.selectize.getValue();
      }
      s.value = v;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return s.value;
    }, normalized);
    return { field: 'salutation', expected: normalized, observed, ok: observed === normalized };
  }

  /** Birthday: given as YYYY-MM-DD, typed in the app's date format, read back and returned as YYYY-MM-DD. */
  private async setBirthday(value: string): Promise<FieldResult> {
    const shown = isoToDisplay(value, this.dateFormat);
    if (shown === null) {
      return {
        field: 'birthday',
        expected: value,
        observed: null,
        ok: false,
        note: 'Give the date as YYYY-MM-DD',
      };
    }
    const input = this.page.locator(CONTACT_FORM.birthday).first();
    if (!(await input.isVisible().catch(() => false))) {
      return { field: 'birthday', expected: value, observed: null, ok: false, note: 'Field not on screen' };
    }
    await this.hl(input, 'field');
    await input.fill(shown);
    await input.dispatchEvent('change');
    // Close the date picker so it doesn't cover the fields below.
    await input.press('Escape').catch(() => {});
    const observed = displayToIso(await input.inputValue(), this.dateFormat);
    const want = displayToIso(shown, this.dateFormat);
    return { field: 'birthday', expected: want ?? value, observed, ok: observed === want };
  }

  /** Title is the contact's role on an account, so an account must be picked first. */
  private async setTitle(value: string): Promise<FieldResult> {
    const items = this.page.locator(CONTACT_FORM.accountsSelected);
    if ((await items.count()) === 0) {
      return {
        field: 'title',
        expected: value,
        observed: null,
        ok: false,
        note: 'In EspoCRM the title belongs to an account. Pick an account first.',
      };
    }
    const id = await items.first().getAttribute('data-id');
    const input = this.page.locator(CONTACT_FORM.accountTitle(id ?? ''));
    await this.hl(input, 'field');
    await input.fill(value);
    await input.dispatchEvent('change');
    const observed = await input.inputValue();
    return { field: 'title', expected: value, observed, ok: observed.trim() === value.trim() };
  }

  /**
   * Types the account name, waits for the autocomplete, and picks the exact (case-insensitive) match.
   * If there's no exact match it returns the candidates instead of guessing.
   * Replaces any account already picked (a contact here has one account).
   */
  async setAccount(name: string): Promise<SetAccountResult> {
    const query = name.trim();
    if (!query) return { status: 'error', message: 'Empty account name' };
    try {
      const input = this.page.locator(CONTACT_FORM.accountsInput).first();
      if (!(await input.isVisible().catch(() => false))) {
        return { status: 'error', message: 'Accounts field not on screen. Is the create form open?' };
      }

      // Already picked? Nothing to do.
      const before = await this.readForm();
      const already = before.accounts.find((a) => a.name.toLowerCase() === query.toLowerCase());
      if (already && before.accounts.length === 1) {
        return { status: 'selected', account: { id: already.id, name: already.name } };
      }

      await this.hl(input, 'field');
      await input.click();
      await input.fill('');
      const responded = this.page
        .waitForResponse((r) => /\/api\/v1\/Account\?/.test(r.url()) && /[?&]q=/.test(r.url()), {
          timeout: 8000,
        })
        .catch(() => null);
      await input.pressSequentially(query, { delay: 35 });
      const response = await responded;
      // The autocomplete's own API response says how many matches there are, so there's no need to wait for a
      // dropdown that won't appear when there are none.
      const apiCount = response
        ? await response
            .json()
            .then((j: { list?: unknown[] }) => (Array.isArray(j.list) ? j.list.length : -1))
            .catch(() => -1)
        : -1;

      // Results render shortly after the response. No visible box means no matches.
      const items = this.page.locator(CONTACT_FORM.autocompleteItem);
      const appeared =
        apiCount === 0
          ? false
          : await items
              .first()
              .waitFor({ state: 'visible', timeout: 2000 })
              .then(
                () => true,
                () => false,
              );
      const candidates = appeared ? (await items.allInnerTexts()).map((t) => clean(t)).filter(Boolean) : [];

      if (candidates.length === 0) {
        await input.fill('');
        return { status: 'not_found', query };
      }
      const exact = candidates.find((c) => c.toLowerCase() === query.toLowerCase());
      if (!exact) {
        await input.fill('');
        await this.page.keyboard.press('Escape').catch(() => {});
        return { status: 'candidates', query, candidates };
      }

      // Remove previously picked accounts so the contact ends up with exactly the requested one.
      for (const old of before.accounts) {
        await this.page
          .locator(`${CONTACT_FORM.accountClear}[data-id="${old.id}"]`)
          .click()
          .catch(() => {});
      }

      const option = items.filter({ hasText: new RegExp(`^\\s*${escapeRe(exact)}\\s*$`, 'i') }).first();
      await this.hl(option);
      await option.click();

      const picked = this.page
        .locator(CONTACT_FORM.accountsSelected)
        .filter({ has: this.page.locator(CONTACT_FORM.accountItemName, { hasText: exact }) })
        .first();
      await picked.waitFor({ state: 'visible', timeout: 3000 });
      const id = (await picked.getAttribute('data-id')) ?? '';
      return { status: 'selected', account: { id, name: exact } };
    } catch (e) {
      return { status: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Clicks Save and waits for either the saved-record URL or a visible validation error. */
  async save(): Promise<SaveResult> {
    try {
      const btn = this.page.locator(CONTACT_FORM.saveButton).first();
      if (!(await btn.isVisible().catch(() => false))) {
        return { ok: false, errors: [{ field: null, message: 'Save button not on screen' }] };
      }
      await this.hl(btn);
      await btn.click();

      const saved = this.page
        .waitForFunction((re) => new RegExp(re).test(location.hash), CONTACT_VIEW_RE.source, {
          timeout: this.opts.timeoutMs,
        })
        .then(() => 'saved' as const);
      const invalid = this.page
        .locator(ERRORS.errorCell)
        .first()
        .waitFor({ state: 'visible', timeout: this.opts.timeoutMs })
        .then(() => 'invalid' as const);
      const outcome = await Promise.any([saved, invalid]).catch(() => 'timeout' as const);

      if (outcome === 'saved') {
        const id = CONTACT_VIEW_RE.exec(this.currentHash())?.[1] ?? '';
        return { ok: true, id, url: this.url(ROUTES.contactView(id)) };
      }
      if (outcome === 'invalid') {
        // Give the popover a moment to render its text.
        await this.page
          .locator(ERRORS.popover)
          .first()
          .waitFor({ state: 'visible', timeout: 1000 })
          .catch(() => {});
        return { ok: false, errors: await this.readErrors() };
      }
      const alert = await this.page
        .locator(ERRORS.dangerAlert)
        .first()
        .innerText({ timeout: 500 })
        .catch(() => '');
      return {
        ok: false,
        errors: [{ field: null, message: alert || 'Save did not finish within the time limit' }],
      };
    } catch (e) {
      return { ok: false, errors: [{ field: null, message: e instanceof Error ? e.message : String(e) }] };
    }
  }

  /**
   * Checks a saved contact twice: what the record view shows AND what the REST API returns.
   * If `expected` is given, the API values are also compared with it.
   */
  async verifyRecord(id: string, expected?: ContactFields & { account?: string }): Promise<VerifyResult> {
    const url = this.url(ROUTES.contactView(id));
    const mismatches: string[] = [];
    let ui: RecordUi | null = null;
    try {
      if (CONTACT_VIEW_RE.exec(this.currentHash())?.[1] !== id)
        await this.navigateHash(ROUTES.contactView(id));
      const nameCell = this.page.locator(RECORD_VIEW.fieldValue('name')).first();
      await nameCell.waitFor({ state: 'visible' });
      const read = async (f: string) =>
        uiValue(
          await this.page
            .locator(RECORD_VIEW.fieldValue(f))
            .first()
            .innerText()
            .catch(() => ''),
        );
      ui = {
        name: await read('name'),
        email: await read('emailAddress'),
        phone: await read('phoneNumber'),
        accounts: await read('accounts'),
      };
    } catch (e) {
      mismatches.push(`Could not read record view: ${e instanceof Error ? e.message : String(e)}`);
    }

    const apiRes = await this.api.getContact(id);
    const api = apiRes.ok ? apiRes.data : null;
    if (!apiRes.ok) mismatches.push(`API error ${apiRes.status}: ${apiRes.error}`);

    if (ui && api) {
      // UI vs API
      if (clean(api.name) !== ui.name && !ui.name.endsWith(clean(api.name))) {
        mismatches.push(`name: UI "${ui.name}" vs API "${api.name}"`);
      }
      if (clean(api.emailAddress).toLowerCase() !== ui.email.toLowerCase()) {
        mismatches.push(`email: UI "${ui.email}" vs API "${api.emailAddress ?? ''}"`);
      }
      if (digits(clean(api.phoneNumber)) !== digits(ui.phone)) {
        mismatches.push(`phone: UI "${ui.phone}" vs API "${api.phoneNumber ?? ''}"`);
      }
      for (const accName of Object.values(api.accountsNames)) {
        if (!ui.accounts.includes(accName)) mismatches.push(`account: "${accName}" in API but not on screen`);
      }
    }

    if (api && expected) {
      const cmp = (label: string, exp: string | undefined, got: string | null, field: ContactFieldName) => {
        if (exp === undefined) return;
        const want = field === 'salutation' ? (normalizeSalutation(exp) ?? exp) : exp;
        const ok = want === '' ? !clean(got) : valuesMatch(field, want, clean(got));
        if (!ok) mismatches.push(`${label}: expected "${want}", saved "${got ?? ''}"`);
      };
      cmp('salutation', expected.salutation, api.salutationName, 'salutation');
      cmp('firstName', expected.firstName, api.firstName, 'firstName');
      cmp('lastName', expected.lastName, api.lastName, 'lastName');
      cmp('email', expected.email, api.emailAddress, 'email');
      cmp('phone', expected.phone, api.phoneNumber, 'phone');
      cmp('title', expected.title, api.title, 'title');
      for (const f of [
        'addressStreet',
        'addressCity',
        'addressState',
        'addressPostalCode',
        'addressCountry',
        'description',
      ] as const) {
        cmp(f, expected[f], api[f], f);
      }
      if (expected.birthday !== undefined) {
        const want = displayToIso(expected.birthday, this.dateFormat) ?? expected.birthday;
        if ((want || null) !== (api.birthday || null))
          mismatches.push(`birthday: expected "${want}", saved "${api.birthday ?? ''}"`);
      }
      if (expected.account !== undefined) {
        const names = Object.values(api.accountsNames).map((n) => n.toLowerCase());
        if (!names.includes(expected.account.toLowerCase())) {
          mismatches.push(`account: expected "${expected.account}", saved "${names.join(', ') || 'none'}"`);
        }
      }
    }

    return { match: mismatches.length === 0 && !!ui && !!api, id, url, ui, api, mismatches };
  }

  /** Leaves the create form without saving. */
  async cancel(): Promise<{ ok: boolean; error?: string }> {
    try {
      const left = () =>
        this.page.waitForFunction(() => !/^#Contact\/create/.test(location.hash), undefined, {
          timeout: 5000,
        });
      const btn = this.page.locator(CONTACT_FORM.cancelButton).first();
      if (await btn.isVisible().catch(() => false)) {
        await this.hl(btn);
        await btn.click();
        // On the demo, Cancel navigates straight away. If a confirm modal ever shows instead, accept it.
        const confirm = this.page.locator(MODAL.confirmButton).first();
        const outcome = await Promise.race([
          left().then(() => 'left' as const),
          confirm.waitFor({ state: 'visible', timeout: 5000 }).then(() => 'modal' as const),
        ]);
        if (outcome === 'modal') await confirm.click();
      }
      await left();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // ───────── Saved records: edit mode ─────────

  /**
   * Opens a saved record and clicks Edit. Checks the record exists through the API first (the demo resets every
   * few hours, so old ids disappear).
   */
  async openRecordForEdit(entity: 'Contact' | 'Opportunity', id: string): Promise<SimpleResult> {
    const auth = await this.ensureLoggedIn();
    if (!auth.ok) return { ok: false, error: `Login failed: ${auth.error}` };
    const exists = entity === 'Contact' ? await this.api.getContact(id) : await this.api.getOpportunity(id);
    if (!exists.ok) {
      return {
        ok: false,
        error:
          exists.status === 404
            ? `That ${entity.toLowerCase()} no longer exists (the demo resets every few hours)`
            : exists.error,
      };
    }
    try {
      const route = entity === 'Contact' ? ROUTES.contactView(id) : ROUTES.opportunityView(id);
      await this.navigateHash(route);
      if (await this.inEditMode()) return { ok: true };
      const edit = this.page.locator(RECORD_VIEW.editButton).first();
      await edit.waitFor({ state: 'visible' });
      await this.hl(edit);
      await edit.click();
      await this.page.locator(RECORD_VIEW.saveButton).first().waitFor({ state: 'visible' });
      // Wait for the form itself to render.
      await this.page
        .locator(entity === 'Contact' ? CONTACT_FORM.lastName : OPPORTUNITY_FORM.stage)
        .first()
        .waitFor({ state: 'attached' });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Clicks Save in edit mode. Success = edit mode ends (inputs gone, Edit button back); failure = a validation error. */
  async saveEdit(): Promise<EditSaveResult> {
    try {
      const btn = this.page.locator(RECORD_VIEW.saveButton).first();
      if (!(await btn.isVisible().catch(() => false))) {
        return {
          ok: false,
          errors: [{ field: null, message: 'Save button not on screen (not in edit mode)' }],
        };
      }
      await this.hl(btn);
      await btn.click();
      const done = this.page
        .locator(RECORD_VIEW.editButton)
        .first()
        .waitFor({ state: 'visible', timeout: this.opts.timeoutMs })
        .then(() => 'saved' as const);
      const invalid = this.page
        .locator(ERRORS.errorCell)
        .first()
        .waitFor({ state: 'visible', timeout: this.opts.timeoutMs })
        .then(() => 'invalid' as const);
      const outcome = await Promise.any([done, invalid]).catch(() => 'timeout' as const);
      if (outcome === 'saved') return { ok: true };
      if (outcome === 'invalid') {
        await this.page
          .locator(ERRORS.popover)
          .first()
          .waitFor({ state: 'visible', timeout: 1000 })
          .catch(() => {});
        return { ok: false, errors: await this.readErrors() };
      }
      return { ok: false, errors: [{ field: null, message: 'Save did not finish within the time limit' }] };
    } catch (e) {
      return { ok: false, errors: [{ field: null, message: e instanceof Error ? e.message : String(e) }] };
    }
  }

  /** Leaves edit mode without saving. */
  async cancelEdit(): Promise<SimpleResult> {
    try {
      const btn = this.page.locator(RECORD_VIEW.cancelEditButton).first();
      if (await btn.isVisible().catch(() => false)) {
        await this.hl(btn);
        await btn.click();
        const confirm = this.page.locator(MODAL.confirmButton).first();
        if (await confirm.isVisible().catch(() => false)) await confirm.click();
      }
      await this.page.locator(RECORD_VIEW.editButton).first().waitFor({ state: 'visible', timeout: 5000 });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // ───────── Opportunities ─────────

  async readOpportunityForm(): Promise<OpportunitySnapshot> {
    return this.page.evaluate((O) => {
      const sel = document.querySelector<
        HTMLSelectElement & { selectize?: { getValue(): string; options: Record<string, { value: string }> } }
      >(O.stage);
      const stage = sel?.selectize ? sel.selectize.getValue() : (sel?.value ?? '');
      const stageOptions = sel?.selectize
        ? Object.keys(sel.selectize.options)
        : [...(sel?.options ?? [])].map((o) => o.value);
      const text = (s: string) => (document.querySelector<HTMLInputElement>(s)?.value ?? '').trim();
      return {
        name:
          text(O.name) ||
          (document.querySelector('.page-header .title, .header-title')?.textContent ?? '').trim(),
        account: text(O.accountName),
        stage,
        stageOptions: stageOptions.filter(Boolean),
      };
    }, OPPORTUNITY_FORM);
  }

  /** Sets the stage on an opportunity in edit mode. The value must be one of the dropdown's options. */
  async setStage(
    stage: string,
  ): Promise<{ ok: boolean; observed: string | null; options: string[]; note?: string }> {
    const form = await this.readOpportunityForm();
    const match = form.stageOptions.find((o) => o.toLowerCase() === stage.trim().toLowerCase());
    if (!match) {
      return {
        ok: false,
        observed: form.stage || null,
        options: form.stageOptions,
        note: `Not a stage: "${stage}"`,
      };
    }
    const visible = this.page.locator(OPPORTUNITY_FORM.stageVisible).first();
    await this.hl(visible, 'field');
    const observed = await this.page.locator(OPPORTUNITY_FORM.stage).evaluate((el, v) => {
      const s = el as HTMLSelectElement & { selectize?: { setValue(v: string): void; getValue(): string } };
      if (s.selectize) {
        s.selectize.setValue(v);
        return s.selectize.getValue();
      }
      s.value = v;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return s.value;
    }, match);
    return { ok: observed === match, observed, options: form.stageOptions };
  }

  /** Checks a saved opportunity's stage on the record view AND through the API. */
  async verifyOpportunity(id: string, expectedStage?: string): Promise<OpportunityVerifyResult> {
    const url = this.url(ROUTES.opportunityView(id));
    const mismatches: string[] = [];
    let uiStage: string | null = null;
    try {
      if (OPPORTUNITY_VIEW_RE.exec(this.currentHash())?.[1] !== id)
        await this.navigateHash(ROUTES.opportunityView(id));
      const cell = this.page.locator(RECORD_VIEW.fieldValue('stage')).first();
      await cell.waitFor({ state: 'visible' });
      uiStage = uiValue(await cell.innerText());
    } catch (e) {
      mismatches.push(`Could not read record view: ${e instanceof Error ? e.message : String(e)}`);
    }
    const r = await this.api.getOpportunity(id);
    const api = r.ok ? r.data : null;
    if (!r.ok) mismatches.push(`API error ${r.status}: ${r.error}`);
    if (api && uiStage !== null && api.stage !== uiStage)
      mismatches.push(`stage: UI "${uiStage}" vs API "${api.stage}"`);
    if (api && expectedStage && api.stage !== expectedStage) {
      mismatches.push(`stage: expected "${expectedStage}", saved "${api.stage}"`);
    }
    return { match: mismatches.length === 0 && !!api && uiStage !== null, id, url, uiStage, api, mismatches };
  }

  /** Highlights a control without acting on it (for "where would I click?"). */
  async pointTo(target: string, ms = 1500): Promise<{ ok: boolean; error?: string }> {
    const sel = POINTABLE[target];
    if (!sel)
      return { ok: false, error: `Unknown target "${target}". Known: ${Object.keys(POINTABLE).join(', ')}` };
    const loc = this.page.locator(sel).first();
    if (!(await loc.isVisible().catch(() => false)))
      return { ok: false, error: `"${target}" is not on screen` };
    const ok = await highlight(loc, ms);
    return ok ? { ok } : { ok, error: 'Could not draw highlight' };
  }

  async close(): Promise<void> {
    await this.screencast.stop();
    await this.page.close().catch(() => {});
  }
}

/** Selector strings passed into page.evaluate (functions can't be serialized). */
const CONTACT_FORM_PLAIN = {
  salutation: CONTACT_FORM.salutation,
  firstName: CONTACT_FORM.firstName,
  lastName: CONTACT_FORM.lastName,
  email: CONTACT_FORM.email,
  phone: CONTACT_FORM.phone,
  addressStreet: CONTACT_FORM.addressStreet,
  addressCity: CONTACT_FORM.addressCity,
  addressState: CONTACT_FORM.addressState,
  addressPostalCode: CONTACT_FORM.addressPostalCode,
  addressCountry: CONTACT_FORM.addressCountry,
  birthday: CONTACT_FORM.birthday,
  description: CONTACT_FORM.description,
  accountsSelected: CONTACT_FORM.accountsSelected,
  accountItemName: CONTACT_FORM.accountItemName,
};
