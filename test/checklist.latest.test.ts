import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  latestStamp,
  mergeChecklists,
  removeItem,
  setDone,
  setText,
} from "../src/checklist";
import { HybridClock } from "../src/clock";
import { compareHlc } from "../src/hlc";

describe("latestStamp", () => {
  it("is undefined for an empty checklist", () => {
    expect(latestStamp(emptyChecklist())).toBeUndefined();
  });

  it("covers the stamps of a freshly added item", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state } = addItem(emptyChecklist(), clock, "milk");
    const latest = latestStamp(state);
    expect(latest?.node).toBe("phone");
    expect(latest?.wall).toBe(1_000);
  });

  it("moves forward when a field is edited", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state, id } = addItem(emptyChecklist(), clock, "milk");
    const before = latestStamp(state);
    const edited = setText(state, clock, id, "oat milk");
    const after = latestStamp(edited);
    if (!before || !after) throw new Error("expected stamps");
    expect(compareHlc(after, before)).toBeGreaterThan(0);
  });

  it("sees the done register as well as the text register", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state, id } = addItem(emptyChecklist(), clock, "milk");
    const ticked = setDone(state, new HybridClock("laptop", () => 8_000), id, true);
    expect(latestStamp(ticked)?.wall).toBe(8_000);
  });

  it("is the largest stamp when several devices have written", () => {
    const base = addItem(emptyChecklist(), new HybridClock("a", () => 1_000), "milk");
    const withLate = setText(base.state, new HybridClock("b", () => 9_000), base.id, "x");
    const withEarly = setText(base.state, new HybridClock("c", () => 2_000), base.id, "y");
    expect(latestStamp(mergeChecklists(withEarly, withLate))?.wall).toBe(9_000);
  });

  it("does not forget the stamp of an item that was removed", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state, id } = addItem(emptyChecklist(), clock, "milk");
    const removed = removeItem(state, id);
    expect(latestStamp(removed)).toEqual(latestStamp(state));
  });

  it("is the same for a merge in either order", () => {
    const left = addItem(emptyChecklist(), new HybridClock("a", () => 3_000), "milk").state;
    const right = addItem(emptyChecklist(), new HybridClock("b", () => 4_000), "eggs").state;
    expect(latestStamp(mergeChecklists(left, right))).toEqual(
      latestStamp(mergeChecklists(right, left)),
    );
  });
});
