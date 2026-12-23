import type { ChecklistState, ItemFields } from "./checklist";
import { byCode } from "./order";
import { tagOf } from "./orset";

/**
 * Everything a checklist knows about each item, one line of text per item.
 *
 * An item's bundle is every add of its id, the removal markers that cover those
 * adds, and its two registers. It is the smallest piece of a checklist that can
 * stand on its own: a bundle never has a removal without the add it removes, or an
 * add without the registers, so bundles from any checklist can be put together
 * again into a checklist that passes `decodeChecklist`.
 *
 * Two bundles have the same line exactly when they hold the same tags, the same
 * removals and the same register values and stamps. Each line is a JSON array, so
 * text with separators in it cannot be mistaken for structure, and the tags are
 * sorted, so the order things were inserted in does not show.
 */
export function bundleLines(state: ChecklistState): ReadonlyMap<string, string> {
  const known = lines.get(state);
  if (known !== undefined) return known;

  const added = new Map<string, string[]>();
  const removed = new Map<string, string[]>();
  for (const [tag, id] of state.items.adds) {
    const tags = added.get(id);
    if (tags) tags.push(tag);
    else added.set(id, [tag]);
  }
  for (const tag of state.items.removed) {
    // A removal always names an add that is in the same checklist, so the id is always found.
    const id = state.items.adds.get(tag);
    if (id === undefined) continue;
    const tags = removed.get(id);
    if (tags) tags.push(tag);
    else removed.set(id, [tag]);
  }

  const result = new Map<string, string>();
  for (const id of new Set([...added.keys(), ...state.fields.keys()])) {
    const item = state.fields.get(id);
    result.set(
      id,
      JSON.stringify([
        id,
        (added.get(id) ?? []).sort(byCode),
        (removed.get(id) ?? []).sort(byCode),
        item
          ? [item.text.value, tagOf(item.text.stamp), item.done.value, tagOf(item.done.stamp)]
          : null,
      ]),
    );
  }
  lines.set(state, result);
  return result;
}

/** The bundles of states already worked out. A state is never changed once made, so its bundles never change. */
const lines = new WeakMap<ChecklistState, ReadonlyMap<string, string>>();

/** How many different items a checklist knows about, removed ones included. */
export function itemCount(state: ChecklistState): number {
  return bundleLines(state).size;
}

/**
 * The part of a checklist that belongs to the given items: their adds, the
 * removals of those adds, and their registers.
 *
 * What comes back is a whole checklist in its own right, with every add backed by
 * its registers and every removal by its add, so it can be saved, sent and read
 * back like any other. Merging it into another checklist gives that checklist
 * what it was missing about these items and changes nothing else.
 */
export function restrictTo(state: ChecklistState, ids: ReadonlySet<string>): ChecklistState {
  const adds = new Map<string, string>();
  for (const [tag, id] of state.items.adds) {
    if (ids.has(id)) adds.set(tag, id);
  }
  const removed = new Set<string>();
  for (const tag of state.items.removed) {
    if (adds.has(tag)) removed.add(tag);
  }
  const fields = new Map<string, ItemFields>();
  for (const [id, item] of state.fields) {
    if (ids.has(id)) fields.set(id, item);
  }
  return { items: { adds, removed }, fields };
}

/**
 * The items of `state` that `known` does not already have exactly as they are:
 * the ones `known` has never heard of, and the ones where any add, removal or
 * register differs. Whole items are kept or left out, never cut in pieces, so
 * the result is a checklist that stands on its own (see `restrictTo`).
 *
 * This is what a device sends back once it has seen another device's whole
 * checklist: it knows exactly what the other side holds, so everything the other
 * side already has can stay home. Merging the result into `known` gives the same
 * checklist as merging all of `state` into it.
 */
export function withoutKnown(state: ChecklistState, known: ChecklistState): ChecklistState {
  const theirs = bundleLines(known);
  const wanted = new Set<string>();
  for (const [id, line] of bundleLines(state)) {
    if (theirs.get(id) !== line) wanted.add(id);
  }
  return restrictTo(state, wanted);
}
