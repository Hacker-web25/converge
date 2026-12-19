import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { encodeChecklist } from "../src/codec";
import { FileStore } from "../src/file-store";
import { loadChecklist, saveChecklist } from "../src/persist";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "converge-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("FileStore", () => {
  it("has nothing in it when the file does not exist", () => {
    expect(new FileStore(join(dir, "list.json")).read()).toBeUndefined();
  });

  it("gives back what was written, and replaces it on the next write", () => {
    const store = new FileStore(join(dir, "list.json"));
    store.write("one");
    expect(store.read()).toBe("one");
    store.write("two, which is longer");
    expect(store.read()).toBe("two, which is longer");
    store.write("3");
    expect(store.read()).toBe("3");
  });

  it("keeps empty text, unicode and large text intact", () => {
    const store = new FileStore(join(dir, "list.json"));
    for (const text of ["", "🥛 mjölk ñ 牛奶", "x".repeat(3_000_000)]) {
      store.write(text);
      expect(store.read()).toBe(text);
    }
  });

  it("works in a folder whose name has spaces", () => {
    const folder = join(dir, "my lists");
    mkdirSync(folder);
    const store = new FileStore(join(folder, "shopping list.json"));
    store.write("ok");
    expect(store.read()).toBe("ok");
  });

  it("leaves no temporary file behind after a write", () => {
    const store = new FileStore(join(dir, "list.json"));
    store.write("one");
    store.write("two");
    expect(readdirSync(dir)).toEqual(["list.json"]);
  });

  it("replaces the file as a whole instead of writing into it", () => {
    // A write into the same file keeps its inode. A rename puts a different file there.
    const path = join(dir, "list.json");
    const store = new FileStore(path);
    store.write("one");
    const before = statSync(path).ino;
    store.write("two");
    expect(statSync(path).ino).not.toBe(before);
  });

  it("ignores a temporary file left by an earlier crash, and overwrites it on the next write", () => {
    const path = join(dir, "list.json");
    const store = new FileStore(path);
    store.write("good");
    writeFileSync(`${path}.tmp`, "half of a write that never fin");
    expect(store.read()).toBe("good");
    store.write("newer");
    expect(store.read()).toBe("newer");
    expect(readdirSync(dir)).toEqual(["list.json"]);
  });

  it("throws when the folder does not exist, and creates nothing", () => {
    const store = new FileStore(join(dir, "missing", "list.json"));
    expect(() => store.write("x")).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("fails a write that cannot replace the target, and cleans up its temporary file", () => {
    const path = join(dir, "list.json");
    mkdirSync(path); // a folder where the file should be: the final rename cannot succeed
    const store = new FileStore(path);
    expect(() => store.write("x")).toThrow();
    expect(readdirSync(dir)).toEqual(["list.json"]);
  });

  it("does not hide a read error as an empty store", () => {
    const path = join(dir, "list.json");
    mkdirSync(path); // reading a folder as a file is an error, not a missing file
    expect(() => new FileStore(path).read()).toThrow();
  });

  it("writes exactly the text it was given, with no extra bytes", () => {
    const path = join(dir, "list.json");
    new FileStore(path).write('{"a":1}');
    expect(readFileSync(path, "utf8")).toBe('{"a":1}');
  });
});

describe("FileStore with saveChecklist and loadChecklist", () => {
  function copies() {
    return [new FileStore(join(dir, "list.json")), new FileStore(join(dir, "list.backup.json"))];
  }

  it("saves a checklist to two files and loads it back", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state } = addItem(emptyChecklist(), clock, "milk");
    saveChecklist(copies(), state);
    expect(readdirSync(dir).sort()).toEqual(["list.backup.json", "list.json"]);
    const result = loadChecklist(copies());
    expect(result.outcome).toBe("ok");
    expect(listItems(result.state).map((item) => item.text)).toEqual(["milk"]);
  });

  it("recovers from a file that was damaged on disk", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state } = addItem(emptyChecklist(), clock, "milk");
    saveChecklist(copies(), state);
    const text = encodeChecklist(state);
    writeFileSync(join(dir, "list.json"), text.slice(0, text.length / 2));
    const result = loadChecklist(copies());
    expect(result.outcome).toBe("recovered");
    expect(result.state).toEqual(state);
  });

  it("recovers from a file with bytes that are not valid text", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state } = addItem(emptyChecklist(), clock, "milk");
    saveChecklist(copies(), state);
    writeFileSync(join(dir, "list.json"), Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28]));
    const result = loadChecklist(copies());
    expect(result.outcome).toBe("recovered");
    expect(result.state).toEqual(state);
  });

  it("recovers when one of the files is gone", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state } = addItem(emptyChecklist(), clock, "milk");
    saveChecklist(copies(), state);
    rmSync(join(dir, "list.json"));
    const result = loadChecklist(copies());
    expect(result.outcome).toBe("ok");
    expect(result.state).toEqual(state);
  });
});
