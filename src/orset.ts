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
