import { describe, expect, it } from "vitest";
import { addItem, decodeChecklist, emptyChecklist, encodeChecklist, mergeChecklists, removeItem, restoreItem, setDone, setText } from "../src/index";
import { bundleLines, itemCount } from "../src/bundles";
import { fixedClock, listOf } from "./helpers/lists";

describe("bundleLines", () => {
  it("has no lines for an empty checklist", () => {
    expect(bundleLines(emptyChecklist()).size).toBe(0);
    expect(itemCount(emptyChecklist())).toBe(0);
  });

  it("has one line per item, named by the item's id", () => {
    const { state, ids } = listOf(3);
    expect([...bundleLines(state).keys()].sort()).toEqual([...ids].sort());
    expect(itemCount(state)).toBe(3);
  });

  it("is the same for equal states however they were put together", () => {
    const a = addItem(emptyChecklist(), fixedClock("a"), "milk").state;
    const b = addItem(emptyChecklist(), fixedClock("b"), "eggs").state;
    const one = bundleLines(mergeChecklists(a, b));
    const other = bundleLines(mergeChecklists(b, a));
    expect([...one].sort()).toEqual([...other].sort());
  });

  it("changes for an item when its text changes, and for no other item", () => {
    const { state, ids } = listOf(3);
    const next = setText(state, fixedClock("a", 2_000), ids[1] as string, "changed");
    const before = bundleLines(state);
    const after = bundleLines(next);
    expect(after.get(ids[0] as string)).toBe(before.get(ids[0] as string));
    expect(after.get(ids[2] as string)).toBe(before.get(ids[2] as string));
    expect(after.get(ids[1] as string)).not.toBe(before.get(ids[1] as string));
  });

  it("changes for an item when only its done flag changes", () => {
    const { state, ids } = listOf(1);
    const next = setDone(state, fixedClock("a", 2_000), ids[0] as string, true);
    expect(bundleLines(next).get(ids[0] as string)).not.toBe(bundleLines(state).get(ids[0] as string));
  });

  it("changes when an item is removed, and again when it is restored", () => {
    const { state, ids } = listOf(1);
    const id = ids[0] as string;
    const removed = removeItem(state, id);
    const restored = restoreItem(removed, fixedClock("a", 2_000), id);
    const lines = [state, removed, restored].map((s) => bundleLines(s).get(id));
    expect(new Set(lines).size).toBe(3);
  });

  it("keeps a removed item's line, so the removal is part of what is compared", () => {
    const { state, ids } = listOf(2);
    const removed = removeItem(state, ids[0] as string);
    expect(itemCount(removed)).toBe(2);
    expect(bundleLines(removed).get(ids[0] as string)).toContain(ids[0] as string);
  });

  it("tells apart two texts that would run together if they were only joined", () => {
    const clock = fixedClock("a");
    const left = addItem(emptyChecklist(), clock, 'a","b').state;
    const right = addItem(emptyChecklist(), fixedClock("a"), "a").state;
    const [leftLine] = [...bundleLines(left).values()];
    const [rightLine] = [...bundleLines(right).values()];
    expect(leftLine).not.toBe(rightLine);
    expect(JSON.parse(leftLine as string)).toHaveLength(4);
  });

  it("is worked out once for a state", () => {
    const { state } = listOf(5);
    expect(bundleLines(state)).toBe(bundleLines(state));
  });

  it("counts an item once however many times it has been added", () => {
    const { state, ids } = listOf(1);
    const id = ids[0] as string;
    const again = restoreItem(restoreItem(state, fixedClock("a", 2_000), id), fixedClock("a", 3_000), id);
    expect(state.items.adds.size).toBe(1);
    expect(again.items.adds.size).toBe(3);
    expect(itemCount(again)).toBe(1);
  });

  it("changes for an item when a register is written again with the value it already had", () => {
    // Both devices show the same text, but not the same stamp, and a device that holds
    // the older stamp lacks something. The digest of the whole list shows it, so the line must too.
    const { state, ids } = listOf(1);
    const id = ids[0] as string;
    const retyped = setText(state, fixedClock("a", 2_000), id, "item 0");
    const reticked = setDone(state, fixedClock("a", 2_000), id, false);
    const before = bundleLines(state).get(id);
    expect(bundleLines(retyped).get(id)).not.toBe(before);
    expect(bundleLines(reticked).get(id)).not.toBe(before);
    expect(bundleLines(retyped).get(id)).not.toBe(bundleLines(reticked).get(id));
  });

  it("holds the values of both registers, not only their stamps", () => {
    const { state, ids } = listOf(1);
    const id = ids[0] as string;
    const item = state.fields.get(id)!;
    const edit = (fields: typeof item) => bundleLines({ items: state.items, fields: new Map([[id, fields]]) }).get(id);
    const same = edit(item);
    expect(edit({ ...item, text: { ...item.text, value: "other" } })).not.toBe(same);
    expect(edit({ ...item, done: { ...item.done, value: true } })).not.toBe(same);
  });

  it("is the same whatever order an item's tags were added and removed in", () => {
    const { state, ids } = listOf(1);
    const id = ids[0] as string;
    // added, removed, restored, removed again: two adds and two removals of one item
    const again = removeItem(restoreItem(removeItem(state, id), fixedClock("a", 2_000), id), id);
    expect(again.items.adds.size).toBe(2);
    expect(again.items.removed.size).toBe(2);
    const turned = {
      items: { adds: new Map([...again.items.adds].reverse()), removed: new Set([...again.items.removed].reverse()) },
      fields: again.fields,
    };
    expect([...turned.items.adds.keys()]).not.toEqual([...again.items.adds.keys()]);
    expect([...turned.items.removed]).not.toEqual([...again.items.removed]);
    expect(bundleLines(turned).get(id)).toBe(bundleLines(again).get(id));
  });

  it("has a line for an item with registers and no adds, which a saved copy can hold", () => {
    const { state, ids } = listOf(2);
    const id = ids[0] as string;
    const noAdds = {
      items: {
        adds: new Map([...state.items.adds].filter(([, element]) => element !== id)),
        removed: new Set<string>(),
      },
      fields: state.fields,
    };
    expect(decodeChecklist(encodeChecklist(noAdds)).ok).toBe(true);
    expect([...bundleLines(noAdds).keys()].sort()).toEqual([...ids].sort());
    expect(itemCount(noAdds)).toBe(2);
    expect(JSON.parse(bundleLines(noAdds).get(id) as string)[1]).toEqual([]);
  });
});
