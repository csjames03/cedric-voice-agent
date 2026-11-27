/**
 * A tiny offline stand-in for the EspoCRM demo, copying ONLY the DOM/API shapes recorded in docs/recon.md:
 * login, contact create / view / edit, opportunity view / edit (stage), validation errors, the 404 page.
 * Lets the driver and scripts run without the real demo (e.g. in CI). It is NOT a substitute for testing on
 * the live demo: the real UI has behaviour this mock doesn't (timing, selectize internals, re-renders).
 *
 *   pnpm mock            # serves on http://localhost:8099
 *   ESPO_URL=http://localhost:8099 pnpm p1
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.MOCK_PORT ?? 8099);
const TOKEN = 'mock-token';

const accounts = [
  { id: '659d2bac33c0ad6be', name: 'AFP Supply' },
  { id: '5f5b2be3355a2388b', name: "Irving's Sport Goods" },
  { id: '5f5b2be3355a2388c', name: "Irving's Sport Goods Branch" },
  { id: '5f5b2be3355a2388d', name: 'Stratabiz' },
];
const STAGES: Record<string, number> = {
  Prospecting: 10,
  Qualification: 20,
  Proposal: 50,
  Negotiation: 80,
  'Closed Won': 100,
  'Closed Lost': 0,
};
type Rec = Record<string, unknown> & { id: string; name: string };
const contacts = new Map<string, Rec>();
const opportunities = new Map<string, Rec>();
const opp = (
  id: string,
  name: string,
  accountName: string,
  stage: string,
  amount: number,
  closeDate: string,
) =>
  opportunities.set(id, {
    id,
    name,
    accountName,
    stage,
    probability: STAGES[stage],
    amount,
    amountCurrency: 'USD',
    closeDate,
  });
opp(
  '5f6308cd5ce505cd4',
  '10 Printers Order & Installation',
  'National Lumber',
  'Closed Won',
  12000,
  '2026-05-01',
);
opp('67dd35c81e2f8f045', 'Bulk Order #56', "Win's Private Hospital", 'Proposal', 26800, '2026-09-04');
opp('60c3079971fd3eccf', 'Bulk Order #56', "Win's Private Hospital", 'Proposal', 9800, '2026-09-04');
opp('6128a5a4d1dd323e9', 'Bulk Order #568', 'Janeville', 'Closed Won', 6500, '2026-11-27');
opp('5f6308cd5ce505aa1', 'Accessories Bulk Order', 'Janeville', 'Negotiation', 4300, '2026-12-10');

const authed = (req: IncomingMessage) => (req.headers.cookie ?? '').includes(`auth-token=${TOKEN}`);
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => r(b));
  });

/** Form object (as the page keeps it) → stored contact. Birthday arrives as MM/DD/YYYY. */
function toContact(id: string, f: Record<string, unknown>): Rec {
  const accs = (f.accounts as { id: string; name: string; title: string }[]) ?? [];
  const s = (k: string) => (typeof f[k] === 'string' && f[k] ? (f[k] as string) : null);
  const bd = s('birthday');
  const m = bd ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(bd) : null;
  return {
    id,
    salutationName: s('salutationName'),
    firstName: s('firstName'),
    lastName: (f.lastName as string) ?? '',
    name: [f.firstName, f.lastName].filter(Boolean).join(' '),
    emailAddress: s('email'),
    phoneNumber: s('phone'),
    title: accs[0]?.title || null,
    accountId: accs[0]?.id ?? null,
    accountName: accs[0]?.name ?? null,
    accountsIds: accs.map((a) => a.id),
    accountsNames: Object.fromEntries(accs.map((a) => [a.id, a.name])),
    addressStreet: s('addressStreet'),
    addressCity: s('addressCity'),
    addressState: s('addressState'),
    addressPostalCode: s('addressPostalCode'),
    addressCountry: s('addressCountry'),
    birthday: m ? `${m[3]}-${m[1]}-${m[2]}` : null,
    description: s('description'),
  };
}
contacts.set(
  '67d18fd9385c09281',
  toContact('67d18fd9385c09281', {
    firstName: 'Frederick',
    lastName: 'Devine',
    email: 'f.devine@afp-supply.com',
    phone: '+491771234567',
    accounts: [{ ...accounts[0]!, title: '' }],
  }),
);

