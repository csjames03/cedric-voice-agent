/**
 * Phase 2 plumbing checks: the ToolRouter, state machine, action log and logger, driven by scripted tool calls
 * (no model). These prove the SAFETY NETS work regardless of what a model does. Model behaviour (does it ask
 * "first or last?", does it decline out-of-scope requests) is checked with the real model in the text harness.
 *
 *   pnpm p2                                    # against the live demo
 *   ESPO_URL=http://localhost:8099 pnpm p2     # against the offline mock (pnpm mock)
 */
import { readFileSync } from 'node:fs';
import type { Content, FunctionCall } from '@google/genai';
import { config } from '../src/config.js';
import { EspoDriver } from '../src/espo/EspoDriver.js';
import { launchBrowser, newVisitorContext } from '../src/espo/launch.js';
import { ToolRouter } from '../src/agent/tools.js';
import { TextAgent, type ChatModel, type ModelStep } from '../src/agent/TextAgent.js';
import { SessionLogger } from '../src/log/SessionLogger.js';

type Check = { name: string; run: (r: ToolRouter, d: EspoDriver) => Promise<string | true> };
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const expect = (cond: boolean, msg: string) => (cond ? true : msg);

const checks: Check[] = [
  {
    name: 'Happy path ends in DONE with a verified record',
    async run(r) {
      const last = `Santos P2 ${stamp()}`;
      await r.run('open_create_contact');
      const f = await r.run('set_fields', { firstName: 'Maria', lastName: last, email: 'maria@acme.com' });
      if (!f.ok) return `set_fields: ${JSON.stringify(f)}`;
      const c = await r.run('request_confirmation');
      if (c.email_spelled !== 'm-a-r-i-a at a-c-m-e dot c-o-m') return `email_spelled: ${c.email_spelled}`;
      const s = await r.run('save_record', { user_confirmed: true });
      if (!s.ok) return `save: ${JSON.stringify(s)}`;
      const v = await r.run('verify_record');
      return expect(
        v.ok && r.state === 'DONE' && !!r.savedRecord?.id,
        `verify: ${JSON.stringify(v)} state=${r.state}`,
      );
    },
  },
  {
    name: 'Gate: save_record is refused outside CONFIRMING (and says what to do)',
    async run(r) {
      await r.run('open_create_contact');
      await r.run('set_fields', { lastName: `Gate ${stamp()}` });
      const s = await r.run('save_record', { user_confirmed: true });
      await r.run('cancel_task');
      return expect(
        !s.ok && /not allowed in FILLING; call request_confirmation/.test(String(s.error)),
        JSON.stringify(s),
      );
    },
  },
  {
    name: 'Gate: save_record needs user_confirmed: true',
    async run(r) {
      await r.run('open_create_contact');
      await r.run('set_fields', { lastName: `Unconfirmed ${stamp()}` });
      await r.run('request_confirmation');
      const s = await r.run('save_record', { user_confirmed: false });
      await r.run('cancel_task');
      return expect(!s.ok, JSON.stringify(s));
    },
  },
  {
    name: 'Correction after read-back: only firstName changes, re-confirm required, saved correctly',
    async run(r) {
      const last = `Corr ${stamp()}`;
      await r.run('open_create_contact');
      await r.run('set_fields', { firstName: 'Maria', lastName: last, email: 'maria@acme.com' });
      await r.run('request_confirmation');
      const fix = await r.run('set_fields', { firstName: 'Marie' });
      if (r.state !== 'FILLING') return `after correction state=${r.state}`;
      const early = await r.run('save_record', { user_confirmed: true });
      if (early.ok) return 'saved without re-confirmation';
      const c = await r.run('request_confirmation');
      const vals = c.values as Record<string, string>;
      if (vals.firstName !== 'Marie' || vals.lastName !== last || vals.email !== 'maria@acme.com')
        return `values: ${JSON.stringify(vals)}`;
      await r.run('save_record', { user_confirmed: true });
      const v = await r.run('verify_record');
      return expect(
        fix.ok && v.ok && (v.stored as { name: string }).name === `Marie ${last}`,
        JSON.stringify(v),
      );
    },
  },
  {
    name: 'Out of order: email first, name later',
    async run(r) {
      const last = `Order ${stamp()}`;
      await r.run('open_create_contact');
      await r.run('set_fields', { email: 'later@acme.com' });
      await r.run('set_fields', { firstName: 'Lee', lastName: last });
      await r.run('request_confirmation');
      await r.run('save_record', { user_confirmed: true });
      const v = await r.run('verify_record');
      const st = v.stored as { name: string; email: string };
      return expect(v.ok && st.email === 'later@acme.com' && st.name === `Lee ${last}`, JSON.stringify(v));
    },
  },
  {
    name: 'Cancel: back to IDLE, nothing saved (checked via API)',
    async run(r, d) {
      const last = `Cancel ${stamp()}`;
      await r.run('open_create_contact');
      await r.run('set_fields', { lastName: last });
      await r.run('request_confirmation');
      const c = await r.run('cancel_task');
      const found = await d.api.findContacts({ lastName: last });
      return expect(
        c.ok && r.state === 'IDLE' && found.ok && found.data.length === 0,
        `cancel=${JSON.stringify(c)} found=${JSON.stringify(found)}`,
      );
    },
  },
  {
    name: 'Missing last name: request_confirmation refused',
    async run(r) {
      await r.run('open_create_contact');
      await r.run('set_fields', { firstName: 'OnlyFirst' });
      const c = await r.run('request_confirmation');
      await r.run('cancel_task');
      return expect(!c.ok && /Last name is required/.test(String(c.error)), JSON.stringify(c));
    },
  },
  {
    name: 'Invalid email: save returns the CRM error and goes back to FILLING',
    async run(r) {
      await r.run('open_create_contact');
      await r.run('set_fields', { lastName: `BadMail ${stamp()}`, email: 'not-an-email' });
      await r.run('request_confirmation');
      const s = await r.run('save_record', { user_confirmed: true });
      const state = r.state;
      await r.run('cancel_task');
      return expect(
        !s.ok && state === 'FILLING' && JSON.stringify(s.errors).includes('valid email'),
        JSON.stringify(s),
      );
    },
  },
  {
    name: 'Ambiguous account returns candidates, picks none',
    async run(r) {
      await r.run('open_create_contact');
      const a = await r.run('set_account', { name: 'Irving' });
      const form = await r.run('read_form');
      await r.run('cancel_task');
      const acc = (form.screen as { form: Record<string, string> }).form.account;
      return expect(
        a.status === 'candidates' && (a.candidates as string[]).length >= 2 && !acc,
        JSON.stringify({ a, acc }),
      );
    },
  },
  {
    name: '"What did you do?": action log lists exactly the steps taken',
    async run(r) {
      r.actions.clear();
      await r.run('open_create_contact');
      await r.run('set_fields', { lastName: 'Logcheck' });
      await r.run('cancel_task');
      const log = await r.run('get_action_log');
      const what = (log.actions as { what: string }[]).map((a) => a.what);
      return expect(
        what.length === 3 &&
          /Create Contact/.test(what[0]!) &&
          /Last Name to "Logcheck"/.test(what[1]!) &&
          /nothing was saved/.test(what[2]!),
        JSON.stringify(what),
      );
    },
  },
  {
    name: 'Recovery: CRM session expires mid-form → re-login, form rebuilt with the same values',
    async run(r, d) {
      const last = `Recover ${stamp()}`;
      await r.run('open_create_contact');
      await r.run('set_fields', { firstName: 'Rae', lastName: last });
      await d.context.clearCookies();
      await d.page.reload();
      const f = await r.run('read_form');
      const form = (f.screen as { form: Record<string, string> }).form;
      await r.run('cancel_task');
      return expect(!!f.recovered && form.firstName === 'Rae' && form.lastName === last, JSON.stringify(f));
    },
  },
  {
    name: '"Oops, the phone is wrong" after saving: edit the contact just saved, only the phone changes',
    async run(r, d) {
      const last = `Oops ${stamp()}`;
      await r.run('open_create_contact');
      await r.run('set_fields', {
        firstName: 'Ola',
        lastName: last,
        phone: '+63 911 111 1111',
        addressCity: 'Iligan',
        birthday: '1991-07-04',
      });
      await r.run('request_confirmation');
      await r.run('save_record', { user_confirmed: true });
      const v1 = await r.run('verify_record');
      if (!v1.ok) return `first verify: ${JSON.stringify(v1)}`;
      const refused = await r.run('set_fields', { phone: '+63 922 222 2222' });
      if (refused.ok || !/open_contact_for_edit/.test(String(refused.error)))
        return `set_fields in DONE: ${JSON.stringify(refused)}`;
      const o = await r.run('open_contact_for_edit');
      if (!o.ok || r.kind !== 'edit_contact') return `open_contact_for_edit: ${JSON.stringify(o)}`;
      await r.run('set_fields', { phone: '+63 922 222 2222' });
      const c = await r.run('request_confirmation');
      const changed = c.changed as Record<string, string>;
      if (!changed || Object.keys(changed).join() !== 'phone') return `changed: ${JSON.stringify(c)}`;
      await r.run('save_record', { user_confirmed: true });
      const v2 = await r.run('verify_record');
      const st = v2.stored as Record<string, string>;
      const api = await d.api.getContact(r.savedRecord!.id);
      return expect(
        v2.ok &&
          r.state === 'DONE' &&
          st.phone === '+63 922 222 2222' &&
          api.ok &&
          api.data.birthday === '1991-07-04' &&
          api.data.addressCity === 'Iligan',
        JSON.stringify({ v2, api }),
      );
    },
  },
  {
    name: 'Edit by name: several matches → candidates, picks none; then by id',
    async run(r) {
      const last = `Twin ${stamp()}`;
      for (const first of ['Ana', 'Bea']) {
        await r.run('open_create_contact');
        await r.run('set_fields', { firstName: first, lastName: last });
        await r.run('request_confirmation');
        await r.run('save_record', { user_confirmed: true });
        await r.run('verify_record');
      }
      const c = await r.run('open_contact_for_edit', { name: last });
      const cands = (c.candidates as { id: string; name: string }[]) ?? [];
      if (c.ok || cands.length !== 2 || r.state !== 'DONE') return JSON.stringify(c);
      const o = await r.run('open_contact_for_edit', { id: cands[0]!.id });
      await r.run('cancel_task');
      return expect(o.ok, JSON.stringify(o));
    },
  },
  {
    name: 'Cancel while editing: the saved record is left exactly as it was',
    async run(r, d) {
      const last = `Untouched ${stamp()}`;
      await r.run('open_create_contact');
      await r.run('set_fields', { lastName: last, phone: '+63 933 333 3333' });
      await r.run('request_confirmation');
      await r.run('save_record', { user_confirmed: true });
      await r.run('verify_record');
      const id = r.savedRecord!.id;
      await r.run('open_contact_for_edit');
      await r.run('set_fields', { phone: '+63 944 444 4444' });
      const c = await r.run('cancel_task');
      const api = await d.api.getContact(id);
      return expect(
        c.ok && /not changed/.test(String(c.say)) && api.ok && api.data.phoneNumber === '+63 933 333 3333',
        JSON.stringify({ c, api }),
      );
    },
  },
  {
    name: 'Opportunity: "Bulk Order #56" is ambiguous; move one to Negotiation with read-back + verify; then restore',
    async run(r, d) {
      const f = await r.run('find_opportunity', { query: 'Bulk Order #56' });
      const matches = (f.matches as { id: string; name: string; amount: string; stage: string }[]) ?? [];
      const dups = matches.filter((m) => m.name === 'Bulk Order #56');
      if (dups.length < 2 || !dups.every((m) => m.amount)) return `find: ${JSON.stringify(f)}`;
      const target = dups[0]!;
      const before = target.stage;
      const next = before === 'Negotiation' ? 'Proposal' : 'Negotiation';
      const o = await r.run('open_opportunity', { id: target.id });
      if (!o.ok || o.current_stage !== before) return `open: ${JSON.stringify(o)}`;
      const wrongTool = await r.run('set_fields', { lastName: 'x' });
      if (wrongTool.ok || !/use set_stage/.test(String(wrongTool.error)))
        return `set_fields on an opportunity: ${JSON.stringify(wrongTool)}`;
      await r.run('set_stage', { stage: next });
      const early = await r.run('save_record', { user_confirmed: true });
      if (early.ok) return 'saved before the read-back';
      const c = await r.run('request_confirmation');
      const vals = c.values as Record<string, string>;
      if (vals.stage_before !== before || vals.stage_after !== next) return `read-back: ${JSON.stringify(c)}`;
      await r.run('save_record', { user_confirmed: true });
      const v = await r.run('verify_record');
      const st = v.stored as { stage: string; probability: number };
      if (!v.ok || st.stage !== next || st.probability !== (next === 'Negotiation' ? 80 : 50))
        return `verify: ${JSON.stringify(v)}`;
      // restore through the same flow
      await r.run('open_opportunity', { id: target.id });
      await r.run('set_stage', { stage: before });
      await r.run('request_confirmation');
      await r.run('save_record', { user_confirmed: true });
      await r.run('verify_record');
      const back = await d.api.getOpportunity(target.id);
      return expect(back.ok && back.data.stage === before, JSON.stringify(back));
    },
  },
  {
    name: 'set_stage is refused on a contact task',
    async run(r) {
      await r.run('open_create_contact');
      const s = await r.run('set_stage', { stage: 'Proposal' });
      await r.run('cancel_task');
      return expect(!s.ok && /use set_fields/.test(String(s.error)), JSON.stringify(s));
    },
  },
  {
    name: 'Unknown tool and bad args are rejected cleanly',
    async run(r) {
      const u = await r.run('delete_all_contacts');
      const e = await r.run('set_fields', {});
      return expect(!u.ok && !e.ok, JSON.stringify({ u, e }));
    },
  },
];

