/** "audio/pcm;rate=24000" → 24000 (undefined if no rate given). */
export function parsePcmRate(mimeType: string): number | undefined {
  const m = /rate=(\d+)/.exec(mimeType);
  return m ? Number(m[1]) : undefined;
}

/** PCM16 chunks must be an even number of bytes. */
export function isValidPcm16(buf: Buffer): boolean {
  return buf.byteLength > 0 && buf.byteLength % 2 === 0;
}
