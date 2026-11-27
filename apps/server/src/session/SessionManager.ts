import type { Browser, BrowserContext } from 'playwright';
import { config } from '../config.js';
import { EspoDriver } from '../espo/EspoDriver.js';
import { launchBrowser, newVisitorContext } from '../espo/launch.js';

export interface Lease {
  id: string;
  context: BrowserContext;
  driver: EspoDriver;
  release: () => Promise<void>;
}

export type AcquireResult =
  { ok: true; lease: Lease } | { ok: false; reason: 'busy' | 'rate_limited' | 'error'; message: string };

/**
 * One shared Chromium; one isolated context per visitor (own cookies, own CRM login).
 * Caps concurrent sessions, rate-limits per IP, and keeps one context pre-warmed (already logged in)
 * so the next visitor sees the CRM in well under 2 s.
 */
export class SessionManager {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private active = new Map<string, Lease>();
  private warm: Promise<EspoDriver | null> | null = null;
  private ipStarts = new Map<string, number[]>();
  private seq = 0;

  get activeCount(): number {
    return this.active.size;
  }

  async init(): Promise<void> {
    await this.getBrowser();
    this.prewarm();
  }

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    if (!this.launching) {
      this.launching = launchBrowser().then((b) => {
        this.browser = b;
        this.launching = null;
        b.on('disconnected', () => {
          console.error('[sessions] browser disconnected');
          this.browser = null;
          this.warm = null;
        });
        return b;
      });
    }
    return this.launching;
  }

  /** Keeps one logged-in driver ready. Failures are fine: acquire() falls back to a fresh one. */
  private prewarm(): void {
    if (this.warm || this.active.size >= config.maxSessions) return;
    this.warm = (async () => {
      try {
        const driver = await this.newDriver();
        const login = await driver.login();
        if (!login.ok) {
          await driver.context.close().catch(() => {});
          return null;
        }
        return driver;
      } catch (e) {
        console.error('[sessions] prewarm failed', e);
        return null;
      }
    })();
  }

  private async newDriver(): Promise<EspoDriver> {
    const browser = await this.getBrowser();
    const context = await newVisitorContext(browser);
    return EspoDriver.create(context, {
      baseUrl: config.espoUrl,
      username: config.espoUser,
      password: config.espoPass,
    });
  }

  private rateLimited(ip: string): boolean {
    const now = Date.now();
    const recent = (this.ipStarts.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
    this.ipStarts.set(ip, recent);
    if (recent.length >= config.sessionsPerIpPer10Min) return true;
    recent.push(now);
    return false;
  }

  async acquire(ip: string): Promise<AcquireResult> {
    if (this.active.size >= config.maxSessions) {
      return {
        ok: false,
        reason: 'busy',
        message: `All ${config.maxSessions} demo slots are in use. Please try again in a few minutes.`,
      };
    }
    if (this.rateLimited(ip)) {
      return {
        ok: false,
        reason: 'rate_limited',
        message: 'Too many sessions from your network. Please wait a few minutes.',
      };
    }
    const id = `s${Date.now().toString(36)}${(++this.seq).toString(36)}`;
    // Reserve the slot before any await, so concurrent starts can't exceed the cap.
    const placeholder = {} as Lease;
    this.active.set(id, placeholder);
    try {
      let driver = this.warm ? await this.warm : null;
      this.warm = null;
      if (!driver || !driver.context.browser()?.isConnected()) {
        driver = await this.newDriver();
        const login = await driver.login();
        if (!login.ok) throw new Error(`CRM login failed: ${login.error}`);
      }
      const d = driver;
      const lease: Lease = {
        id,
        context: d.context,
        driver: d,
        release: async () => {
          if (!this.active.has(id)) return;
          this.active.delete(id);
          await d.close().catch(() => {});
          await d.context.close().catch(() => {});
          console.log(`[sessions] released ${id} (active: ${this.active.size})`);
          this.prewarm();
        },
      };
      this.active.set(id, lease);
      console.log(`[sessions] acquired ${id} for ${ip} (active: ${this.active.size})`);
      this.prewarm();
      return { ok: true, lease };
    } catch (e) {
      this.active.delete(id);
      this.prewarm();
      return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  }

  /** For /health: is the browser alive? */
  async healthy(): Promise<{ ok: boolean; browser: boolean; active: number; max: number; warm: boolean }> {
    const browser = !!this.browser?.isConnected();
    return { ok: browser, browser, active: this.active.size, max: config.maxSessions, warm: !!this.warm };
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.active.values()].map((l) => l.release?.()));
    const w = this.warm ? await this.warm : null;
    await w?.context.close().catch(() => {});
    await this.browser?.close().catch(() => {});
  }
}
