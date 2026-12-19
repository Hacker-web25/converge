/**
 * One place that keeps one piece of text: a file, a browser's local storage, a
 * database row. The checklist code only needs these two operations, so any of
 * them can sit behind it.
 *
 * Both operations are synchronous. Browser local storage is, and so is a small
 * file, which keeps the save-then-send order easy to reason about: when `write`
 * returns, the text is stored.
 *
 * `write` may fail by throwing. It may also be cut short by a crash, in which
 * case a later `read` can return part of the new text, or even junk. Callers
 * must not assume a single store is safe against that; see `saveChecklist`.
 */
export interface Store {
  /** The text last written, or undefined if nothing has been written. */
  read(): string | undefined;
  /** Replace the stored text. */
  write(text: string): void;
}

/** A store that keeps its text in memory. Used in tests and as a stand-in when nothing must outlive the page. */
export class MemoryStore implements Store {
  constructor(private text?: string) {}

  read(): string | undefined {
    return this.text;
  }

  write(text: string): void {
    this.text = text;
  }
}
