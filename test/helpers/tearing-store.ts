import type { Store } from "../../src/store";

/** Thrown by a `TearingStore` to stand for the whole program dying in the middle of a write. */
export class Crash extends Error {
  constructor() {
    super("crash during a write");
  }
}

/**
 * How a write that was cut short leaves the stored text:
 *
 * - `truncate`  the old text was cleared first, and only the first `keep`
 *               characters of the new text got in (a file opened for writing)
 * - `overlay`   the first `keep` characters of the new text were written over
 *               the old text, and the rest of the old text is still there
 *               (an overwrite in place)
 */
export type TearMode = "truncate" | "overlay";

/**
 * A store whose next write can be made to stop part way through, the way a
 * crash or a power cut stops a plain, non-atomic write.
 */
export class TearingStore implements Store {
  private text: string | undefined;
  private tear: { keep: number; mode: TearMode } | undefined;

  constructor(initial?: string) {
    this.text = initial;
  }

  /** The next write keeps only `keep` characters of the new text, then crashes. */
  tearNextWrite(keep: number, mode: TearMode): void {
    this.tear = { keep, mode };
  }

  /** Forget a tear that was set but never got used, so a later write is not cut short. */
  disarm(): void {
    this.tear = undefined;
  }

  read(): string | undefined {
    return this.text;
  }

  write(text: string): void {
    if (!this.tear) {
      this.text = text;
      return;
    }
    const { keep, mode } = this.tear;
    this.tear = undefined;
    const old = this.text ?? "";
    this.text = mode === "truncate" ? text.slice(0, keep) : text.slice(0, keep) + old.slice(keep);
    throw new Crash();
  }
}
