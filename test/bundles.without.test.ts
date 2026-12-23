import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  mergeChecklists,
  removeItem,
  restoreItem,
  setDone,
  setText,
} from "../src/index";
import { digestOf } from "../src/digest";
import { itemCount, withoutKnown } from "../src/bundles";
import { fixedClock, listOf } from "./helpers/lists";

describe("withoutKnown", () => {
  it("is empty when the other side has exactly the same checklist", () => {
    const { state } = listOf(5);
    expect(itemCount(withoutKnown(state, state))).toBe(0);
    const same = mergeChecklists(state, emptyChecklist());
    expect(itemCount(withoutKnown(state, same))).toBe(0);
  });

  it("is everything when the other side has nothing", () => {
    const { state } = listOf(5);
    expect(digestOf(withoutKnown(state, emptyChecklist()))).toBe(digestOf(state));
  });

  it("is empty when the other side has more than this one", () => {
    const { state } = listOf(3);
    const bigger = addItem(state, fixedClock("a", 2_000), "extra").state;
    expect(itemCount(withoutKnown(state, bigger))).toBe(0);
  });

  it("holds only the items the other side has never heard of", () => {
    const { state, ids } = listOf(6);
    const theirs = mergeChecklists(emptyChecklist(), state);
    const mine = addItem(addItem(state, fixedClock("a", 2_000), "x").state, fixedClock("a", 3_000), "y");
    const part = withoutKnown(mine.state, theirs);
    expect(itemCount(part)).toBe(2);
    expect(part.fields.has(mine.id)).toBe(true);
    for (const id of ids) expect(part.fields.has(id)).toBe(false);
  });

  it("holds an item again when only its text differs", () => {
    const { state, ids } = listOf(4);
    const mine = setText(state, fixedClock("a", 2_000), ids[2] as string, "new text");
    const part = withoutKnown(mine, state);
    expect([...part.fields.keys()]).toEqual([ids[2]]);
  });

  it("holds an item again when only its done flag differs", () => {
    const { state, ids } = listOf(4);
    const mine = setDone(state, fixedClock("a", 2_000), ids[1] as string, true);
    expect([...withoutKnown(mine, state).fields.keys()]).toEqual([ids[1]]);
  });

  it("holds an item again when it was removed here and not there", () => {
    const { state, ids } = listOf(4);
    const mine = removeItem(state, ids[0] as string);
    const part = withoutKnown(mine, state);
    expect([...part.fields.keys()]).toEqual([ids[0]]);
    expect(part.items.removed.size).toBe(1);
  });

  it("holds an item again when it was restored here and not there", () => {
    const { state, ids } = listOf(2);
    const removed = removeItem(state, ids[0] as string);
    const mine = restoreItem(removed, fixedClock("a", 2_000), ids[0] as string);
    expect([...withoutKnown(mine, removed).fields.keys()]).toEqual([ids[0]]);
  });

  it("holds an item whose registers are older on the other side, so they get the newer ones", () => {
    const { state, ids } = listOf(1);
    const mine = setText(state, fixedClock("a", 9_000), ids[0] as string, "newer");
    const theirs = mergeChecklists(state, emptyChecklist());
    const merged = mergeChecklists(theirs, withoutKnown(mine, theirs));
    expect(merged.fields.get(ids[0] as string)?.text.value).toBe("newer");
  });

  it("gives the other side the same checklist as sending it everything", () => {
    const { state: base, ids } = listOf(10);
    const theirs = setText(removeItem(base, ids[1] as string), fixedClock("b", 5_000), ids[2] as string, "theirs");
    const mine = setDone(setText(base, fixedClock("a", 6_000), ids[3] as string, "mine"), fixedClock("a", 7_000), ids[4] as string, true);
    const allOfIt = mergeChecklists(theirs, mine);
    const justTheDifference = mergeChecklists(theirs, withoutKnown(mine, theirs));
    expect(digestOf(justTheDifference)).toBe(digestOf(allOfIt));
    expect(itemCount(withoutKnown(mine, theirs))).toBeLessThan(itemCount(mine));
  });

  it("does not change either checklist", () => {
    const { state, ids } = listOf(3);
    const mine = setText(state, fixedClock("a", 2_000), ids[0] as string, "x");
    const [a, b] = [digestOf(mine), digestOf(state)];
    withoutKnown(mine, state);
    expect([digestOf(mine), digestOf(state)]).toEqual([a, b]);
  });
});
