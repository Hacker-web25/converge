import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { loadChecklist, saveChecklist } from "../src/persist";
import { StorageStore } from "../src/web/storage-store";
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
