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
