/**
 * Phase 4 browser audio pipeline (server must run with AGENT_MODEL=offline):
 * Chrome's fake microphone → AudioWorklet (16 kHz PCM16) → server; server tone "speech" → AudioPlayer;
 * barge-in flush → silence. APP_URL=http://localhost:8080 pnpm --filter @cva/server p4:browser
 */
import { chromium } from 'playwright';
const APP = process.env.APP_URL ?? 'http://localhost:8080';
const out: [string, boolean, string][] = [];
const check = (n: string, ok: boolean, d = '') => (
  out.push([n, ok, d]),
  console.log(`${ok ? '✓' : '✗'} ${n}${d ? ` (${d})` : ''}`)
);

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${APP}/?debug=1`);
await page.getByRole('button', { name: 'Start talking' }).click();
await page.locator('.presence__label', { hasText: 'Listening' }).waitFor({ timeout: 15000 });
check('Voice session starts: mic allowed, state Listening', true);

const hz = await page
  .locator('[data-testid=metrics] div', { hasText: 'audio_in_hz' })
  .locator('dd')
  .innerText({ timeout: 8000 })
  .catch(() => '');
const median = Number(/median (\d+)/.exec(hz)?.[1] ?? 0);
check(
  'Mic reaches the server as 16 kHz PCM (worklet resampling)',
  Math.abs(median - 16000) < 800,
  `${median} samples/s`,
);

await page.locator('#say').fill('add contact Voice Test');
await page.getByRole('button', { name: 'Send' }).click();
const spoke = await page
  .locator('.presence__label', { hasText: 'Speaking' })
  .waitFor({ timeout: 10000 })
  .then(
    () => true,
    () => false,
  );
check('Agent audio plays through the player (state Speaking)', spoke);

// Barge-in while speaking: send new input, time until the player is silent.
await page.locator('.presence__label', { hasText: 'Speaking' }).waitFor({ timeout: 15000 });
const t0 = Date.now();
await page.locator('#say').fill('cancel');
await page.getByRole('button', { name: 'Send' }).click();
await page
  .waitForFunction(() => document.querySelector('.presence__label')?.textContent !== 'Speaking', undefined, {
    timeout: 3000,
    polling: 10,
  })
  .catch(() => {});
const ms = Date.now() - t0;
check('Barge-in → silence', ms <= 200, `${ms} ms from new input to silent (includes the round trip)`);
await page.getByText('Cancelled. Nothing was saved.').first().waitFor({ timeout: 10000 });
check('New input after barge-in is handled (cancel)', true);
check('No page errors', errors.length === 0, errors.join('; '));
await page.screenshot({ path: `${process.env.SHOTS_DIR ?? '.'}/p4-voice.png` });
await browser.close();
const failed = out.filter((r) => !r[1]).length;
console.log(`\n${out.length - failed}/${out.length} passed`);
process.exit(failed ? 1 : 0);
