/**
 * Phase 2 text harness: chat with the agent in the terminal while it drives a (headed by default) browser.
 * Same tools, state machine and prompt as the voice agent, but a normal text Gemini model.
 *
 *   pnpm harness                     # needs GEMINI_API_KEY in .env
 *   HEADLESS=true pnpm harness
 *
 * Commands: /state  /log  /reset  /quit
 */
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { config } from '../src/config.js';
import { EspoDriver } from '../src/espo/EspoDriver.js';
import { launchBrowser, newVisitorContext } from '../src/espo/launch.js';
import { GeminiChatModel, TextAgent } from '../src/agent/TextAgent.js';
import { ToolRouter } from '../src/agent/tools.js';
import { SessionLogger } from '../src/log/SessionLogger.js';

async function main() {
  if (!config.geminiApiKey) throw new Error('Set GEMINI_API_KEY in .env');
  const headless = process.env.HEADLESS === 'true';
  const browser = await launchBrowser(headless);
  const context = await newVisitorContext(browser);
  const driver = await EspoDriver.create(context, {
    baseUrl: config.espoUrl,
    username: config.espoUser,
    password: config.espoPass,
  });
  const session = `harness-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const logger = new SessionLogger(session);
  const router = new ToolRouter(driver, logger, {
    onAction: (e) => console.log(`  ${e.ok ? '✓' : '✗'} [${e.tool}] ${e.summary} (${e.durationMs} ms)`),
    onState: (s) => console.log(`  · state → ${s}`),
  });
  const agent = new TextAgent(
    new GeminiChatModel(config.geminiApiKey, config.geminiTextModel),
    router,
    logger,
  );

  console.log(`Logging in to ${config.espoUrl}…`);
  const login = await driver.login();
  if (!login.ok) throw new Error(`login failed: ${login.error}`);
  console.log(`Ready. Log: ${logger.path}\nTry: "add contact Maria Santos, maria@acme.com"\n`);

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    for (;;) {
      const line = (await rl.question('you> ')).trim();
      if (!line) continue;
      if (line === '/quit') break;
      if (line === '/state') {
        console.log(router.contextSummary());
        continue;
      }
      if (line === '/log') {
        for (const a of router.actions.forModel(50))
          console.log(`  ${a.step}. ${a.ok ? '✓' : '✗'} ${a.what}`);
        continue;
      }
      if (line === '/reset') {
        await router.reset();
        agent.reset();
        console.log('  (reset)');
        continue;
      }
      const t0 = Date.now();
      const reply = await agent.send(line);
      console.log(`agent> ${reply}   (${Date.now() - t0} ms)\n`);
    }
  } finally {
    rl.close();
    await logger.close();
    await driver.close();
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
