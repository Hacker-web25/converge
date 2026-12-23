import type { ChecklistState } from "./checklist";
import { byCode } from "./order";
import { tagOf } from "./orset";

/**
 * A text form of a checklist state that is the same for equal states, however
 * their maps and sets happened to be filled in. Everything is sorted, and each
 * piece sits in its own JSON slot, so text containing separators cannot be
 * mistaken for structure.
 *
 * Two states have the same canonical form exactly when they hold the same adds,
 * the same removal markers and the same registers (values and stamps).
 */
export function canonicalForm(state: ChecklistState): string {
  const adds = [...state.items.adds].sort(([a], [b]) => byCode(a, b));
  const removed = [...state.items.removed].sort(byCode);
  const fields = [...state.fields]
    .sort(([a], [b]) => byCode(a, b))
    .map(([id, item]) => [
      id,
      item.text.value,
      tagOf(item.text.stamp),
      item.done.value,
      tagOf(item.done.stamp),
    ]);
  return JSON.stringify({ adds, removed, fields });
}

/**
 * A small, fast, non-cryptographic 53-bit hash of a string (cyrb53, public
 * domain). It is plain JavaScript, so it behaves the same in Node and in a
 * browser.
 */
export function hash53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * A fingerprint of any text: its 53-bit hash as 14 hex digits, padded with zeros
 * on the left. The same text gives the same fingerprint on every device.
 */
export function fingerprintOf(text: string): string {
  return hash53(text).toString(16).padStart(14, "0");
}

/**
 * A short fingerprint of a checklist state: 14 hex digits. Equal states always
 * give the same digest. Different states give different digests except for a
 * hash collision, which for 53 bits is about a 1 in 9 quadrillion chance for a
 * given pair. The digest is only a hint that lets two devices skip sending
 * their state when they already agree; it is not a security measure.
 */
export function digestOf(state: ChecklistState): string {
  const known = digests.get(state);
  if (known !== undefined) return known;
  const digest = fingerprintOf(canonicalForm(state));
  digests.set(state, digest);
  return digest;
}

/**
 * Digests already worked out, by state object. Checklist states are never
 * changed once made (every edit and merge builds a new one), so a state object
 * always has the same digest. A device digests the same state many times, for
 * every greeting it sends and every message it checks, and a state it receives
 * has usually been digested by the sender already. Entries disappear when the
 * state object itself is no longer in use.
 */
const digests = new WeakMap<ChecklistState, string>();
