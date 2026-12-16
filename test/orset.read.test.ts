import { describe, expect, it } from "vitest";
import { elements, hasElement, type OrSetState } from "../src/orset";

/** Build a state by hand: `adds` maps tag -> element, `removed` lists tombstoned tags. */
function state(adds: Record<string, string>, removed: string[] = []): OrSetState {
  return { adds: new Map(Object.entries(adds)), removed: new Set(removed) };
}

describe("hasElement", () => {
  it("is false for an element that was never added", () => {
    expect(hasElement(state({ t1: "milk" }), "eggs")).toBe(false);
  });

  it("is true while an add is live", () => {
    expect(hasElement(state({ t1: "milk" }), "milk")).toBe(true);
  });

  it("is false once every add of the element is removed", () => {
    expect(hasElement(state({ t1: "milk", t2: "milk" }, ["t1", "t2"]), "milk")).toBe(false);
  });

  it("is true if even one add of the element is still live", () => {
    expect(hasElement(state({ t1: "milk", t2: "milk" }, ["t1"]), "milk")).toBe(true);
  });
});

describe("elements", () => {
  it("is empty for an empty state", () => {
    expect(elements(state({}))).toEqual([]);
  });

  it("lists each present element once, sorted", () => {
    const s = state({ t1: "milk", t2: "eggs", t3: "milk", t4: "bread" });
    expect(elements(s)).toEqual(["bread", "eggs", "milk"]);
  });

  it("leaves out elements whose adds are all removed", () => {
    const s = state({ t1: "milk", t2: "eggs", t3: "bread" }, ["t2"]);
    expect(elements(s)).toEqual(["bread", "milk"]);
  });

  it("agrees with hasElement", () => {
    const s = state({ t1: "a", t2: "b", t3: "c", t4: "c" }, ["t1", "t3"]);
    for (const name of ["a", "b", "c", "d"]) {
      expect(elements(s).includes(name)).toBe(hasElement(s, name));
    }
  });
});