/** Model stand-in that replays a fixed list of steps, to test the TextAgent loop itself. */
class ScriptedModel implements ChatModel {
  constructor(private steps: ((h: Content[]) => { text?: string; calls?: FunctionCall[] })[]) {}
  async generate(h: Content[]): Promise<ModelStep> {
    const s = this.steps.shift()?.(h) ?? { text: '(script ended)' };
    const parts = [
      ...(s.text ? [{ text: s.text }] : []),
      ...(s.calls ?? []).map((c) => ({ functionCall: c })),
    ];
    return { content: { role: 'model', parts }, text: s.text ?? '', calls: s.calls ?? [] };
  }
}

async function agentLoopCheck(router: ToolRouter, logger: SessionLogger): Promise<string | true> {
  let sawToolResult = false;
  const model = new ScriptedModel([
    () => ({
      text: "I'll open the contact form.",
      calls: [{ id: 'c1', name: 'open_create_contact', args: {} }],
    }),
    (h) => {
      const last = h.at(-1)?.parts?.[0]?.functionResponse;
      sawToolResult = last?.name === 'open_create_contact' && (last.response as { ok: boolean }).ok;
      return { text: 'The form is open. What is the last name?' };
    },
  ]);
  const agent = new TextAgent(model, router, logger);
  const reply = await agent.send('help me add a contact');
  await router.run('cancel_task');
  return expect(
    sawToolResult && /form is open/.test(reply),
    `reply="${reply}" sawToolResult=${sawToolResult}`,
  );
}

