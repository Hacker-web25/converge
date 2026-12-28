import type { HybridClock } from "./clock";
import { compareHlc, type Hlc } from "./hlc";
import { mergeRegister, writeRegister, type LwwRegister } from "./lww";
import {
  addToSet,
  elements,
  emptyOrSet,
  mergeOrSets,
  parseTag,
  removeFromSet,
  tagOf,
  type OrSetState,
} from "./orset";

/**
 * The editable fields of one checklist item. Each field is its own
 * last-writer-wins register, so editing one field never overwrites another.
 */
export interface ItemFields {
  readonly text: LwwRegister<string>;
  readonly done: LwwRegister<boolean>;
}

/**
 * A shared checklist.
 *
 * - `items`  which item ids exist (an observed-remove set)
 * - `fields` the registers for every item id this replica has ever seen,
 *            including removed ones, so a restored item keeps its latest values
 */
export interface ChecklistState {
  readonly items: OrSetState;
  readonly fields: ReadonlyMap<string, ItemFields>;
}

/** What a user sees for one item. */
export interface ChecklistItem {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
}

/** A checklist with no items. */
export function emptyChecklist(): ChecklistState {
  return { items: emptyOrSet(), fields: new Map() };
}

/**
 * Add a new, not-yet-done item. Its id is a tag taken from this device's clock,
 * so two devices can never create the same id. Returns the new state and the id.
 */
export function addItem(
  state: ChecklistState,
  clock: HybridClock,
  text: string,
): { state: ChecklistState; id: string } {
  const id = tagOf(clock.tick());
  const fields = new Map(state.fields);
  fields.set(id, { text: writeRegister(clock, text), done: writeRegister(clock, false) });
  return { state: { items: addToSet(state.items, clock, id), fields }, id };
}

function fieldsOf(state: ChecklistState, id: string): ItemFields {
  const fields = state.fields.get(id);
  if (!fields) throw new Error(`unknown item: ${id}`);
  return fields;
}

function withFields(state: ChecklistState, id: string, fields: ItemFields): ChecklistState {
  const next = new Map(state.fields);
  next.set(id, fields);
  return { items: state.items, fields: next };
}

/**
 * Change an item's text. Only the text register is written, so a concurrent
 * change to the same item's done flag is not disturbed. Throws if this
 * replica has never seen the item.
 */
export function setText(
  state: ChecklistState,
  clock: HybridClock,
  id: string,
  text: string,
): ChecklistState {
  const fields = fieldsOf(state, id);
  return withFields(state, id, { ...fields, text: writeRegister(clock, text) });
}

/**
 * Tick or untick an item. Only the done register is written, so a concurrent
 * text edit on the same item survives. Throws if this replica has never seen
 * the item.
 */
export function setDone(
  state: ChecklistState,
  clock: HybridClock,
  id: string,
  done: boolean,
): ChecklistState {
  const fields = fieldsOf(state, id);
  return withFields(state, id, { ...fields, done: writeRegister(clock, done) });
}

/**
 * Remove an item from the list. Only the adds this replica has seen are
 * removed (observed-remove), and the item's registers are kept so the item can
 * be restored with its latest values. Removing an id that is not present does
 * nothing.
 */
export function removeItem(state: ChecklistState, id: string): ChecklistState {
  return { items: removeFromSet(state.items, id), fields: state.fields };
}

/**
 * Bring a removed item back with its latest text and done flag. The id is
 * re-added under a fresh tag, so the restore wins over every removal this
 * replica has seen (and any concurrent removal elsewhere, since that one can
 * only cover tags its device had observed). Throws if this replica has never
 * seen the item.
 */
export function restoreItem(state: ChecklistState, clock: HybridClock, id: string): ChecklistState {
  fieldsOf(state, id);
  return { items: addToSet(state.items, clock, id), fields: state.fields };
}

/**
 * Merge two replicas of a checklist.
 *
 * The item sets merge as an OR-Set. For an item both sides know, each field
 * merges on its own, so a text edit on one device and a tick on another both
 * survive. An item only one side knows is taken as it is. Like the pieces it is
 * built from, this is commutative, associative and idempotent.
 */
export function mergeChecklists(a: ChecklistState, b: ChecklistState): ChecklistState {
  const fields = new Map<string, ItemFields>();
  for (const id of new Set([...a.fields.keys(), ...b.fields.keys()])) {
    const left = a.fields.get(id);
    const right = b.fields.get(id);
    if (left && right) {
      fields.set(id, {
        text: mergeRegister(left.text, right.text),
        done: mergeRegister(left.done, right.done),
      });
    } else {
      const only = left ?? right;
      if (only) fields.set(id, only);
    }
  }
  return { items: mergeOrSets(a.items, b.items), fields };
}

/**
 * Every stamp the checklist holds: those of both registers of each item, and the tag of each
 * add and each removal marker. A stamp can come up more than once. Item ids are tags too, but
 * each is older than the registers written with it by the same device, so it adds nothing.
 */
export function* stampsOf(state: ChecklistState): Iterable<Hlc> {
  for (const fields of state.fields.values()) {
    yield fields.text.stamp;
    yield fields.done.stamp;
  }
  for (const tag of state.items.adds.keys()) {
    const stamp = parseTag(tag);
    if (stamp) yield stamp;
  }
  for (const tag of state.items.removed) {
    const stamp = parseTag(tag);
    if (stamp) yield stamp;
  }
}

/**
 * The newest stamp anywhere in the checklist (a register write, an add or a
 * removal marker), or undefined for a checklist nothing has touched.
 */
export function latestStamp(state: ChecklistState): Hlc | undefined {
  let latest: Hlc | undefined;
  for (const stamp of stampsOf(state)) {
    if (!latest || compareHlc(stamp, latest) > 0) latest = stamp;
  }
  return latest;
}

/**
 * Receive another replica's checklist on a device with the given clock.
 *
 * The clock first moves past the newest stamp in the remote state, then the
 * two states merge. Anything this device writes afterwards therefore carries a
 * stamp larger than everything it has seen, so a later edit beats an earlier
 * one even when this device's wall clock runs behind.
 */
export function syncChecklist(
  local: ChecklistState,
  remote: ChecklistState,
  clock: HybridClock,
): ChecklistState {
  const newest = latestStamp(remote);
  if (newest) clock.receive(newest);
  return mergeChecklists(local, remote);
}

/**
 * Order two item ids by creation stamp. An id made after seeing another one
 * always has the larger stamp (the clock guarantees it), so this order agrees
 * with "who was created first" even when device clocks disagree. Ids that are
 * not tags sort after real ones, by plain string order, so the result is still
 * the same on every replica.
 */
export function compareItemIds(a: string, b: string): number {
  const stampA = parseTag(a);
  const stampB = parseTag(b);
  if (stampA && stampB) return compareHlc(stampA, stampB);
  if (stampA) return -1;
  if (stampB) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The items a user should see, oldest first: only present ones, with their
 * current text and done flag.
 */
export function listItems(state: ChecklistState): ChecklistItem[] {
  const visible: ChecklistItem[] = [];
  for (const id of elements(state.items)) {
    const fields = state.fields.get(id);
    if (fields) visible.push({ id, text: fields.text.value, done: fields.done.value });
  }
  return visible.sort((a, b) => compareItemIds(a.id, b.id));
}
