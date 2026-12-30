import { fingerprintOf } from "./digest";
import type { NodeId } from "./network";
import { byCode } from "./order";

/**
 * The devices that count: the ones a device must wait for before it forgets a removal. It is a set of
 * names that only ever grows, and two devices that each admitted someone merge it by taking every name
 * either holds, so who counts is agreed the way the list is, with no device in charge and nothing
 * to wait for.
 *
 * It is a set of names and not a list with a stamp for each admission because nothing needs to
 * order the admissions: a name is either on the roster or not. Rosters are never changed once made,
 * like checklist states and frontiers.
 */
export type Roster = ReadonlySet<NodeId>;

/**
 * The most devices a roster holds. A device that is asked to admit another past this refuses, and a
 * roster that would grow past it by a merge is not taken (see `Peer`), so a message that carries one
 * stays small.
 */
export const MAX_MEMBERS = 100;

/** The longest name a device may have. It is the limit the wire format puts on a sender's name. */
export const MAX_MEMBER_NAME_LENGTH = 100;

/** A roster with nobody on it. A device that has one is not managed: it counts nobody and is not asked. */
export function emptyRoster(): Roster {
  return new Set();
}

/** Why a name cannot be a device's, or undefined when it can. */
export function memberNameProblem(name: string): string | undefined {
  if (name === "") return "a device's name must not be empty";
  if (name.length > MAX_MEMBER_NAME_LENGTH) return `a device's name must be at most ${MAX_MEMBER_NAME_LENGTH} characters`;
  // "*" is how the wire format addresses everyone, and a device called that could never send a message.
  if (name === "*") return 'a device cannot be called "*"';
  return undefined;
}

/**
 * Put a device on a roster. The result is the roster itself, untouched, when the device is already on it.
 * A name that cannot be a device's, and a roster that is full, are refused.
 */
export function admitDevice(roster: Roster, device: NodeId): Roster {
  const problem = memberNameProblem(device);
  if (problem !== undefined) throw new RangeError(problem);
  if (roster.has(device)) return roster;
  if (roster.size >= MAX_MEMBERS) throw new RangeError(`a roster holds at most ${MAX_MEMBERS} devices`);
  return new Set([...roster, device]);
}

/**
 * Join two rosters: every device either holds. The same answer in any order and however often it is
 * repeated, like the merges it goes with, and `a` itself when `b` adds nothing to it. It is not bounded
 * by `MAX_MEMBERS`; a device that takes rosters from others checks the size before it takes one.
 */
export function mergeRosters(a: Roster, b: Roster): Roster {
  let merged: Set<NodeId> | undefined;
  for (const device of b) {
    if ((merged ?? a).has(device)) continue;
    merged ??= new Set(a);
    merged.add(device);
  }
  return merged ?? a;
}

/** The names on a roster, in code unit order. */
export function membersOf(roster: Roster): NodeId[] {
  return [...roster].sort(byCode);
}

/** True when the two rosters hold the same devices, whatever order they were made in. */
export function sameRoster(a: Roster, b: Roster): boolean {
  if (a.size !== b.size) return false;
  for (const device of a) {
    if (!b.has(device)) return false;
  }
  return true;
}

/**
 * A text form of a roster that is the same for rosters that hold the same devices, whatever order they
 * were admitted in: the names, sorted, as a JSON list, so a name with a comma in it cannot be taken for two.
 */
export function canonicalRoster(roster: Roster): string {
  return JSON.stringify(membersOf(roster));
}

/**
 * A short fingerprint of a roster: 14 hex digits, the same for rosters that hold the same devices. A
 * device puts it on what it sends, so the device that gets it can tell at once whether the sender
 * counts the same devices as it does. Like a checklist's digest it is a hint and not a security measure.
 */
export function rosterDigest(roster: Roster): string {
  const known = digests.get(roster);
  if (known !== undefined) return known;
  const digest = fingerprintOf(canonicalRoster(roster));
  digests.set(roster, digest);
  return digest;
}

/** Digests already worked out, by roster object. A roster is never changed once made, so its digest never changes. */
const digests = new WeakMap<Roster, string>();

/** What `readMembers` gives back: the roster, or the first thing wrong with the list. */
export type ReadMembers = { readonly ok: true; readonly roster: Roster } | { readonly ok: false; readonly error: string };

/**
 * Read a list of device names that came from another device, such as the one in a roster message. The list
 * is not trusted. It must be a list of at most `MAX_MEMBERS` names that a device can have, in order, each
 * after the one before, so that a roster has one way to be written and a name is never listed twice. It
 * never throws; it gives back the roster, or the first thing wrong with the list.
 */
export function readMembers(value: unknown): ReadMembers {
  if (!Array.isArray(value)) return { ok: false, error: "members must be a list of names" };
  if (value.length > MAX_MEMBERS) return { ok: false, error: `members must name no more than ${MAX_MEMBERS} devices` };
  let last: string | undefined;
  for (const name of value) {
    if (typeof name !== "string") return { ok: false, error: "members must be names" };
    const problem = memberNameProblem(name);
    if (problem !== undefined) return { ok: false, error: `members: ${problem}` };
    if (last !== undefined && byCode(last, name) >= 0) {
      return { ok: false, error: "members must be in order, each after the one before" };
    }
    last = name;
  }
  return { ok: true, roster: new Set(value as string[]) };
}
