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
 * Take a device off the devices that count, for good. The devices that were retired are a second set of names,
 * kept beside the roster, that only ever grows and is joined by union like the roster is, and a device counts
 * while it is on the roster and not in that set. So a name that is retired cannot be put back: a set that
 * only grows can add a name to the retired ones, and nothing can take it out. That is the point. A device that
 * is retired is waited for no longer, so the others may forget removals that it never showed it held, and if it
 * came back with an add that they forgot the removal of, it would bring the item back. It has to be kept out.
 *
 * Gives back the retired set with the device in it, or that same set when the device is already in it. Only a
 * device that is on the roster can be retired, so a name that was mistyped retires nobody.
 */
export function retireDevice(roster: Roster, retired: Roster, device: NodeId): Roster {
  if (!roster.has(device)) throw new RangeError(`${device} is not on the roster, so it cannot be retired`);
  if (retired.has(device)) return retired;
  return new Set([...retired, device]);
}

/**
 * The devices that count: the ones on the roster that have not been retired. It is the roster itself when
 * nobody on it was retired, so what was worked out from the roster is not worked out again. A retired name that
 * is not on the roster takes nothing off it.
 */
export function countingRoster(roster: Roster, retired: Roster): Roster {
  let counting: Set<NodeId> | undefined;
  for (const device of retired) {
    if (!roster.has(device)) continue;
    counting ??= new Set(roster);
    counting.delete(device);
  }
  return counting ?? roster;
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

/**
 * What a device keeps about who counts, apart from its list: the roster it holds, and whether it is still
 * waiting for one. A device saves it with the list, so that a restart does not undo what the device learned.
 * There are three kinds of device, and each is a `Membership`:
 *
 * - not managed: no roster, and not joining. It deals with everyone and counts nobody.
 * - joining: no roster yet, and waiting for one that names it. It takes no list from any device.
 * - managed: a roster. It deals only with the devices on it.
 *
 * A device that holds a roster is no longer waiting for one, so `joining` is never true together with a
 * roster. Like a roster, a membership is never changed once made.
 *
 * A managed device may also have retired some of the devices on its roster (see `retireDevice`). They are named in
 * `retired`, which is left off when nobody was retired, so a membership that retired nobody is what it always
 * was, in memory and as text. A device counts while it is on the roster and not retired.
 */
export interface Membership {
  readonly roster: Roster;
  readonly joining: boolean;
  readonly retired?: Roster;
}

/** The devices a membership retired: nobody when it says nothing of them. */
export function retiredOf(membership: Membership): Roster {
  return membership.retired ?? emptyRoster();
}

/** The membership of a device that is not managed: nobody on the roster, and not waiting for one. */
export function unmanaged(): Membership {
  return { roster: emptyRoster(), joining: false };
}

/** True for a device that is not managed. A device that is only waiting for a roster is not one. */
export function isUnmanaged(membership: Membership): boolean {
  return membership.roster.size === 0 && !membership.joining;
}

/**
 * Why this cannot be a device's membership, or undefined when it can: a roster with a device in it that has
 * a name no device can have, a roster of more than `MAX_MEMBERS`, a device that is joining and holds a roster, or a
 * retired device that is not on the roster.
 */
export function membershipProblem(membership: Membership): string | undefined {
  if (membership.joining && membership.roster.size > 0) return "a device that holds a roster is not joining";
  if (membership.roster.size > MAX_MEMBERS) return `a roster holds at most ${MAX_MEMBERS} devices`;
  for (const device of membership.roster) {
    const problem = memberNameProblem(device);
    if (problem !== undefined) return problem;
  }
  for (const device of retiredOf(membership)) {
    if (!membership.roster.has(device)) return `${device} is retired, and only a device on the roster can be`;
  }
  return undefined;
}

/**
 * Join what two copies of a device's membership say. The rosters are joined by union, and the device is
 * still joining only while the joined roster is empty and either copy says it was: of two copies that
 * differ, the one that holds a roster is the later, and the one that says joining is the more careful, so
 * a device that is not sure stays careful until it holds a roster. The retired devices are joined by union too,
 * so a device that one copy retired is retired in the result, and no copy can make it count again. The same
 * answer in any order and however often it is repeated, like the merges it goes with, and `a` itself when `b`
 * adds nothing to it.
 */
export function mergeMemberships(a: Membership, b: Membership): Membership {
  const roster = mergeRosters(a.roster, b.roster);
  const retired = mergeRetired(a.retired, b.retired);
  const joining = (a.joining || b.joining) && roster.size === 0;
  if (roster === a.roster && retired === a.retired && joining === a.joining) return a;
  return retired === undefined ? { roster, joining } : { roster, joining, retired };
}

/** The retired devices of two memberships, joined, or undefined when neither retired anybody. It is `a` when `b` adds nothing. */
function mergeRetired(a: Roster | undefined, b: Roster | undefined): Roster | undefined {
  if (b === undefined || b.size === 0) return a;
  if (a === undefined) return b;
  return mergeRosters(a, b);
}

/**
 * True when both memberships say the same: the same devices on the roster and retired, in any order, and both
 * joining or neither.
 */
export function sameMembership(a: Membership, b: Membership): boolean {
  return a.joining === b.joining && sameRoster(a.roster, b.roster) && sameRoster(retiredOf(a), retiredOf(b));
}

/**
 * A text form of a membership that is the same for memberships that say the same thing: the roster as
 * `canonicalRoster` writes it, then whether the device is joining, then the retired devices, sorted, when there
 * are any. A membership that retired nobody is written as it always was, so what was pinned is unchanged. A
 * saved document's digest is worked out from it.
 */
export function canonicalMembership(membership: Membership): string {
  const retired = retiredOf(membership);
  const parts: unknown[] = [membersOf(membership.roster), membership.joining];
  if (retired.size > 0) parts.push(membersOf(retired));
  return JSON.stringify(parts);
}

/** What `readMembers` gives back: the roster, or the first thing wrong with the list. */
export type ReadMembers = { readonly ok: true; readonly roster: Roster } | { readonly ok: false; readonly error: string };

/**
 * Read a list of device names that came from another device, such as the one in a roster message. The list
 * is not trusted. It must be a list of at most `MAX_MEMBERS` names that a device can have, in order, each
 * after the one before, so that a roster has one way to be written and a name is never listed twice. It
 * never throws; it gives back the roster, or the first thing wrong with the list. `what` is how the list is
 * called in the reason, which is "members" unless it is the list of retired devices.
 */
export function readMembers(value: unknown, what = "members"): ReadMembers {
  if (!Array.isArray(value)) return { ok: false, error: `${what} must be a list of names` };
  if (value.length > MAX_MEMBERS) return { ok: false, error: `${what} must name no more than ${MAX_MEMBERS} devices` };
  let last: string | undefined;
  for (const name of value) {
    if (typeof name !== "string") return { ok: false, error: `${what} must be names` };
    const problem = memberNameProblem(name);
    if (problem !== undefined) return { ok: false, error: `${what}: ${problem}` };
    if (last !== undefined && byCode(last, name) >= 0) {
      return { ok: false, error: `${what} must be in order, each after the one before` };
    }
    last = name;
  }
  return { ok: true, roster: new Set(value as string[]) };
}
