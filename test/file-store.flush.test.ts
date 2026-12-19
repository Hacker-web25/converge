import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileStore } from "../src/file-store";

// A crash-safe write is a matter of order: the new file must be on the disk
// before it replaces the old one, and the folder must be flushed after the
// replacement. A test that only reads the file back cannot see any of that, so
// this one watches the calls that matter.
const spy = vi.hoisted(() => ({
  events: [] as string[],
  names: new Map<number, string>(),
  failDirectoryFlush: false,
  directory: "",
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...args);
      spy.names.set(fd, String(args[0]));
      return fd;
    },
    fsyncSync: (fd: number) => {
      const path = spy.names.get(fd) ?? "?";
      spy.events.push(`flush ${path === spy.directory ? "the folder" : basename(path)}`);
      if (path === spy.directory && spy.failDirectoryFlush) throw new Error("cannot flush a folder here");
      return actual.fsyncSync(fd);
    },
    renameSync: (from: string, to: string) => {
      spy.events.push(`rename ${basename(from)} to ${basename(to)}`);
      return actual.renameSync(from, to);
    },
  };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "converge-flush-"));
  spy.directory = dir;
  spy.events.length = 0;
  spy.names.clear();
  spy.failDirectoryFlush = false;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("FileStore: what reaches the disk, and when", () => {
  it("flushes the new file, then renames it into place, then flushes the folder", () => {
    new FileStore(join(dir, "list.json")).write("hello");
    expect(spy.events).toEqual([
      "flush list.json.tmp",
      "rename list.json.tmp to list.json",
      "flush the folder",
    ]);
  });

  it("does the same on every write, including a replacement", () => {
    const store = new FileStore(join(dir, "list.json"));
    store.write("one");
    spy.events.length = 0;
    store.write("two");
    expect(spy.events).toEqual([
      "flush list.json.tmp",
      "rename list.json.tmp to list.json",
      "flush the folder",
    ]);
  });

  it("still succeeds when the folder cannot be flushed, as on systems that do not allow it", () => {
    spy.failDirectoryFlush = true;
    const store = new FileStore(join(dir, "list.json"));
    expect(() => store.write("hello")).not.toThrow();
    expect(store.read()).toBe("hello");
  });
});
