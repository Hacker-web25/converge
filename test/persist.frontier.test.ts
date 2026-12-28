import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { dominates, emptyFrontier, frontierOf, observe, sameFrontier } from "../src/frontier";
import type { Hlc } from "../src/hlc";
import { loadChecklist, saveChecklist } from "../src/persist";
import { MemoryStore } from "../src/store";
import { V1_MILK, V1_TWO_DEVICES } from "./helpers/v1-documents";

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

function listWith(node: string, wall: number, ...texts: string[]): ChecklistState {
  const clock = new HybridClock(node, () => wall);
  let state = emptyChecklist();
  for (const text of texts) state = addItem(state, clock, text).state;
  return state;
}

function read(copy: MemoryStore) {
  const text = copy.read();
  if (text === undefined) throw new Error("nothing stored");
  const result = decodeChecklist(text);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe("saveChecklist with a frontier", () => {
  it("writes the frontier it is given, to every copy, in version 2", () => {
    const state = listWith("phone", 1_000, "milk");
    const frontier = observe(frontierOf(state), stamp("laptop", 9_000, 4));
    const copies = [new MemoryStore(), new MemoryStore()];
    saveChecklist(copies, state, frontier);
    for (const copy of copies) {
      const result = read(copy);
      expect(result.version).toBe(2);
      expect(sameFrontier(result.frontier, frontier)).toBe(true);
    }
  });

  it("writes the frontier of the checklist when it is given none", () => {
    const state = mergeChecklists(listWith("phone", 1_000, "milk"), listWith("laptop", 2_000, "eggs"));
    const copy = new MemoryStore();
    saveChecklist([copy], state);
    expect(sameFrontier(read(copy).frontier, frontierOf(state))).toBe(true);
    expect(copy.read()).toBe(encodeSaved(state, frontierOf(state)));
  });

  it("refuses a frontier that is behind the checklist and writes nothing", () => {
    const state = listWith("phone", 1_000, "milk");
    const copy = new MemoryStore("previous");
    expect(() => saveChecklist([copy], state, emptyFrontier())).toThrow(RangeError);
    expect(copy.read()).toBe("previous");
  });
});

describe("loadChecklist with frontiers", () => {
  it("has an empty frontier when nothing was ever saved", () => {
    const result = loadChecklist([new MemoryStore(), new MemoryStore()]);
    expect(result.outcome).toBe("fresh");
    expect(result.frontier.size).toBe(0);
    expect(result.versions).toEqual([undefined, undefined]);
  });

  it("gives back the frontier that was saved, ahead of the checklist as it was", () => {
    const state = listWith("phone", 1_000, "milk");
    const frontier = observe(frontierOf(state), stamp("phone", 5_000, 0));
    const copy = new MemoryStore();
    saveChecklist([copy], state, frontier);
    const result = loadChecklist([copy]);
    expect(sameFrontier(result.frontier, frontier)).toBe(true);
    expect(canonicalForm(result.state)).toBe(canonicalForm(state));
  });

  it("joins the frontiers of copies that were saved at different times", () => {
    const state = listWith("phone", 1_000, "milk");
    const older = new MemoryStore();
    const newer = new MemoryStore();
    saveChecklist([older], state, observe(frontierOf(state), stamp("laptop", 3_000)));
    saveChecklist([newer], state, observe(frontierOf(state), stamp("tablet", 4_000)));
    const result = loadChecklist([older, newer]);
    expect([...result.frontier.keys()].sort()).toEqual(["laptop", "phone", "tablet"]);
  });

  it("is never behind the checklist it gives back", () => {
    const a = listWith("phone", 1_000, "milk");
    const b = listWith("laptop", 2_000, "eggs");
    const first = new MemoryStore();
    const second = new MemoryStore();
    saveChecklist([first], a);
    saveChecklist([second], b);
    const result = loadChecklist([first, second]);
    expect(dominates(result.frontier, frontierOf(result.state))).toBe(true);
  });

  it("does not take a damaged copy's frontier", () => {
    const state = listWith("phone", 1_000, "milk");
    const good = new MemoryStore();
    saveChecklist([good], state);
    const bad = new MemoryStore();
    saveChecklist([bad], state, observe(frontierOf(state), stamp("laptop", 9_000)));
    bad.write((bad.read() as string).replace("milk", "mink"));
    const result = loadChecklist([good, bad]);
    expect(result.outcome).toBe("recovered");
    expect(result.frontier.has("laptop")).toBe(false);
  });
});

describe("copies saved under version 1", () => {
  it("are read as before, with the frontier of their checklist, and reported as version 1", () => {
    const copy = new MemoryStore(V1_TWO_DEVICES);
    const result = loadChecklist([copy]);
    expect(result.outcome).toBe("ok");
    expect(result.versions).toEqual([1]);
    expect(result.frontier.get("phone")).toEqual(stamp("phone", 2_000, 5));
    expect(result.frontier.get("laptop")).toEqual(stamp("laptop", 2_000, 3));
  });

  it("are not rewritten by loading", () => {
    const copy = new MemoryStore(V1_MILK);
    loadChecklist([copy]);
    expect(copy.read()).toBe(V1_MILK);
  });

  it("are written in version 2 by the next save, every copy at once", () => {
    const first = new MemoryStore(V1_MILK);
    const second = new MemoryStore(V1_MILK);
    const loaded = loadChecklist([first, second]);
    saveChecklist([first, second], loaded.state, loaded.frontier);
    const after = loadChecklist([first, second]);
    expect(after.versions).toEqual([2, 2]);
    expect(canonicalForm(after.state)).toBe(canonicalForm(loaded.state));
    expect(sameFrontier(after.frontier, loaded.frontier)).toBe(true);
  });

  it("can sit beside a version 2 copy, and the checklist and frontier come from both", () => {
    const old = new MemoryStore(V1_MILK);
    const fresh = new MemoryStore();
    const state = mergeChecklists(listWith("phone", 1_000, "milk"), listWith("laptop", 8_000, "eggs"));
    saveChecklist([fresh], state);
    const result = loadChecklist([old, fresh]);
    expect(result.versions).toEqual([1, 2]);
    expect(result.outcome).toBe("ok");
    expect(canonicalForm(result.state)).toBe(canonicalForm(state));
    expect(result.frontier.get("laptop")).toEqual(frontierOf(state).get("laptop"));
  });
});
