import {
  addItem,
  emptyChecklist,
  listItems,
  removeItem,
  restoreItem,
  setDone,
  setText,
  syncChecklist,
  type ChecklistState,
} from "../../src/checklist";
import { HybridClock } from "../../src/clock";
import type { Hlc } from "../../src/hlc";
import type { LwwRegister } from "../../src/lww";
import type { Tag } from "../../src/orset";
import { mulberry32, pick, randomInt } from "./prng";

const WORDS = ["milk", "eggs", "bread", "rice", "tea", "salt"];

export interface WriteRecord<T> {
  readonly stamp: Hlc;
  readonly value: T;
}

/**
 * What the simulation did, kept apart from the checklist state so a test can
 * work out the right answer without using the merge code it is checking.
 */
export interface ChecklistLog {
  /** Every add that happened anywhere: tag -> item id. */
  readonly adds: Map<Tag, string>;
  /** Every tag that some removal covered at the moment it was made. */
  readonly covered: Set<Tag>;
  /** Every write to an item's text, anywhere. */
  readonly texts: Map<string, WriteRecord<string>[]>;
  /** Every write to an item's done flag, anywhere. */
  readonly dones: Map<string, WriteRecord<boolean>[]>;
}

export function newLog(): ChecklistLog {
  return { adds: new Map(), covered: new Set(), texts: new Map(), dones: new Map() };
}

function record<T>(
  writes: Map<string, WriteRecord<T>[]>,
  id: string,
  register: LwwRegister<T> | undefined,
): void {
  if (!register) return;
  const list = writes.get(id) ?? [];
  list.push({ stamp: register.stamp, value: register.value });
  writes.set(id, list);
}

/**
 * Work out what a local edit did by comparing the checklist before and after it,
 * and add that to the log: new adds, newly covered tags and registers that were
 * written. Call it around local edits only, never around a sync, because a sync
 * brings in other devices' writes that are already logged.
 */
export function recordChange(
  log: ChecklistLog,
  before: ChecklistState,
  after: ChecklistState,
): void {
  for (const [tag, id] of after.items.adds) {
    if (!before.items.adds.has(tag)) log.adds.set(tag, id);
  }
  for (const tag of after.items.removed) {
    if (!before.items.removed.has(tag)) log.covered.add(tag);
  }
  for (const [id, fields] of after.fields) {
    const was = before.fields.get(id);
    if (fields.text !== was?.text) record(log.texts, id, fields.text);
    if (fields.done !== was?.done) record(log.dones, id, fields.done);
  }
}

/** One device holding one checklist, syncing by state exchange. */
export class ChecklistReplica {
  state: ChecklistState = emptyChecklist();

  constructor(
    readonly clock: HybridClock,
    private readonly log?: ChecklistLog,
  ) {}

  /** Ids this device can see in its list. */
  visibleIds(): string[] {
    return listItems(this.state).map((item) => item.id);
  }

  /** Ids this device has seen but that are currently removed. */
  hiddenIds(): string[] {
    const visible = new Set(this.visibleIds());
    return [...this.state.fields.keys()].filter((id) => !visible.has(id));
  }

  private logNewAdds(before: ChecklistState): void {
    for (const [tag, id] of this.state.items.adds) {
      if (!before.items.adds.has(tag)) this.log?.adds.set(tag, id);
    }
  }

  add(text: string): void {
    const { state, id } = addItem(this.state, this.clock, text);
    const before = this.state;
    this.state = state;
    this.logNewAdds(before);
    if (this.log) {
      record(this.log.texts, id, state.fields.get(id)?.text);
      record(this.log.dones, id, state.fields.get(id)?.done);
    }
  }

  editText(id: string, text: string): void {
    this.state = setText(this.state, this.clock, id, text);
    if (this.log) record(this.log.texts, id, this.state.fields.get(id)?.text);
  }

  setDone(id: string, done: boolean): void {
    this.state = setDone(this.state, this.clock, id, done);
    if (this.log) record(this.log.dones, id, this.state.fields.get(id)?.done);
  }

  remove(id: string): void {
    const before = this.state;
    this.state = removeItem(before, id);
    for (const tag of this.state.items.removed) {
      if (!before.items.removed.has(tag)) this.log?.covered.add(tag);
    }
  }

  restore(id: string): void {
    const before = this.state;
    this.state = restoreItem(before, this.clock, id);
    this.logNewAdds(before);
  }

  /** Pull another replica's state into this one. */
  syncFrom(other: ChecklistReplica): void {
    this.state = syncChecklist(this.state, other.state, this.clock);
  }
}

/**
 * Run one random history on three replicas: adds, text edits, ticks, removals,
 * restores and partial syncs, with each device's wall clock skewed by up to
 * +/- 5 seconds. `snapshots` holds the acting replica's state after every step,
 * so tests get many different (and often stale) states to work with.
 */
export function simulateChecklist(seed: number, steps = 100) {
  const random = mulberry32(seed);
  const log = newLog();
  let physicalNow = 1_000_000;
  const skews = ["a", "b", "c"].map(() => randomInt(random, 10_001) - 5_000);
  const replicas = ["a", "b", "c"].map(
    (node, i) =>
      new ChecklistReplica(new HybridClock(node, () => physicalNow + (skews[i] ?? 0)), log),
  );
  const snapshots: ChecklistState[] = [];

  for (let step = 0; step < steps; step++) {
    physicalNow += randomInt(random, 21);
    const replica = pick(random, replicas);
    const roll = random();
    const visible = replica.visibleIds();
    const hidden = replica.hiddenIds();
    const label = `${pick(random, WORDS)} #${step}`;

    if (roll < 0.3) {
      replica.add(label);
    } else if (roll < 0.45) {
      if (visible.length > 0) replica.editText(pick(random, visible), label);
      else replica.add(label);
    } else if (roll < 0.6) {
      if (visible.length > 0) replica.setDone(pick(random, visible), random() < 0.5);
      else replica.add(label);
    } else if (roll < 0.7) {
      if (visible.length > 0) replica.remove(pick(random, visible));
      else replica.add(label);
    } else if (roll < 0.75) {
      if (hidden.length > 0) replica.restore(pick(random, hidden));
      else replica.add(label);
    } else {
      replica.syncFrom(pick(random, replicas));
    }
    snapshots.push(replica.state);
  }
  return { replicas, log, snapshots };
}

/** Let every replica pull from every other, twice, so nothing is left unsynced. */
export function settle(replicas: ChecklistReplica[]): void {
  for (let round = 0; round < 2; round++) {
    for (const from of replicas) {
      for (const to of replicas) to.syncFrom(from);
    }
  }
}
