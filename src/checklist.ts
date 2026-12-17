import type { LwwRegister } from "./lww";
import { emptyOrSet, type OrSetState } from "./orset";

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
