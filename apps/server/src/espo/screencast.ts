import { EventEmitter } from 'node:events';
import type { CDPSession, Page } from 'playwright';

export interface ScreencastOptions {
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  everyNthFrame?: number;
}

interface ScreencastFrameEvent {
  data: string; // base64 JPEG
  sessionId: number;
  metadata: { timestamp?: number; deviceWidth: number; deviceHeight: number };
}

export interface Frame {
  jpegBase64: string;
  width: number;
  height: number;
  ts: number;
}

/**
 * Streams the page with CDP Page.startScreencast. Chrome only sends a frame when the page changes,
 * and stops sending if a frame isn't acked, so every frame is acked right away.
 *
 * Events: 'frame' (Frame)
 */
export class Screencast extends EventEmitter {
  private cdp: CDPSession | null = null;
  private running = false;
  private lastFrame: Frame | null = null;

  constructor(
    private readonly page: Page,
    private readonly opts: ScreencastOptions = {},
  ) {
    super();
  }

  get latest(): Frame | null {
    return this.lastFrame;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.cdp.on('Page.screencastFrame', (ev: ScreencastFrameEvent) => {
      // Ack first so Chrome keeps streaming even if a listener is slow.
      this.cdp?.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
      const frame: Frame = {
        jpegBase64: ev.data,
        width: ev.metadata.deviceWidth,
        height: ev.metadata.deviceHeight,
        ts: Date.now(),
      };
      this.lastFrame = frame;
      this.emit('frame', frame);
    });
    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: this.opts.quality ?? 60,
      maxWidth: this.opts.maxWidth ?? 1280,
      maxHeight: this.opts.maxHeight ?? 800,
      everyNthFrame: this.opts.everyNthFrame ?? 1,
    });
    this.running = true;
  }

  async stop(): Promise<void> {
    if (!this.running || !this.cdp) return;
    this.running = false;
    await this.cdp.send('Page.stopScreencast').catch(() => {});
    await this.cdp.detach().catch(() => {});
    this.cdp = null;
  }
}
