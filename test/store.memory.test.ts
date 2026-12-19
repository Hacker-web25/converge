import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/store";

describe("MemoryStore", () => {
  it("has nothing in it to begin with", () => {
    expect(new MemoryStore().read()).toBeUndefined();
  });

  it("can start with some text", () => {
    expect(new MemoryStore("hello").read()).toBe("hello");
  });

  it("gives back what was last written", () => {
    const store = new MemoryStore();
    store.write("one");
    expect(store.read()).toBe("one");
    store.write("two");
    expect(store.read()).toBe("two");
  });

  it("tells an empty text apart from nothing written", () => {
    const store = new MemoryStore();
    store.write("");
    expect(store.read()).toBe("");
  });

  it("keeps separate stores separate", () => {
    const a = new MemoryStore();
    const b = new MemoryStore();
    a.write("only in a");
    expect(b.read()).toBeUndefined();
  });
});
