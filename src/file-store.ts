// Node only. This is the one file in `src` that uses Node's own modules, so it
// is deliberately not exported from `index.ts`: code that runs in a browser can
// import the rest of the package without pulling Node in.
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Store } from "./store";

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

/**
 * Flush a directory's entries to disk, so a rename in it survives a power cut.
 * Not every system lets a program open a directory, so a failure here is ignored:
 * the file itself has already been flushed and renamed.
 */
function syncDirectory(path: string): void {
  try {
    const fd = openSync(path, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Best effort only.
  }
}

/**
 * A store that keeps its text in one file.
 *
 * A write never touches the file itself. It writes a temporary file next to it
 * (`<path>.tmp`), flushes that to disk, and then renames it over the real one.
 * A rename replaces a file in a single step, so a crash leaves either the old
 * file or the new one, never half of each. A temporary file left behind by a
 * crash is ignored when reading and overwritten by the next write.
 *
 * One writer per path: two programs writing the same file at once would share
 * the temporary file.
 */
export class FileStore implements Store {
  constructor(private readonly path: string) {}

  /** The file's text, or undefined if there is no such file. Other failures (such as no permission) are thrown. */
  read(): string | undefined {
    try {
      return readFileSync(this.path, "utf8");
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  write(text: string): void {
    const temp = `${this.path}.tmp`;
    try {
      const fd = openSync(temp, "w");
      try {
        writeFileSync(fd, text, "utf8"); // loops until every byte is written
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    syncDirectory(dirname(this.path));
  }
}
