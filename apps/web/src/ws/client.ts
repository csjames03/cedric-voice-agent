import { BinaryKind, encodeBinary, type ClientMessage, type ServerMessage } from '@cva/shared';

export interface SocketHandlers {
  onMessage: (m: ServerMessage) => void;
  onFrame: (jpeg: Blob) => void;
  onAudio: (pcm: ArrayBuffer) => void;
  onClose: (reason: string) => void;
}

/** Typed wrapper around the session WebSocket (see packages/shared/src/protocol.ts). */
export class CrmSocket {
  private ws: WebSocket;
  private opened: Promise<void>;

  constructor(private readonly h: SocketHandlers) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws.binaryType = 'arraybuffer';
    this.opened = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('Could not connect to the server'));
    });
    this.ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          this.h.onMessage(JSON.parse(e.data) as ServerMessage);
        } catch {
          /* ignore malformed */
        }
        return;
      }
      const bytes = new Uint8Array(e.data as ArrayBuffer);
      const kind = bytes[0];
      const payload = (e.data as ArrayBuffer).slice(1);
      if (kind === BinaryKind.Frame) this.h.onFrame(new Blob([payload], { type: 'image/jpeg' }));
      else if (kind === BinaryKind.AudioOut) this.h.onAudio(payload);
    };
    this.ws.onclose = (e) => this.h.onClose(e.reason || 'connection closed');
  }

  ready(): Promise<void> {
    return this.opened;
  }

  send(m: ClientMessage): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  sendAudio(pcm: ArrayBuffer): void {
    // Don't queue audio behind a slow connection: stale speech is worse than dropped speech.
    if (this.ws.readyState === WebSocket.OPEN && this.ws.bufferedAmount < 256_000) {
      this.ws.send(encodeBinary(BinaryKind.AudioIn, new Uint8Array(pcm)));
    }
  }

  close(): void {
    this.ws.close();
  }
}
