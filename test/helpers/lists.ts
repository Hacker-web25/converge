import { addItem, emptyChecklist, HybridClock, type ChecklistState } from "../../src/index";

/** A clock that reads the same wall time every time, so stamps differ only by counter. */
export function fixedClock(node: string, wall = 1_000): HybridClock {
  return new HybridClock(node, () => wall);
}

/**
 * A checklist with `count` items made on one device, `item 0` to `item <count-1>`, and the
 * ids they were given, in the order they were added.
 */
export function listOf(count: number, node = "a", wall = 1_000): { state: ChecklistState; ids: string[]; clock: HybridClock } {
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
