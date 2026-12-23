import { describe, expect, it } from "vitest";
import { itemCount } from "../src/bundles";
import { decodeChecklist, emptyChecklist, encodeChecklist, mergeChecklists, removeItem, setDone, setText } from "../src/index";
import { digestOf } from "../src/digest";
import { splitState } from "../src/pieces";
import { listOf } from "./helpers/lists";

function mergedAll(pieces: ReturnType<typeof splitState>) {
  return pieces.reduce(mergeChecklists, emptyChecklist());
}

describe("splitState", () => {
  it("makes no pieces from a checklist with no items", () => {
    expect(splitState(emptyChecklist(), 10)).toEqual([]);
  });

  it("keeps a short checklist in one piece", () => {
    const { state } = listOf(7);
    const pieces = splitState(state, 10);
    expect(pieces).toHaveLength(1);
    expect(digestOf(pieces[0]!)).toBe(digestOf(state));
  });

  it("fills each piece but the last, and keeps what is left over for the last", () => {
    const { state } = listOf(25);
    expect(splitState(state, 10).map(itemCount)).toEqual([10, 10, 5]);
    expect(splitState(state, 25).map(itemCount)).toEqual([25]);
    expect(splitState(state, 1).map(itemCount)).toEqual(Array(25).fill(1));
  });

  it("puts every item in exactly one piece", () => {
    const { state, ids } = listOf(53);
    const seen = splitState(state, 8).flatMap((piece) => [...piece.fields.keys()]);
    expect(seen.sort()).toEqual([...ids].sort());
  });

  it("gives back the checklist when the pieces are merged, in any order", () => {
    const { state } = listOf(40);
    const pieces = splitState(state, 6);
    expect(digestOf(mergedAll(pieces))).toBe(digestOf(state));
    expect(digestOf(mergedAll([...pieces].reverse()))).toBe(digestOf(state));
    expect(digestOf(mergedAll([...pieces, ...pieces]))).toBe(digestOf(state));
  });

  it("carries removals, edits and ticks with their items", () => {
    const { state: made, ids, clock } = listOf(30);
    let state = made;
    state = removeItem(state, ids[3]!);
    state = setText(state, clock, ids[4]!, "changed");
    state = setDone(state, clock, ids[5]!, true);
    const pieces = splitState(state, 7);
    expect(digestOf(mergedAll(pieces))).toBe(digestOf(state));
  });

  it("makes pieces that can be sent and read back like any checklist", () => {
    const { state } = listOf(30);
    for (const piece of splitState(state, 9)) {
      const read = decodeChecklist(encodeChecklist(piece));
      expect(read.ok).toBe(true);
    }
  });

  it("cuts the same checklist the same way every time, whatever order it was made in", () => {
    const { state } = listOf(30);
    const again = {
      items: { adds: new Map([...state.items.adds].reverse()), removed: new Set([...state.items.removed].reverse()) },
      fields: new Map([...state.fields].reverse()),
    };
    expect(splitState(again, 8).map(digestOf)).toEqual(splitState(state, 8).map(digestOf));
  });

  it("refuses a size that is not a whole number of at least one item", () => {
    const { state } = listOf(3);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => splitState(state, bad), String(bad)).toThrow(RangeError);
    }
  });

  it("cuts a checklist made from two devices' items like any other", () => {
    const both = mergeChecklists(listOf(5, "a").state, listOf(5, "b", 2_000).state);
    expect(itemCount(both)).toBe(10);
    expect(digestOf(mergedAll(splitState(both, 4)))).toBe(digestOf(both));
  });
});
