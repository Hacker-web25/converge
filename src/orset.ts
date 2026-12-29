import type { HybridClock } from "./clock";
import type { Hlc } from "./hlc";

/**
 * A tag names one specific add operation.
 *
 * Tags are built from clock stamps, and a replica never issues the same stamp
 * twice, so no two adds ever share a tag. That uniqueness is what lets a
 * removal say exactly which adds it covers.
 */
export type Tag = string;

/** Turn a stamp into a tag. Different stamps always give different tags. */
export function tagOf(stamp: Hlc): Tag {
  return `${stamp.wall}:${stamp.counter}:${stamp.node}`;
}

/**
 * Read the stamp back out of a tag made by `tagOf`. Returns undefined for a
 * string that is not shaped like a tag. The node id may itself contain colons,
 * so only the first two colons split the string.
 */
export function parseTag(tag: Tag): Hlc | undefined {
  const match = /^(\d+):(\d+):(.*)$/s.exec(tag);
  if (!match) return undefined;
  return { wall: Number(match[1]), counter: Number(match[2]), node: match[3] ?? "" };
}

/**
 * True when the text is a tag exactly as `tagOf` writes it: reading it back with `parseTag` and
 * writing it again gives the same text. That rules out leading zeros, numbers too big to hold exactly
 * and anything else that is only almost a tag.
 */
export function isTag(text: string): boolean {
  const stamp = parseTag(text);
  return (
    stamp !== undefined && Number.isSafeInteger(stamp.wall) && Number.isSafeInteger(stamp.counter) && tagOf(stamp) === text
  );
}

/**
 * An observed-remove set of string elements (checklist item ids).
 *
 * Instead of storing "x is in the set", it stores every add as its own tagged
 * entry and, separately, which of those tags have been removed. An element is
 * present while at least one of its tags is not removed.
 */
export interface OrSetState {
  /** Every add this replica has seen: tag -> element. */
  readonly adds: ReadonlyMap<Tag, string>;
  /** Tags whose add has been removed. */
  readonly removed: ReadonlySet<Tag>;
}

/** A set with nothing in it. */
export function emptyOrSet(): OrSetState {
  return { adds: new Map(), removed: new Set() };
}

/**
 * Add an element. Every add gets a brand-new tag, even if the element is
 * already present, so a later removal can tell "this add" from "that add".
 * Returns a new state and leaves the old one untouched.
 */
export function addToSet(state: OrSetState, clock: HybridClock, element: string): OrSetState {
  const adds = new Map(state.adds);
  adds.set(tagOf(clock.tick()), element);
  return { adds, removed: state.removed };
}

/**
 * Remove an element by tombstoning every add of it that this replica has seen.
 *
 * Only the adds visible right now are covered. An add made on another device
 * that has not synced yet has a tag this replica does not know about, so it
 * is not removed and will survive the next merge.
 */
export function removeFromSet(state: OrSetState, element: string): OrSetState {
  const removed = new Set(state.removed);
  for (const [tag, added] of state.adds) {
    if (added === element) removed.add(tag);
  }
  return { adds: state.adds, removed };
}

/**
 * Merge two replicas of the same set: keep every add either side has seen and
 * every removal either side has made.
 *
 * Because it is just two unions, the result does not depend on the order the
 * states arrive in, or on how many times the same state is merged.
 */
export function mergeOrSets(a: OrSetState, b: OrSetState): OrSetState {
  const adds = new Map(a.adds);
  for (const [tag, element] of b.adds) adds.set(tag, element);
  const removed = new Set(a.removed);
  for (const tag of b.removed) removed.add(tag);
  return { adds, removed };
}

/** True while at least one add of `element` has not been removed. */
export function hasElement(state: OrSetState, element: string): boolean {
  for (const [tag, added] of state.adds) {
    if (added === element && !state.removed.has(tag)) return true;
  }
  return false;
}

/** Every element that is currently present, once each, in sorted order. */
export function elements(state: OrSetState): string[] {
  const present = new Set<string>();
  for (const [tag, element] of state.adds) {
    if (!state.removed.has(tag)) present.add(element);
  }
  return [...present].sort();
}
