import { bundleLines, restrictTo } from "./bundles";
import type { ChecklistState } from "./checklist";
import { fingerprintOf, hash53 } from "./digest";
import { byCode } from "./order";

/** The fewest groups items are sorted into. */
export const MIN_BUCKETS = 8;

/**
 * The most groups items are sorted into. A checklist cannot hold enough items for
 * this to matter (what a browser keeps for one page is a few million characters),
 * and it keeps what a device reads off the wire, 14 characters a group, bounded.
 */
export const MAX_BUCKETS = 4096;

/**
 * How many groups to sort `items` items into.
 *
 * Telling two devices apart costs one fingerprint per group, and then sending the
 * groups that differ costs the items in those groups. With `g` groups and `n`
 * items the first is about `g` and the second about `n / g` for each group that
 * differs, which is smallest near the square root of `n`. The count is a power of
 * two, rounded up, so it only changes when the list has doubled, not at every edit.
 */
export function bucketCount(items: number): number {
  if (!Number.isSafeInteger(items) || items < 0) {
    throw new RangeError(`items must be a whole number, 0 or more, got ${items}`);
  }
  let count = MIN_BUCKETS;
  while (count < MAX_BUCKETS && count * count < items) count *= 2;
  return count;
}

/** True for a number of groups a device could have asked for: a whole number from 1 up to the most. */
export function isBucketCount(count: number): boolean {
  return Number.isSafeInteger(count) && count >= 1 && count <= MAX_BUCKETS;
}

/**
 * Which of `count` groups an item belongs to, from its id alone.
 *
 * Every device gives the same answer for the same id and count, whatever else it
 * holds and whatever the item contains, so an item stays in its group as it is
 * edited, and two devices that sort into the same number of groups agree on who
 * is in which.
 */
export function bucketOf(id: string, count: number): number {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new RangeError(`count must be a whole number, 1 or more, got ${count}`);
  }
  return hash53(id) % count;
}

/** How many characters one group's fingerprint takes up. */
export const FINGERPRINT_LENGTH = 14;

/**
 * A fingerprint for each of `count` groups of a checklist's items, written one
 * after the other as a single text of `count * 14` hex digits.
 *
 * A group's fingerprint covers every bundle in it (see `bundleLines`), so two
 * devices get the same fingerprint for a group exactly when they hold the same
 * items in it exactly as they are. It is a 53-bit non-cryptographic hash, with
 * the same chance of a clash as the digest of a whole checklist, and the same
 * purpose: it is a hint to save sending, not a guard against anyone.
 */
export function bucketDigests(state: ChecklistState, count: number): string {
  const known = digests.get(state)?.get(count);
  if (known !== undefined) return known;

  const groups: string[][] = Array.from({ length: count }, () => []);
  // Sorted by id first, so each group's lines come out in the same order on every device.
  for (const [id, line] of [...bundleLines(state)].sort(([a], [b]) => byCode(a, b))) {
    (groups[bucketOf(id, count)] as string[]).push(line);
  }
  const text = groups.map((lines) => fingerprintOf(JSON.stringify(lines))).join("");

  let byCount = digests.get(state);
  if (!byCount) digests.set(state, (byCount = new Map()));
  byCount.set(count, text);
  return text;
}

/** Fingerprints already worked out, by state and group count. A state is never changed once made. */
const digests = new WeakMap<ChecklistState, Map<number, string>>();

/**
 * The groups where two sets of fingerprints, made for the same number of groups,
 * are not the same, in order. Throws if they are not the same length, or not made
 * of whole fingerprints, because then they were not made for the same count.
 */
export function differingBuckets(mine: string, theirs: string): number[] {
  if (mine.length !== theirs.length) {
    throw new RangeError(`fingerprints are for different numbers of groups (${mine.length} and ${theirs.length} characters)`);
  }
  if (mine.length % FINGERPRINT_LENGTH !== 0) {
    throw new RangeError(`fingerprints must be a whole number of ${FINGERPRINT_LENGTH}-character pieces, got ${mine.length} characters`);
  }
  const differing: number[] = [];
  for (let at = 0, bucket = 0; at < mine.length; at += FINGERPRINT_LENGTH, bucket++) {
    if (mine.slice(at, at + FINGERPRINT_LENGTH) !== theirs.slice(at, at + FINGERPRINT_LENGTH)) differing.push(bucket);
  }
  return differing;
}

/**
 * The items of a checklist that are in the given groups, when its items are sorted
 * into `count` groups, as a checklist that stands on its own (see `restrictTo`).
 * Groups that do not exist, or hold nothing, add nothing.
 */
export function itemsInBuckets(state: ChecklistState, count: number, buckets: Iterable<number>): ChecklistState {
  const wanted = new Set(buckets);
  const ids = new Set<string>();
  for (const id of bundleLines(state).keys()) {
    if (wanted.has(bucketOf(id, count))) ids.add(id);
  }
  return restrictTo(state, ids);
}
