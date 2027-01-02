import { compareHlc } from "./hlc";
import { byCode } from "./order";
import { isTag, parseTag, type Tag } from "./orset";

/**
 * The removals a device has forgotten (see `Peer.clear`), named by their tags. A device that forgets a removal
 * also forgets the add it covers, so this set is all that is left of them, and it is what lets the device
 * turn the add away if some device that never heard of the removal sends it again.
 *
 * It is a set of tags and nothing more, and it is kept in one order: by the stamp inside each tag, oldest
 * first (`forgottenList`). That order does not depend on when a tag was forgotten, so two devices that forgot the
 * same tags hold the same set, in the same order, and the text that is saved for it is the same. Like a
 * roster it is never changed once made.
 */
export type Forgotten = ReadonlySet<Tag>;

/** The tags of a device that has forgotten nothing. */
export function emptyForgotten(): Forgotten {
  return new Set();
}

/** The stamp inside a tag. A text that is not a tag is given wall time 0, counter 0 and itself as the device, so that the order stays total. */
function stampOf(tag: Tag) {
  return parseTag(tag) ?? { wall: 0, counter: 0, node: tag };
}

/**
 * Tags in the order they are kept in: by stamp, oldest first. Two tags never have one stamp, because a
 * tag is its stamp written out. A text that is not a tag is ordered as a stamp with wall time 0 and counter 0, which
 * puts it before every tag made at any later time and keeps the order total.
 */
export function compareTags(a: Tag, b: Tag): number {
  return compareHlc(stampOf(a), stampOf(b)) || byCode(a, b);
}

/**
 * Join the tags two devices forgot: every tag either holds. The same set in any order and however often it is
 * repeated, like the merges it goes with, and `a` itself when `b` adds nothing to it. It is not bounded, and
 * `newestForgotten` is what keeps a device's memory within its limit.
 */
export function mergeForgotten(a: Forgotten, b: Iterable<Tag>): Forgotten {
  let merged: Set<Tag> | undefined;
  for (const tag of b) {
    if ((merged ?? a).has(tag)) continue;
    merged ??= new Set(a);
    merged.add(tag);
  }
  return merged ?? a;
}

/** True when both hold the same tags, whatever order they were made in. */
export function sameForgotten(a: Forgotten, b: Forgotten): boolean {
  if (a.size !== b.size) return false;
  for (const tag of a) {
    if (!b.has(tag)) return false;
  }
  return true;
}

/** Lists already worked out, by set. A set is never changed once made, so its list never changes. */
const lists = new WeakMap<Forgotten, readonly Tag[]>();

/**
 * The tags in the order they are kept in, oldest stamp first. The same list is given back for the same set
 * for as long as the set is in use, and it must not be changed.
 */
export function forgottenList(forgotten: Forgotten): readonly Tag[] {
  const known = lists.get(forgotten);
  if (known !== undefined) return known;
  const list = [...forgotten].sort(compareTags);
  lists.set(forgotten, list);
  return list;
}

/**
 * The newest `max` tags, by stamp, which is what a device keeps when its memory is limited. The oldest are let
 * go of first, since the older a removal is the likelier it is that every device holds it, and the newer one is
 * the more likely that a message from before it is still on its way. Gives back the set itself when nothing
 * has to go. Which tags stay depends on the tags and not on the order they were forgotten in, so a device that
 * is started again from a saved set keeps the same ones it would have kept.
 */
export function newestForgotten(forgotten: Forgotten, max: number): Forgotten {
  if (forgotten.size <= max) return forgotten;
  return new Set(forgottenList(forgotten).slice(forgotten.size - max));
}

/**
 * A text form of the tags that is the same for sets that hold the same tags, whatever order they were forgotten
 * in: the tags in the order they are kept in, as a JSON list. A saved document's digest is worked out from it.
 */
export function canonicalForgotten(forgotten: Forgotten): string {
  return JSON.stringify(forgottenList(forgotten));
}

/** What `readForgotten` gives back: the tags, or the first thing wrong with the list. */
export type ReadForgotten =
  | { readonly ok: true; readonly forgotten: Forgotten }
  | { readonly ok: false; readonly error: string };

/**
 * Read a list of tags that came from storage, which is not trusted. It must be a list of tags exactly as this
 * program writes them (`isTag`), in the order they are kept in, each after the one before, so that a set has one
 * way to be written and a tag is never listed twice. It never throws; it gives back the set, or the first thing
 * wrong with the list. `what` is how the list is called in the reason.
 */
export function readForgotten(value: unknown, what = "forgotten"): ReadForgotten {
  if (!Array.isArray(value)) return { ok: false, error: `${what} must be a list of tags` };
  let last: string | undefined;
  for (let i = 0; i < value.length; i++) {
    const tag: unknown = value[i];
    if (typeof tag !== "string" || !isTag(tag)) return { ok: false, error: `${what}[${i}] is not a tag as this program writes them` };
    if (last !== undefined && compareTags(last, tag) >= 0) {
      return { ok: false, error: `${what}[${i}] is not after the one before it, so it is out of order or appears twice` };
    }
    last = tag;
  }
  return { ok: true, forgotten: new Set(value as string[]) };
}
