import { chromium, type Browser, type BrowserContext } from 'playwright';
import { config } from '../config.js';

export async function launchBrowser(headless = config.headless): Promise<Browser> {
  return chromium.launch({
    headless,
    // Optional: use an installed Chrome instead of Playwright's bundled Chromium.
    executablePath: process.env.CHROME_PATH || undefined,
    // Docker's default /dev/shm is tiny; without this Chromium crashes under load.
    args: ['--disable-dev-shm-usage'],
  });
}

/** One isolated context per visitor: own cookies/session, desktop-sized so Espo keeps its desktop layout. */
export async function newVisitorContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    viewport: config.viewport,
    deviceScaleFactor: 1,
    locale: 'en-US',
  });
}