const PAGE = String.raw`<!doctype html><html><head><title>Mock Espo</title>
<style>
 body{font-family:sans-serif;margin:0} .content{padding:16px} .cell{margin:8px 0} .has-error input{border:2px solid red}
 .popover{position:absolute;background:#fee;border:1px solid red;padding:4px}
 .autocomplete-suggestions{position:absolute;background:#fff;border:1px solid #999}
 .autocomplete-suggestion{padding:4px;cursor:pointer} .alert-danger{background:#fdd;padding:6px}
 .selectize-control{display:inline-block;border:1px solid #aaa;padding:2px 8px;min-width:60px}
</style></head><body><div id="root"></div>
<div class="autocomplete-suggestions" style="display:none"></div>
<script>
const root = document.getElementById('root');
const authed = () => document.cookie.includes('auth-token=${TOKEN}');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const sugg = document.querySelector('.autocomplete-suggestions');
const api = (p, o) => fetch('api/v1/' + p, o).then(r => r.ok ? r.json() : null);

function loginPage() {
  root.innerHTML = '<form id="login-form" onsubmit="return false;">' +
    '<select name="username" id="field-userName"><option value="admin" selected>Administrator</option></select>' +
    '<input type="hidden" name="password" value="1" id="field-password">' +
    '<button type="submit" id="btn-login">Login</button></form>';
  document.getElementById('btn-login').onclick = async () => { await fetch('/login', { method: 'POST' }); location.reload(); };
}

// Like the real demo: #navbar is 0 px tall, its child is the visible sidebar.
function shell(inner) { root.innerHTML = '<div id="navbar" style="height:0"><div class="navbar" style="position:fixed;left:0;top:0;width:50px;height:100vh;background:#333"></div></div><div class="content" style="margin-left:50px">' + inner + '</div>'; }
function notFound() { shell('<h1>404</h1><p>The url you requested can\'t be handled.</p>'); }

function listPage() {
  shell('<div class="page-header"><a data-action="create" data-name="create" href="#Contact/create">Create Contact</a></div><p>Contacts list</p>');
}

const isoToUs = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? m[2] + '/' + m[3] + '/' + m[1] : ''; };

// ── contact form: create (#Contact/create) or edit (record view in edit mode) ──
let form = null; // survives re-renders, like Espo's model
function contactForm(mode, editId, errors) {
  const err = n => errors && errors[n] ? ' has-error' : '';
  const txt = (dn, ph) => '<input data-name="' + dn + '" class="form-control" placeholder="' + ph + '" value="' + esc(form[dn]) + '">';
  const buttons = mode === 'create'
    ? '<button data-action="save" data-name="save">Save</button> <button data-action="cancel" data-name="cancel">Cancel</button>'
    : '<button data-action="save" data-name="save">Save</button> <button data-action="cancelEdit" data-name="cancelEdit">Cancel</button>';
  shell('<div class="record">' +
    '<div class="detail-button-container">' + buttons + '</div>' +
    '<div class="cell' + err('name') + '" data-name="name"><label>Name *</label><div class="field">' +
      '<select data-name="salutationName" class="selectized" style="display:none"><option value=""></option></select>' +
      '<div class="selectize-control">' + esc(form.salutationName || '-') + '</div>' + txt('firstName', 'First Name') + txt('lastName', 'Last Name') + '</div></div>' +
    '<div class="cell" data-name="accounts"><label>Accounts</label><div class="field"><div class="link-container list-group">' +
      form.accounts.map(a => '<div class="list-group-item" data-id="' + a.id + '"><input class="role" data-column="role" data-id="' + a.id + '" placeholder="Title" value="' + esc(a.title) + '"><div class="link-item-name">' + esc(a.name) + '&nbsp;</div><a role="button" data-id="' + a.id + '" data-action="clearLink">x</a></div>').join('') +
      '</div><input class="main-element form-control" placeholder="Select"></div></div>' +
    '<div class="cell' + err('emailAddress') + '" data-name="emailAddress"><label>Email</label><div class="field"><input type="email" class="form-control email-address" value="' + esc(form.email) + '"></div></div>' +
    '<div class="cell" data-name="phoneNumber"><label>Phone</label><div class="field"><input class="form-control phone-number" value="' + esc(form.phone) + '"></div></div>' +
    '<div class="cell" data-name="address"><label>Address</label><div class="field"><textarea data-name="addressStreet" placeholder="Street">' + esc(form.addressStreet) + '</textarea>' +
      txt('addressCity', 'City') + txt('addressState', 'State') + txt('addressPostalCode', 'Postal Code') + txt('addressCountry', 'Country') + '</div></div>' +
    '<div class="cell" data-name="birthday"><label>Birthday</label><div class="field">' + txt('birthday', '') + '</div></div>' +
    '<div class="cell" data-name="description"><label>Description</label><div class="field"><textarea data-name="description">' + esc(form.description) + '</textarea></div></div>' +
    '</div>' + (errors ? '<div class="alert alert-danger">Not valid</div>' + Object.values(errors).map(m => '<div class="popover">' + esc(m) + '</div>').join('') : ''));

  const rerender = e => contactForm(mode, editId, e);
  const sal = document.querySelector('select[data-name="salutationName"]');
  sal.selectize = { setValue: v => { form.salutationName = v; document.querySelector('.selectize-control').textContent = v || '-'; }, getValue: () => form.salutationName };
  const bind = (sel, key) => { const el = document.querySelector(sel); el.addEventListener('change', () => form[key] = el.value); el.addEventListener('input', () => form[key] = el.value); };
  for (const k of ['firstName', 'lastName', 'addressCity', 'addressState', 'addressPostalCode', 'addressCountry', 'birthday']) bind('input[data-name="' + k + '"]', k);
  bind('textarea[data-name="addressStreet"]', 'addressStreet');
  bind('textarea[data-name="description"]', 'description');
  bind('.cell[data-name="emailAddress"] input', 'email');
  bind('.cell[data-name="phoneNumber"] input', 'phone');
  document.querySelectorAll('input.role').forEach(r => r.addEventListener('change', () => { form.accounts.find(a => a.id === r.dataset.id).title = r.value; }));
  document.querySelectorAll('a[data-action="clearLink"]').forEach(x => x.onclick = () => { form.accounts = form.accounts.filter(a => a.id !== x.dataset.id); rerender(); });

  const acc = document.querySelector('.cell[data-name="accounts"] input.main-element');
  let t;
  acc.addEventListener('keyup', () => { clearTimeout(t); t = setTimeout(async () => {
    const q = acc.value; if (!q) { sugg.style.display = 'none'; return; }
    const r = await api('Account?maxSize=20&select=id,name&q=' + encodeURIComponent(q));
    if (!r.list.length) { sugg.style.display = 'none'; return; }
    const rect = acc.getBoundingClientRect();
    Object.assign(sugg.style, { display: 'block', top: rect.bottom + 'px', left: rect.left + 'px' });
    sugg.innerHTML = r.list.map((a, i) => '<div class="autocomplete-suggestion' + (i ? '' : ' autocomplete-selected') + '" data-index="' + i + '">' + esc(a.name) + '</div>').join('');
    sugg.querySelectorAll('.autocomplete-suggestion').forEach((el, i) => el.onclick = () => {
      sugg.style.display = 'none'; form.accounts.push({ ...r.list[i], title: '' }); rerender();
    });
  }, 150); });

  document.querySelector('button[data-action="save"]').onclick = async () => {
    const errs = {};
    if (!String(form.lastName || '').trim()) errs.name = 'Last Name is required';
    if (form.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) errs.emailAddress = 'Email should be a valid email';
    if (Object.keys(errs).length) { rerender(errs); return; }
    if (mode === 'create') {
      const r = await api('Contact', { method: 'POST', body: JSON.stringify(form) });
      form = null; location.hash = '#Contact/view/' + r.id;
    } else {
      await api('Contact/' + editId, { method: 'PUT', body: JSON.stringify(form) });
      form = null; contactView(editId);
    }
  };
  const cancel = document.querySelector('button[data-action="cancel"], button[data-action="cancelEdit"]');
  cancel.onclick = () => { form = null; if (mode === 'create') location.hash = '#Contact'; else contactView(editId); };
}

async function contactView(id) {
  const c = await api('Contact/' + id);
  if (!c) return notFound();
  const cell = (n, v) => '<div class="cell" data-name="' + n + '"><div class="field">' + esc(v || 'None') + '</div></div>';
  const addr = [c.addressStreet, [c.addressCity, c.addressState, c.addressPostalCode].filter(Boolean).join(' '), c.addressCountry].filter(Boolean).join('\n');
  shell('<div class="page-header"><div class="btn-group actions-btn-group"><button data-action="edit" data-name="edit">Edit</button></div></div>' +
    '<div class="record">' + cell('name', [c.salutationName, c.name].filter(Boolean).join(' ')) + cell('accounts', Object.values(c.accountsNames).join(', ')) +
    cell('emailAddress', c.emailAddress) + cell('phoneNumber', c.phoneNumber ? c.phoneNumber + ' Mobile' : '') + cell('address', addr) +
    cell('birthday', c.birthday) + cell('description', c.description) + '</div>');
  document.querySelector('button[data-action="edit"]').onclick = () => {
    form = { salutationName: c.salutationName || '', firstName: c.firstName || '', lastName: c.lastName || '', email: c.emailAddress || '', phone: c.phoneNumber || '',
      addressStreet: c.addressStreet || '', addressCity: c.addressCity || '', addressState: c.addressState || '', addressPostalCode: c.addressPostalCode || '', addressCountry: c.addressCountry || '',
      birthday: isoToUs(c.birthday), description: c.description || '',
      accounts: Object.entries(c.accountsNames).map(([id, name]) => ({ id, name, title: c.title || '' })) };
    contactForm('edit', id);
  };
}

// ── opportunities ──
const STAGES = ${JSON.stringify(Object.keys(STAGES))};
async function opportunityView(id, editing) {
  const o = await api('Opportunity/' + id);
  if (!o) return notFound();
  const cell = (n, v) => '<div class="cell" data-name="' + n + '"><div class="field">' + v + '</div></div>';
  if (!editing) {
    shell('<div class="page-header"><span class="header-title">' + esc(o.name) + '</span><div class="btn-group actions-btn-group"><button data-action="edit" data-name="edit">Edit</button></div></div>' +
      '<div class="record">' + cell('name', esc(o.name)) + cell('account', esc(o.accountName)) + cell('stage', esc(o.stage)) + cell('probability', esc(o.probability)) + '</div>');
    document.querySelector('button[data-action="edit"]').onclick = () => opportunityView(id, true);
    return;
  }
  let stage = o.stage;
  shell('<div class="record"><div class="detail-button-container"><button data-action="save">Save</button> <button data-action="cancelEdit">Cancel</button></div>' +
    cell('name', '<input data-name="name" value="' + esc(o.name) + '">') +
    cell('account', '<input class="main-element form-control" value="' + esc(o.accountName) + '">') +
    cell('stage', '<select data-name="stage" class="selectized" style="display:none"></select><div class="selectize-control">' + esc(stage) + '</div>') +
    cell('probability', '<div data-name="probability">' + esc(o.probability) + '</div>') + '</div>');
  const sel = document.querySelector('select[data-name="stage"]');
  sel.selectize = {
    options: Object.fromEntries(STAGES.map(s => [s, { value: s }])),
    setValue: v => { if (STAGES.includes(v)) { stage = v; document.querySelector('.cell[data-name="stage"] .selectize-control').textContent = v; } },
    getValue: () => stage,
  };
  document.querySelector('button[data-action="save"]').onclick = async () => {
    await api('Opportunity/' + id, { method: 'PUT', body: JSON.stringify({ stage }) });
    opportunityView(id, false);
  };
  document.querySelector('button[data-action="cancelEdit"]').onclick = () => opportunityView(id, false);
}

function route() {
  sugg.style.display = 'none';
  if (!authed()) return loginPage();
  const h = location.hash;
  let m = /^#Contact\/view\/(\w+)/.exec(h);
  if (m) return contactView(m[1]);
  m = /^#Opportunity\/view\/(\w+)/.exec(h);
  if (m) return opportunityView(m[1], false);
  if (h.startsWith('#Contact/create')) {
    form = { salutationName: '', firstName: '', lastName: '', email: '', phone: '', addressStreet: '', addressCity: '', addressState: '', addressPostalCode: '', addressCountry: '', birthday: '', description: '', accounts: [] };
    return contactForm('create');
  }
  return listPage();
}
window.addEventListener('hashchange', route);
route();
</script></body></html>`;