async function main() {
  const browser = await launchBrowser();
  const context = await newVisitorContext(browser);
  const d = await EspoDriver.create(context, {
    baseUrl: config.espoUrl,
    username: config.espoUser,
    password: config.espoPass,
    highlightMs: 150,
  });
  const logger = new SessionLogger(`p2-${stamp()}`);
  let failed = 0;
  try {
    const login = await d.login();
    if (!login.ok) throw new Error(`login failed: ${login.error}`);
    const all: Check[] = [
      ...checks,
      {
        name: 'TextAgent loop: tool call → result fed back → final text',
        run: (r) => agentLoopCheck(r, logger),
      },
    ];
    for (const c of all) {
      const router = new ToolRouter(d, logger);
      const t0 = Date.now();
      let res: string | true;
      try {
        res = await c.run(router, d);
      } catch (e) {
        res = `threw: ${e instanceof Error ? e.stack : String(e)}`;
      }
      if (res === true) console.log(`✓ ${c.name} (${Date.now() - t0} ms)`);
      else {
        failed++;
        console.log(`✗ ${c.name}\n    ${res}`);
      }
    }
    await logger.close();
    // Every line is valid JSON with the required keys.
    const lines = readFileSync(logger.path, 'utf8').trim().split('\n');
    const bad = lines.filter((l) => {
      try {
        const o = JSON.parse(l);
        return !(o.ts && o.session && o.type);
      } catch {
        return true;
      }
    });
    if (bad.length) {
      failed++;
      console.log(`✗ JSONL log has ${bad.length} bad lines`);
    } else console.log(`✓ JSONL log complete: ${lines.length} lines → ${logger.path}`);
  } finally {
    await d.close();
    await browser.close();
  }
  console.log(`\n${failed ? 'FAILED' : 'all passed'} (${failed} failing)`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
