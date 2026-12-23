//! Lines out of a stream's chunks, with a limit on how long one may get: a
//! longer one is reported and skipped, so a writer that never ends its line
//! costs no more memory than the limit and the chunk at hand.

const newline = 10;

export class LineSplitter {
  /** The line in progress, a copy: Bun may use a socket's buffer again. One
   * buffer that grows, not a list of chunks: many tiny ones would cost far
   * more than their bytes. */
  private buf = new Uint8Array(0);
  /** How much of `buf` the line takes so far. */
  private used = 0;
  /** The line in progress is over the limit: dropped up to its newline. */
  private skipping = false;
  private readonly decoder = new TextDecoder();
  /** `max`: the longest line taken, in bytes, its newline aside. */
  constructor(private readonly max: number) {}
  /** How many bytes are held for the line in progress, at most the limit. */
  get held(): number {
    return this.buf.length;
  }
  /** The lines `chunk` completes, in order, without their newlines. null
   * stands for a line over the limit, once and as soon as it passes it. */
  push(chunk: Uint8Array): (string | null)[] {
    const out: (string | null)[] = [];
    for (let from = 0; ; ) {
      const at = chunk.indexOf(newline, from),
        part = chunk.subarray(from, at < 0 ? chunk.length : at);
      if (!this.skipping && this.used + part.length > this.max) {
        out.push(null);
        this.drop();
        this.skipping = true;
      }
      if (!this.skipping) this.add(part);
      if (at < 0) return out;
      if (!this.skipping) out.push(this.take());
      this.skipping = false;
      from = at + 1;
    }
  }
  /** The last line, when the stream ended without its newline; null when
   * there is none, or it was over the limit. */
  end(): string | null {
    return this.used ? this.take() : null;
  }
  /** Adds `part`, which fits the limit, to the line in progress. */
  private add(part: Uint8Array): void {
    const need = this.used + part.length;
    if (need > this.buf.length) {
      const grown = new Uint8Array(Math.min(this.max, Math.max(need, 2 * this.buf.length, 256)));
      grown.set(this.buf.subarray(0, this.used));
      this.buf = grown;
    }
    this.buf.set(part, this.used);
    this.used = need;
  }
  /** What is held, as text, held no longer. Decoded whole, so a character
   * split across chunks stays one. */
  private take(): string {
    const text = this.decoder.decode(this.buf.subarray(0, this.used));
    this.drop();
    return text;
  }
  private drop(): void {
    this.buf = new Uint8Array(0);
    this.used = 0;
  }
}