/** where[i][type|attribute|value] (one level, plus one level of "or"). */
function matchesWhere(rec: Rec, sp: URLSearchParams): boolean {
  const test = (prefix: string): boolean => {
    const type = sp.get(`${prefix}[type]`);
    if (type === 'or') {
      const subs: boolean[] = [];
      for (let j = 0; sp.has(`${prefix}[value][${j}][type]`); j++) subs.push(test(`${prefix}[value][${j}]`));
      return subs.some(Boolean);
    }
    const attr = sp.get(`${prefix}[attribute]`) ?? '';
    const val = sp.get(`${prefix}[value]`) ?? '';
    const have = String(rec[attr] ?? '');
    return type === 'contains' ? have.toLowerCase().includes(val.toLowerCase()) : have === val;
  };
  for (let i = 0; sp.has(`where[${i}][type]`); i++) if (!test(`where[${i}]`)) return false;
  return true;
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const p = url.pathname;
  if (p === '/' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(PAGE);
  }
  if (p === '/login' && req.method === 'POST') {
    res.writeHead(200, { 'set-cookie': `auth-token=${TOKEN}; Path=/` });
    return res.end('ok');
  }
  if (p.startsWith('/api/v1/')) {
    if (!authed(req)) return json(res, 401, { error: 'unauthorized' });
    const rest = p.slice('/api/v1/'.length);
    if (rest === 'App/user')
      return json(res, 200, { user: { id: '1', userName: 'admin' }, preferences: { dateFormat: '' } });
    if (rest === 'Settings') return json(res, 200, { dateFormat: 'MM/DD/YYYY', timeZone: 'UTC' });
    if (rest === 'Account') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return json(res, 200, { list: accounts.filter((a) => a.name.toLowerCase().startsWith(q)) });
    }
    if (rest === 'Contact' && req.method === 'POST') {
      const id = randomBytes(9).toString('hex').slice(0, 17);
      contacts.set(id, toContact(id, JSON.parse(await readBody(req))));
      return json(res, 200, { id });
    }
    if (rest === 'Contact') {
      const list = [...contacts.values()].filter((c) => matchesWhere(c, url.searchParams));
      return json(res, 200, {
        list: list.map((c) => ({
          id: c.id,
          name: c.name,
          accountName: c.accountName ?? null,
          emailAddress: c.emailAddress ?? null,
        })),
        total: list.length,
      });
    }
    let m = /^Contact\/(\w+)$/.exec(rest);
    if (m) {
      const c = contacts.get(m[1]!);
      if (!c) return json(res, 404, { error: 'not found' });
      if (req.method === 'PUT') {
        contacts.set(c.id, toContact(c.id, JSON.parse(await readBody(req))));
        return json(res, 200, contacts.get(c.id));
      }
      return json(res, 200, c);
    }
    if (rest === 'Opportunity') {
      const list = [...opportunities.values()].filter((o) => matchesWhere(o, url.searchParams));
      return json(res, 200, { list, total: list.length });
    }
    m = /^Opportunity\/(\w+)$/.exec(rest);
    if (m) {
      const o = opportunities.get(m[1]!);
      if (!o) return json(res, 404, { error: 'not found' });
      if (req.method === 'PUT') {
        const { stage } = JSON.parse(await readBody(req)) as { stage: string };
        o.stage = stage;
        o.probability = STAGES[stage] ?? o.probability;
      }
      return json(res, 200, o);
    }
    return json(res, 404, { error: 'unknown endpoint' });
  }
  res.writeHead(404).end();
}).listen(PORT, () => console.log(`mock espo on http://localhost:${PORT}`));
