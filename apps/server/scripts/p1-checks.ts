/**
 * Phase 1 success criteria (everything except "10 runs in a row", which is `pnpm m0 -- --runs 10`).
 *
 *   pnpm p1                  # headless
 *   HEADLESS=false pnpm p1   # watch, and eyeball the highlights
 */
import { config } from '../src/config.js';
import { EspoDriver } from '../src/espo/EspoDriver.js';
import { launchBrowser, newVisitorContext } from '../src/espo/launch.js';

type Check = { name: string; run: (d: EspoDriver) => Promise<string | true> };

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const expectTrue = (cond: boolean, msg: string): string | true => (cond ? true : msg);

const checks: Check[] = [
  {
    name: 'Happy path: verifyRecord match:true, UI + API equal the input',
    async run(d) {
      const input = {
        salutation: 'Ms.',
        firstName: 'Maria',
        lastName: `Santos P1 ${stamp()}`,
        email: 'maria.p1@example.com',
        phone: '+63 912 345 6789',
      };
      if (!(await d.openCreateContact()).ok) return 'could not open form';
      const f = await d.setFields(input);
      if (f.some((x) => !x.ok)) return `setFields: ${JSON.stringify(f)}`;
      const acc = await d.setAccount("Irving's Sport Goods"); // exact match among 2 candidates
      if (acc.status !== 'selected') return `setAccount: ${JSON.stringify(acc)}`;
      const t = await d.setFields({ title: 'Buyer' });
      if (!t[0]?.ok) return `title: ${JSON.stringify(t)}`;
      const s = await d.save();
      if (!s.ok) return `save: ${JSON.stringify(s)}`;
      const v = await d.verifyRecord(s.id, { ...input, title: 'Buyer', account: "Irving's Sport Goods" });
      return v.match ? true : `verify: ${JSON.stringify(v.mismatches)}`;
    },
  },
  {
    name: 'Missing last name: save() ok:false with visible error text, nothing saved',
    async run(d) {
      const first = `NoLast${stamp()}`;
      await d.openCreateContact();
      await d.setFields({ firstName: first });
      const s = await d.save();
      if (s.ok) return `saved unexpectedly as ${s.id}`;
      if (!s.errors.some((e) => /last name/i.test(e.message))) return `errors: ${JSON.stringify(s.errors)}`;
      const state = await d.getScreenState();
      if (state.view !== 'create') return `expected to stay on create form, got ${state.view}`;
      await d.cancel();
      const found = await d.api.findContacts({ firstName: first });
      return found.ok && found.data.length === 0 ? true : `found records: ${JSON.stringify(found)}`;
    },
  },
  {
    name: 'Invalid email: validation error captured as text',
    async run(d) {
      await d.openCreateContact();
      await d.setFields({ lastName: `BadEmail ${stamp()}`, email: 'not-an-email' });
      const s = await d.save();
      await d.cancel();
      if (s.ok) return `saved unexpectedly as ${s.id}`;
      const e = s.errors.find((x) => x.field === 'emailAddress');
      return e && /valid email/i.test(e.message) ? true : `errors: ${JSON.stringify(s.errors)}`;
    },
  },
  {
    name: 'Ambiguous account ("Irving") returns candidates, picks nothing',
    async run(d) {
      await d.openCreateContact();
      const r = await d.setAccount('Irving');
      const form = await d.readForm();
      await d.cancel();
      if (r.status !== 'candidates') return `got ${JSON.stringify(r)}`;
      if (r.candidates.length < 2) return `only ${r.candidates.length} candidate(s)`;
      return form.accounts.length === 0 ? true : `an account was picked: ${JSON.stringify(form.accounts)}`;
    },
  },
  {
    name: 'Unknown account returns not_found',
    async run(d) {
      await d.openCreateContact();
      const r = await d.setAccount('Zzqx Nonexistent Co');
      await d.cancel();
      return r.status === 'not_found' ? true : `got ${JSON.stringify(r)}`;
    },
  },
  {
    name: 'Correction: replacing the account leaves exactly the new one',
    async run(d) {
      await d.openCreateContact();
      await d.setAccount('AFP Supply');
      const r = await d.setAccount('Stratabiz');
      const form = await d.readForm();
      await d.cancel();
      if (r.status !== 'selected') return `got ${JSON.stringify(r)}`;
      return form.accounts.length === 1 && form.accounts[0]?.name === 'Stratabiz'
        ? true
        : `accounts: ${JSON.stringify(form.accounts)}`;
    },
  },
  {
    name: 'Extra fields: address, birthday, description saved and read back via the API',
    async run(d) {
      const input = {
        lastName: `Fields ${stamp()}`,
        addressStreet: '12 Rizal St.',
        addressCity: 'Iligan',
        addressState: 'Lanao del Norte',
        addressPostalCode: '9200',
        addressCountry: 'Philippines',
        birthday: '1990-03-15',
        description: 'Met at the expo',
      };
      if (!(await d.openCreateContact()).ok) return 'could not open form';
      const f = await d.setFields(input);
      if (f.some((x) => !x.ok)) return `setFields: ${JSON.stringify(f)}`;
      const s = await d.save();
      if (!s.ok) return `save: ${JSON.stringify(s)}`;
      const v = await d.verifyRecord(s.id, input);
      if (!v.match) return `verify: ${JSON.stringify(v.mismatches)}`;
      return expectTrue(
        v.api?.birthday === '1990-03-15' && v.api.addressCity === 'Iligan',
        JSON.stringify(v.api),
      );
    },
  },
  {
    name: 'Edit a saved contact: change the phone; it saves and nothing else changes',
    async run(d) {
      const input = {
        firstName: 'Edna',
        lastName: `Edit ${stamp()}`,
        email: 'edna@example.com',
        phone: '+63 900 000 0001',
      };
      await d.openCreateContact();
      await d.setFields(input);
      const s = await d.save();
      if (!s.ok) return `save: ${JSON.stringify(s)}`;
      const o = await d.openRecordForEdit('Contact', s.id);
      if (!o.ok) return `openRecordForEdit: ${o.error}`;
      const form = await d.readForm();
      if (form.lastName !== input.lastName) return `edit form not prefilled: ${JSON.stringify(form)}`;
      const f = await d.setFields({ phone: '+63 900 000 0002' });
      if (!f[0]?.ok) return `setFields: ${JSON.stringify(f)}`;
      const e = await d.saveEdit();
      if (!e.ok) return `saveEdit: ${JSON.stringify(e)}`;
      const v = await d.verifyRecord(s.id, { ...input, phone: '+63 900 000 0002' });
      return expectTrue(v.match, JSON.stringify(v.mismatches));
    },
  },
  {
    name: 'Edit mode: validation error is reported; Cancel leaves the record unchanged',
    async run(d) {
      await d.openCreateContact();
      const last = `Keep ${stamp()}`;
      await d.setFields({ lastName: last });
      const s = await d.save();
      if (!s.ok) return `save: ${JSON.stringify(s)}`;
      await d.openRecordForEdit('Contact', s.id);
      await d.setFields({ lastName: '' });
      const e = await d.saveEdit();
      if (e.ok) return 'saved with an empty last name?';
      if (!e.errors.some((x) => /last name/i.test(x.message))) return `errors: ${JSON.stringify(e.errors)}`;
      const c = await d.cancelEdit();
      if (!c.ok) return `cancelEdit: ${c.error}`;
      const api = await d.api.getContact(s.id);
      return expectTrue(api.ok && api.data.lastName === last, JSON.stringify(api));
    },
  },
  {
    name: 'Opportunity: contains-search, duplicate names found, stage change saved + verified, then restored',
    async run(d) {
      const printers = await d.api.searchOpportunities('printers');
      if (!printers.ok || !printers.data.some((o) => o.name.startsWith('10 Printers')))
        return `contains search: ${JSON.stringify(printers)}`;
      const dup = await d.api.searchOpportunities('Bulk Order #56');
      const exact = dup.ok ? dup.data.filter((o) => o.name === 'Bulk Order #56') : [];
      if (exact.length < 2) return `expected two "Bulk Order #56": ${JSON.stringify(dup)}`;
      const target = printers.data.find((o) => o.name.startsWith('10 Printers'))!;
      const before = target.stage;
      const next = before === 'Negotiation' ? 'Proposal' : 'Negotiation';
      const o = await d.openRecordForEdit('Opportunity', target.id);
      if (!o.ok) return `open: ${o.error}`;
      const st = await d.setStage(next);
      if (!st.ok) return `setStage: ${JSON.stringify(st)}`;
      const bad = await d.setStage('Almost Done');
      if (bad.ok) return 'accepted a stage that does not exist';
      const sv = await d.saveEdit();
      if (!sv.ok) return `saveEdit: ${JSON.stringify(sv)}`;
      const v = await d.verifyOpportunity(target.id, next);
      // restore
      await d.openRecordForEdit('Opportunity', target.id);
      await d.setStage(before);
      await d.saveEdit();
      const back = await d.api.getOpportunity(target.id);
      return expectTrue(
        v.match && back.ok && back.data.stage === before,
        JSON.stringify({ v: v.mismatches, back: back.ok && back.data.stage }),
      );
    },
  },
  {
    name: 'A record that no longer exists (demo reset) gives a clear error',
    async run(d) {
      const r = await d.openRecordForEdit('Contact', 'aaaaaaaaaaaaaaaaa');
      return expectTrue(!r.ok && /no longer exists/.test(r.error), JSON.stringify(r));
    },
  },
  {
    name: 'Forced logout (cookies cleared) → ensureLoggedIn() recovers',
    async run(d) {
      await d.context.clearCookies();
      if (await d.api.isAuthenticated()) return 'still authenticated after clearing cookies?';
      const r = await d.ensureLoggedIn();
      if (!r.ok || !r.reloggedIn) return `ensureLoggedIn: ${JSON.stringify(r)}`;
      return (await d.openCreateContact()).ok ? true : 'could not open form after re-login';
    },
  },
];

async function main() {
  const browser = await launchBrowser();
  const context = await newVisitorContext(browser);
  const d = await EspoDriver.create(context, {
    baseUrl: config.espoUrl,
    username: config.espoUser,
    password: config.espoPass,
  });
  let failed = 0;
  try {
    const login = await d.login();
    if (!login.ok) throw new Error(`login failed: ${login.error}`);
    for (const c of checks) {
      const t0 = Date.now();
      let res: string | true;
      try {
        res = await c.run(d);
      } catch (e) {
        res = `threw: ${e instanceof Error ? e.message : String(e)}`;
      }
      if (res === true) console.log(`✓ ${c.name} (${Date.now() - t0} ms)`);
      else {
        failed++;
        console.log(`✗ ${c.name}\n    ${res}`);
      }
    }
  } finally {
    await d.close();
    await browser.close();
  }
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  console.log('Manual: run with HEADLESS=false and confirm a highlight shows before each click/type.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
