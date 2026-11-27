/**
 * Phase 3 end-to-end: drives the real web UI in a browser against the running server.
 *   (server must be running; with AGENT_MODEL=offline it needs no Gemini key)
 *   APP_URL=http://localhost:8080 pnpm --filter @cva/server p3
 */
import { chromium } from 'playwright';

const APP = process.env.APP_URL ?? 'http://localhost:8080';
const SHOTS = process.env.SHOTS_DIR ?? '.';
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = '') => {
  results.push([name, ok, detail]);
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

async function openText() {
  const page = await ctx.newPage();
  await page.goto(APP);
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Type instead' }).click();
  await page.locator('.crm__placeholder').waitFor({ state: 'detached', timeout: 15000 });
  return { page, ms: Date.now() - t0 };
}

// 1) Happy path via the text box, CRM visible live.
const a = await openText();
check('First session shows a logged-in CRM quickly (pre-warm)', a.ms < 2000, `${a.ms} ms`);
const say = async (p: typeof a.page, text: string) => {
  await p.locator('#say').fill(text);
  await p.getByRole('button', { name: 'Send' }).click();
};
let frames = 0;
a.page.on('websocket', () => {});
const cdp = await ctx.newCDPSession(a.page);
await cdp.send('Network.enable');
cdp.on('Network.webSocketFrameReceived', (e) => {
  if (e.response.opcode === 2) frames++;
});
const f0 = Date.now();
await say(a.page, 'add contact Maria Santos, maria@acme.com');
await a.page.getByText('Shall I save it?').waitFor({ timeout: 20000 });
const fps = frames / ((Date.now() - f0) / 1000);
check(
  'Live frames during actions (10–15 fps target)',
  fps >= 10 && fps <= 16.5,
  `${fps.toFixed(1)} binary msgs/s (frames, while acting)`,
);
await a.page.screenshot({ path: `${SHOTS}/p3-confirm.png` });
await say(a.page, 'yes');
await a.page.locator('.saved').waitFor({ timeout: 20000 });
const savedText = await a.page.locator('.saved strong').innerText();
check('Saved record link appears after DONE', /Maria Santos/.test(savedText), savedText);
const receipts = await a.page.locator('.receipt').count();
check('Action log updates in real time', receipts >= 5, `${receipts} receipts`);
const step = await a.page.locator('.step--done').count();
check('Progress shows all steps done', step === 5, `${step}/5`);
await a.page.screenshot({ path: `${SHOTS}/p3-done.png` });

// 2) Second tab gets its own CRM session.
const b = await openText();
await say(b.page, 'add contact Second Tab');
await b.page.getByText('Shall I save it?').waitFor({ timeout: 20000 });
const aStill = await a.page.locator('.saved').isVisible();
const bSaved = await b.page.locator('.saved').count();
check('Two tabs have independent sessions', aStill && bSaved === 0);

// 3) Cap = 3: the fourth tab is told it's busy.
const c = await openText();
const d = await ctx.newPage();
await d.goto(APP);
await d.getByRole('button', { name: 'Type instead' }).click();
const busy = await d
  .getByText(/demo slots are in use/)
  .first()
  .waitFor({ timeout: 10000 })
  .then(
    () => true,
    () => false,
  );
check('Fourth tab sees a clear busy message (cap 3)', busy);
await d.screenshot({ path: `${SHOTS}/p3-busy.png` });

// 4) Closing a tab frees its slot within 5 s.
await c.page.close();
await d.reload();
const t1 = Date.now();
let freed = false;
while (Date.now() - t1 < 5000 && !freed) {
  const h = (await (await fetch(`${APP}/health`)).json()) as { active: number };
  freed = h.active === 2;
  if (!freed) await new Promise((r) => setTimeout(r, 200));
}
check('Closing a tab frees its context within 5 s', freed, `${Date.now() - t1} ms`);

await browser.close();
const failed = results.filter((r) => !r[1]).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
