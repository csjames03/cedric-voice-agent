/**
 * M0: log in, create "Test M0 <timestamp>", verify it (record view + API), print the id.
 *
 *   pnpm m0              # one run
 *   pnpm m0 -- --runs 10 # Phase 1 criterion: 10 in a row, no flakes
 *   HEADLESS=false pnpm m0   # watch it (and the highlights)
 */
import { config } from '../src/config.js';
import { EspoDriver } from '../src/espo/EspoDriver.js';
import { launchBrowser, newVisitorContext } from '../src/espo/launch.js';

const runsArg = process.argv.indexOf('--runs');
const runs = runsArg > -1 ? Number(process.argv[runsArg + 1] ?? 1) : 1;

async function once(driver: EspoDriver, n: number): Promise<boolean> {
  const t0 = Date.now();
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const input = {
    firstName: 'Test',
    lastName: `M0 ${stamp}-${n}`,
    email: `m0.${stamp}.${n}@example.com`,
    phone: '+1 555 0100',
  };

  const open = await driver.openCreateContact();
  if (!open.ok) return fail('openCreateContact', open);

  const fields = await driver.setFields(input);
  const bad = fields.filter((f) => !f.ok);
  if (bad.length) return fail('setFields', bad);

  const acc = await driver.setAccount('AFP Supply');
  if (acc.status !== 'selected') return fail('setAccount', acc);

  const saved = await driver.save();
  if (!saved.ok) return fail('save', saved);

  const v = await driver.verifyRecord(saved.id, { ...input, account: 'AFP Supply' });
  if (!v.match) return fail('verifyRecord', v);

  console.log(`✓ run ${n}: ${v.api?.name} → ${saved.id}  (${Date.now() - t0} ms)\n  ${saved.url}`);
  return true;

  function fail(step: string, detail: unknown) {
    console.error(`✗ run ${n} failed at ${step}:`, JSON.stringify(detail, null, 2));
    return false;
  }
}

async function main() {
  const browser = await launchBrowser();
  const context = await newVisitorContext(browser);
  const driver = await EspoDriver.create(context, {
    baseUrl: config.espoUrl,
    username: config.espoUser,
    password: config.espoPass,
  });
  let passed = 0;
  try {
    const login = await driver.login();
    if (!login.ok) throw new Error(`login failed: ${login.error}`);
    for (let i = 1; i <= runs; i++) {
      if (await once(driver, i)) passed++;
      else break; // "N in a row": stop at the first failure
    }
  } finally {
    await driver.close();
    await browser.close();
  }
  console.log(`\n${passed}/${runs} passed`);
  process.exit(passed === runs ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
