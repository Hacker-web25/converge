import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { loadChecklist, saveChecklist } from "../src/persist";
import { MemoryStorage, PROBE_KEY, StorageStore, storageWorks, type StorageLike } from "../src/web/storage-store";
import { FakeStorage } from "./helpers/fake-storage";

describe("StorageStore", () => {
  it("has nothing in it until something is written", () => {
    expect(new StorageStore(new FakeStorage(), "list").read()).toBeUndefined();
  });

  it("gives back what was written, and replaces it on the next write", () => {
    const store = new StorageStore(new FakeStorage(), "list");
    store.write("one");
    expect(store.read()).toBe("one");
    store.write("two");
    expect(store.read()).toBe("two");
  });

  it("keeps empty text apart from no text at all", () => {
    const store = new StorageStore(new FakeStorage(), "list");
    store.write("");
    expect(store.read()).toBe("");
  });

  it("keeps each key apart, and uses the key it was given", () => {
    const storage = new FakeStorage();
    const first = new StorageStore(storage, "first");
    const second = new StorageStore(storage, "second");
    first.write("a");
    second.write("b");
    expect(first.read()).toBe("a");
    expect(second.read()).toBe("b");
    expect([...storage.items.keys()]).toEqual(["first", "second"]);
  });

  it("sees what another store on the same key wrote, as a second tab would", () => {
    const storage = new FakeStorage();
    new StorageStore(storage, "list").write("from the first tab");
    expect(new StorageStore(storage, "list").read()).toBe("from the first tab");
  });

  it("lets a full storage's error through when writing", () => {
    const storage = new FakeStorage();
    storage.quota = 5;
    expect(() => new StorageStore(storage, "list").write("far too long")).toThrow("QuotaExceededError");
  });

  it("lets an error through when reading, such as storage that is switched off", () => {
    const storage = new FakeStorage();
    storage.broken = new Error("SecurityError: storage is disabled");
    expect(() => new StorageStore(storage, "list").read()).toThrow("SecurityError");
  });

  it("works as a copy for saveChecklist and loadChecklist", () => {
    const storage = new FakeStorage();
    const copies = [new StorageStore(storage, "list/0"), new StorageStore(storage, "list/1")];
    const { state } = addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "milk");
    saveChecklist(copies, state);
    const loaded = loadChecklist(copies);
    expect(loaded.outcome).toBe("ok");
    expect(listItems(loaded.state).map((item) => item.text)).toEqual(["milk"]);
  });
});

describe("MemoryStorage", () => {
  it("returns null for a key that was never set, like localStorage", () => {
    expect(new MemoryStorage().getItem("a")).toBeNull();
  });

  it("keeps what was set, and replaces it on a second set", () => {
    const storage = new MemoryStorage();
    storage.setItem("a", "1");
    storage.setItem("a", "2");
    expect(storage.getItem("a")).toBe("2");
  });

  it("forgets a removed key, and does not mind removing one that is not there", () => {
    const storage = new MemoryStorage();
    storage.setItem("a", "1");
    storage.removeItem("a");
    storage.removeItem("never");
    expect(storage.getItem("a")).toBeNull();
  });

  it("keeps an empty string as an empty string, not as nothing", () => {
    const storage = new MemoryStorage();
    storage.setItem("a", "");
    expect(storage.getItem("a")).toBe("");
  });

  it("does not share keys between two storages", () => {
    const one = new MemoryStorage();
    const two = new MemoryStorage();
    one.setItem("a", "1");
    expect(two.getItem("a")).toBeNull();
  });

  it("works as the storage of a store", () => {
    const store = new StorageStore(new MemoryStorage(), "k");
    expect(store.read()).toBeUndefined();
    store.write("text");
    expect(store.read()).toBe("text");
  });
});

describe("checking that a storage works", () => {
  it("says yes for a storage that takes writes, and leaves nothing behind", () => {
    const storage = new FakeStorage();
    expect(storageWorks(storage)).toBe(true);
    expect(storage.items.size).toBe(0);
  });

  it("says no when writes throw", () => {
    const full = new FakeStorage();
    full.quota = 0;
    expect(storageWorks(full)).toBe(false);
    const off = new FakeStorage();
    off.broken = new Error("SecurityError");
    expect(storageWorks(off)).toBe(false);
  });

  it("says no when the write works but taking it away does not", () => {
    const storage: StorageLike = {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => {
        throw new Error("cannot remove");
      },
    };
    expect(storageWorks(storage)).toBe(false);
  });

  it("does not touch a value that was already stored under another key", () => {
    const storage = new FakeStorage();
    storage.setItem("converge:phone:0", "keep me");
    storageWorks(storage);
    expect(storage.getItem("converge:phone:0")).toBe("keep me");
  });

  it("uses the key the page has always used for its probe", () => {
    expect(PROBE_KEY).toBe("converge:probe");
  });
});
