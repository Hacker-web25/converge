import {
  addItem,
  emptyChecklist,
  HybridClock,
  tagOf,
  writeRegister,
  type ChecklistState,
  type ItemFields,
} from "../../src/index";

/** A clock that reads the same wall time every time, so stamps differ only by counter. */
export function fixedClock(node: string, wall = 1_000): HybridClock {
  return new HybridClock(node, () => wall);
}

/**
 * A checklist with `count` items made on one device, `item 0` to `item <count-1>`, and the
 * ids they were given, in the order they were added.
 *
 * It is put together directly rather than by adding one item at a time, because each
 * `addItem` copies the checklist, which makes tens of thousands of items take minutes. The
 * result is the same, stamp for stamp, as adding them one at a time (a test checks it).
 */
export function listOf(count: number, node = "a", wall = 1_000): { state: ChecklistState; ids: string[]; clock: HybridClock } {
  const clock = fixedClock(node, wall);
  const adds = new Map<string, string>();
  const fields = new Map<string, ItemFields>();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = tagOf(clock.tick());
    fields.set(id, { text: writeRegister(clock, `item ${i}`), done: writeRegister(clock, false) });
    adds.set(tagOf(clock.tick()), id);
    ids.push(id);
  }
  return { state: { items: { adds, removed: new Set() }, fields }, ids, clock };
}

/** The same list made the slow way, one `addItem` at a time. */
export function listOfOneByOne(count: number, node = "a", wall = 1_000): { state: ChecklistState; ids: string[]; clock: HybridClock } {
  const clock = fixedClock(node, wall);
  let state = emptyChecklist();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const added = addItem(state, clock, `item ${i}`);
    state = added.state;
    ids.push(added.id);
  }
  return { state, ids, clock };
}
