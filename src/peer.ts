import {
  addItem,
  emptyChecklist,
  listItems,
  removeItem,
  restoreItem,
  setDone,
  setText,
  type ChecklistItem,
  type ChecklistState,
} from "./checklist";
import type { HybridClock } from "./clock";
import { digestOf } from "./digest";
import type { NodeId } from "./network";

/**
 * One device in the system: its copy of the checklist and its clock.
 *
 * Edits apply to the local copy straight away, with no network needed. Getting
 * them to other devices is a separate step.
 */
export class Peer {
  /** This device's copy of the checklist. Replaced, never changed in place. */
  state: ChecklistState = emptyChecklist();

  constructor(
    readonly id: NodeId,
    readonly clock: HybridClock,
  ) {}

  /** The items this device currently shows, oldest first. */
  items(): ChecklistItem[] {
    return listItems(this.state);
  }

  /** Add an item. Returns its id. */
  add(text: string): string {
    const added = addItem(this.state, this.clock, text);
    this.state = added.state;
    return added.id;
  }

  setText(id: string, text: string): void {
    this.state = setText(this.state, this.clock, id, text);
  }

  setDone(id: string, done: boolean): void {
    this.state = setDone(this.state, this.clock, id, done);
  }

  remove(id: string): void {
    this.state = removeItem(this.state, id);
  }

  restore(id: string): void {
    this.state = restoreItem(this.state, this.clock, id);
  }

  /** A short fingerprint of this device's whole checklist. */
  digest(): string {
    return digestOf(this.state);
  }
}
