import { stampsOf, type ChecklistState, type ItemFields } from "./checklist";
import { digestOf, fingerprintOf } from "./digest";
import { canonicalFrontier, covers, dominates, frontierOf, type Frontier } from "./frontier";
import { canonicalForgotten, emptyForgotten, forgottenList, readForgotten, type Forgotten } from "./forgotten";
import type { Hlc } from "./hlc";
import type { LwwRegister } from "./lww";
import { byCode } from "./order";
import { isTag, tagOf, type OrSetState } from "./orset";
import {
  canonicalMembership,
  isUnmanaged,
  membershipProblem,
  membersOf,
  readMembers,
  retiredOf,
  unmanaged,
  type Membership,
} from "./roster";

/** Names the kind of document, so a file of something else is not mistaken for a checklist. */
export const FORMAT = "converge-checklist";

/**
 * Version of the layout of a checklist on its own, which is what sync messages carry. A reader
 * that meets a version it does not know must refuse the data rather than guess at it.
 */
export const VERSION = 1;

/**
 * Version of the layout of what a device saves: the checklist and the frontier, the newest
 * stamp the device has held from each device. See `encodeSaved`.
 */
export const SAVED_VERSION = 2;

/**
 * Version of the layout of what a device saves when it is managed, with a roster of the devices that
 * count, or is joining and waiting for one. It is version 2 with the roster and whether the device is
 * joining added. A device that is not managed does not need them and goes on writing version 2, so a page
 * from before this version can still read what such a device saved. See `encodeSaved`.
 */
export const ROSTER_VERSION = 3;

/**
 * Version of the layout of what a device saves when it has retired a device (see `retireDevice`). It is version 3
 * with the retired devices added. A device that retired nobody goes on writing version 3, or 2, so a page from
 * before this version can still read what such a device saved. See `encodeSaved`.
 */
export const RETIRED_VERSION = 4;

/**
 * Version of the layout of what a device saves when it has forgotten removals (see `Peer.clear`). It is version 4 with the
 * tags that were forgotten added, so that the memory of them is saved in the same document as the list they were forgotten
 * from. A device that forgot nothing goes on writing version 4, 3 or 2, so a page from before this version can still read
 * what such a device saved. See `encodeSaved`.
 */
export const FORGOTTEN_VERSION = 5;

function encodeStamp(stamp: Hlc) {
  return { wall: stamp.wall, counter: stamp.counter, node: stamp.node };
}

function encodeRegister<T>(register: LwwRegister<T>) {
  return { value: register.value, stamp: encodeStamp(register.stamp) };
}

/**
 * Write a checklist as text that can be stored and read back.
 *
 * The text is JSON with a fixed layout, and everything that has no natural
 * order (the adds, the removals, the items) is sorted. So two equal states give
 * exactly the same text, however their maps were filled in, and the text can be
 * compared, hashed or diffed.
 *
 * Layout, version 1:
 *
 *   { "format": "converge-checklist", "version": 1,
 *     "adds":    [[tag, itemId], ...],
 *     "removed": [tag, ...],
 *     "fields":  [[itemId, { "text": register, "done": register }], ...],
 *     "digest":  "14 hex digits" }
 *
 * where a register is `{ "value": ..., "stamp": { "wall", "counter", "node" } }`
 * and `digest` is the fingerprint of the checklist (see `digestOf`). The digest
 * lets a reader tell a copy that was damaged on disk from a good one. It is
 * part of the format: changing `canonicalForm` or the hash behind it would make
 * every stored copy look damaged, so it would need a new `version`.
 * Pairs are written as arrays, not as objects keyed by item id, so an id can
 * be any string at all, including `__proto__`.
 */
export function encodeChecklist(state: ChecklistState): string {
  const digest = digestOf(state);
  return JSON.stringify({ format: FORMAT, version: VERSION, ...encodeBody(state), digest });
}

/** The parts of a document that are the same in both versions, each in its sorted order. */
function encodeBody(state: ChecklistState) {
  const adds = [...state.items.adds].sort(([a], [b]) => byCode(a, b));
  const removed = [...state.items.removed].sort(byCode);
  const fields = [...state.fields]
    .sort(([a], [b]) => byCode(a, b))
    .map(([id, item]) => [
      id,
      { text: encodeRegister(item.text), done: encodeRegister(item.done) },
    ]);
  return { adds, removed, fields };
}

/**
 * The digest of a saved document: a fingerprint of the checklist's digest and of the frontier, and for
 * version 3 of the membership as well, and for version 5 of the forgotten tags too, so damage to any of them
 * shows. A version 2 document has no membership, and a document before version 5 has no forgotten tags.
 */
function savedDigest(state: ChecklistState, frontier: Frontier, membership?: Membership, forgotten?: Forgotten): string {
  const parts = [digestOf(state), canonicalFrontier(frontier)];
  if (membership) parts.push(canonicalMembership(membership));
  if (forgotten) parts.push(canonicalForgotten(forgotten));
  return fingerprintOf(parts.join(":"));
}

/**
 * Write what a device saves: its checklist and its frontier, the newest stamp it has held from
 * each device, and what it keeps about who counts (its `membership`, which is nobody and not joining
 * for a device that is not managed). The frontier has to be at least as far on as the checklist, which it
 * always is for a device that keeps it up to date, and this throws a `RangeError` when it is not, because the
 * reader would refuse such a document. It throws the same for a membership that cannot be a device's.
 *
 * Layout, version 2: the same as version 1, with the frontier before the digest.
 *
 *   { "format": "converge-checklist", "version": 2,
 *     "adds": ..., "removed": ..., "fields": ...,
 *     "frontier": [{ "wall", "counter", "node" }, ...],
 *     "digest":   "14 hex digits" }
 *
 * The frontier has one stamp for each device, in order of the devices' names. Here the digest is
 * a fingerprint of the checklist's digest and the frontier together, so a change to either shows
 * up in it. Sync messages go on carrying the checklist alone, in version 1.
 *
 * Layout, version 3: version 2 with the roster and whether the device is joining, before the digest.
 *
 *   { "format": "converge-checklist", "version": 3,
 *     "adds": ..., "removed": ..., "fields": ..., "frontier": ...,
 *     "roster":  ["device name", ...],
 *     "joining": true or false,
 *     "digest":  "14 hex digits" }
 *
 * The roster is the names in code unit order, and it is empty only while the device is joining. A device
 * that holds a roster is not joining. The digest now covers the membership too. Which of the two layouts is
 * written is not a choice: a device that is not managed has nothing to put in the new keys and writes
 * version 2, as it always did, and a device that is managed or joining writes version 3. So version 3
 * always says something that version 2 cannot, and a page from before it can still read every copy
 * that a device which is not managed saved.
 *
 * Layout, version 4: version 3 with the devices that were retired, after the flag and before the digest.
 *
 *   { "format": "converge-checklist", "version": 4,
 *     "adds": ..., "removed": ..., "fields": ..., "frontier": ...,
 *     "roster":  ["device name", ...],
 *     "joining": false,
 *     "retired": ["device name", ...],
 *     "digest":  "14 hex digits" }
 *
 * The retired devices are names from the roster, in code unit order, and there is at least one: a device that
 * retired nobody writes version 3, so version 4 always says something that version 3 cannot. A device that
 * holds a roster is not joining, so `joining` is false. The digest covers the retired devices too.
 *
 * Layout, version 5: version 4 with the tags the device forgot (see `Peer.clear`), after the retired devices and
 * before the digest.
 *
 *   { "format": "converge-checklist", "version": 5,
 *     "adds": ..., "removed": ..., "fields": ..., "frontier": ...,
 *     "roster":  ["device name", ...],
 *     "joining": true or false,
 *     "retired": ["device name", ...],
 *     "cleared": [tag, ...],
 *     "digest":  "14 hex digits" }
 *
 * The forgotten tags are in the order they are kept in (by stamp, oldest first), and there is at least one: a device
 * that forgot nothing writes version 4, 3 or 2, so version 5 always says something that they cannot. The
 * list and the memory of what was forgotten from it are in one document on purpose. A copy that holds the list
 * without a removal always holds the tag of that removal, so no crash and no order of writes can leave a copy
 * that has forgotten a removal and lost the memory that turns the add away. Here the roster and the retired
 * devices are always written, and either may be empty: a device that is not managed can forget on a roster its
 * caller gave it, and a device that retired nobody has no retired devices to name. The digest covers the forgotten tags too.
 */
export function encodeSaved(
  state: ChecklistState,
  frontier: Frontier,
  membership: Membership = unmanaged(),
  forgotten: Forgotten = emptyForgotten(),
): string {
  if (!dominates(frontier, frontierOf(state))) {
    throw new RangeError("the frontier is behind a stamp in the checklist");
  }
  const problem = membershipProblem(membership);
  if (problem !== undefined) throw new RangeError(problem);
  for (const tag of forgotten) {
    if (!isTag(tag)) throw new RangeError(`${JSON.stringify(tag)} is not a tag as this program writes them, so it cannot be kept as forgotten`);
  }
  const stamps = [...frontier.values()].sort((a, b) => byCode(a.node, b.node)).map(encodeStamp);
  if (forgotten.size > 0) {
    const digest = savedDigest(state, frontier, membership, forgotten);
    return JSON.stringify({
      format: FORMAT,
      version: FORGOTTEN_VERSION,
      ...encodeBody(state),
      frontier: stamps,
      roster: membersOf(membership.roster),
      joining: membership.joining,
      retired: membersOf(retiredOf(membership)),
      cleared: forgottenList(forgotten),
      digest,
    });
  }
  if (isUnmanaged(membership)) {
    const digest = savedDigest(state, frontier);
    return JSON.stringify({ format: FORMAT, version: SAVED_VERSION, ...encodeBody(state), frontier: stamps, digest });
  }
  const digest = savedDigest(state, frontier, membership);
  const retired = retiredOf(membership);
  const managed = {
    format: FORMAT,
    version: retired.size === 0 ? ROSTER_VERSION : RETIRED_VERSION,
    ...encodeBody(state),
    frontier: stamps,
    roster: membersOf(membership.roster),
    joining: membership.joining,
  };
  return JSON.stringify(retired.size === 0 ? { ...managed, digest } : { ...managed, retired: membersOf(retired), digest });
}

/**
 * What `decodeChecklist` gives back: the checklist, with the frontier that went with it and the
 * version of the layout it was written in, or a reason the text is not a checklist.
 */
export type DecodeResult =
  | {
      readonly ok: true;
      readonly state: ChecklistState;
      /** The newest stamp held from each device. Worked out from the checklist for a version 1 document, which has none. */
      readonly frontier: Frontier;
      /**
       * The roster the device held and whether it was joining. A device that is not managed is what
       * versions 1 and 2 describe, so for those it is nobody and not joining.
       */
      readonly membership: Membership;
      /**
       * The removals the device forgot, or none for a document before version 5, whose device forgot nothing
       * it remembers.
       */
      readonly forgotten: Forgotten;
      readonly version: number;
    }
  | { readonly ok: false; readonly error: string };

/** What the reader finds in a document. */
interface Document {
  readonly state: ChecklistState;
  readonly frontier: Frontier;
  readonly membership: Membership;
  readonly forgotten: Forgotten;
  readonly version: number;
}

/** Thrown inside the decoder to stop at the first problem. Never leaves this file. */
class FormatError extends Error {}

function fail(path: string, problem: string): never {
  throw new FormatError(`${path}: ${problem}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object with exactly these keys: none missing, none extra. */
function expectObject(value: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) return fail(path, "must be an object");
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) fail(path, `unexpected key "${key}"`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) fail(path, `missing key "${key}"`);
  }
  return value;
}

function expectArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) return fail(path, "must be an array");
  return value;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string") return fail(path, "must be a string");
  return value;
}

function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") return fail(path, "must be true or false");
  return value;
}

/** A whole number from 0 up that a number can hold exactly. */
function expectCount(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return fail(path, "must be a whole number, 0 or more");
  }
  return value;
}

/** A two-element array, as used for a key with its value. */
function expectPair(value: unknown, path: string): [unknown, unknown] {
  const pair = expectArray(value, path);
  if (pair.length !== 2) return fail(path, "must hold exactly two elements");
  return [pair[0], pair[1]];
}

/**
 * A tag exactly as `tagOf` writes it. Reading it back and writing it again must
 * give the same text, which rules out leading zeros, numbers too big to hold
 * exactly and anything else that is only almost a tag.
 */
function expectTag(value: unknown, path: string): string {
  const tag = expectString(value, path);
  if (!isTag(tag)) return fail(path, "is not a tag as this program writes them");
  return tag;
}

function decodeStamp(value: unknown, path: string): Hlc {
  const stamp = expectObject(value, path, ["wall", "counter", "node"]);
  return {
    wall: expectCount(stamp.wall, `${path}.wall`),
    counter: expectCount(stamp.counter, `${path}.counter`),
    node: expectString(stamp.node, `${path}.node`),
  };
}

function decodeRegister<T>(
  value: unknown,
  path: string,
  readValue: (value: unknown, path: string) => T,
): LwwRegister<T> {
  const register = expectObject(value, path, ["value", "stamp"]);
  return {
    value: readValue(register.value, `${path}.value`),
    stamp: decodeStamp(register.stamp, `${path}.stamp`),
  };
}

/**
 * The keys of a version 1 document, of a version 2 one, which has the frontier as well, of a
 * version 3 one, which has the roster and whether the device is joining besides, of a version 4
 * one, which also has the devices that were retired, and of a version 5 one, which has the tags that were forgotten too.
 */
const CHECKLIST_KEYS = ["format", "version", "adds", "removed", "fields", "digest"];
const SAVED_KEYS = ["format", "version", "adds", "removed", "fields", "frontier", "digest"];
const ROSTER_KEYS = ["format", "version", "adds", "removed", "fields", "frontier", "roster", "joining", "digest"];
const RETIRED_KEYS = ["format", "version", "adds", "removed", "fields", "frontier", "roster", "joining", "retired", "digest"];
const FORGOTTEN_KEYS = [
  "format",
  "version",
  "adds",
  "removed",
  "fields",
  "frontier",
  "roster",
  "joining",
  "retired",
  "cleared",
  "digest",
];

/**
 * A frontier as `encodeSaved` writes it: stamps with one for each device, in order of the
 * devices' names, so that no device is there twice and the text of equal frontiers is equal.
 */
function decodeFrontier(value: unknown, path: string): Frontier {
  const frontier = new Map<string, Hlc>();
  let before: string | undefined;
  expectArray(value, path).forEach((entry, i) => {
    const stamp = decodeStamp(entry, `${path}[${i}]`);
    if (before !== undefined && byCode(before, stamp.node) >= 0) {
      fail(`${path}[${i}].node`, "is not after the one before it, so it is out of order or appears twice");
    }
    before = stamp.node;
    frontier.set(stamp.node, stamp);
  });
  return frontier;
}

function read(text: string): Document {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return fail("$", `not valid JSON (${error instanceof Error ? error.message : "unreadable"})`);
  }

  // The version decides which keys the document must have, so it is looked at first. Anything
  // that is not version 2, 3, 4 or 5 is held to the keys of version 1, and refused for its version below.
  const wanted = isRecord(parsed) ? parsed.version : undefined;
  const keys =
    wanted === FORGOTTEN_VERSION
      ? FORGOTTEN_KEYS
      : wanted === RETIRED_VERSION
        ? RETIRED_KEYS
        : wanted === ROSTER_VERSION
          ? ROSTER_KEYS
          : wanted === SAVED_VERSION
            ? SAVED_KEYS
            : CHECKLIST_KEYS;
  const doc = expectObject(parsed, "$", keys);
  if (doc.format !== FORMAT) fail("$.format", `must be "${FORMAT}"`);
  if (
    doc.version !== VERSION &&
    doc.version !== SAVED_VERSION &&
    doc.version !== ROSTER_VERSION &&
    doc.version !== RETIRED_VERSION &&
    doc.version !== FORGOTTEN_VERSION
  ) {
    fail(
      "$.version",
      `unsupported version ${JSON.stringify(doc.version)}, this reader knows ${VERSION}, ${SAVED_VERSION}, ${ROSTER_VERSION}, ${RETIRED_VERSION} and ${FORGOTTEN_VERSION}`,
    );
  }
  const saved = doc.version !== VERSION;
  const managed = doc.version === ROSTER_VERSION || doc.version === RETIRED_VERSION;
  const forgetting = doc.version === FORGOTTEN_VERSION;

  const adds = new Map<string, string>();
  expectArray(doc.adds, "$.adds").forEach((entry, i) => {
    const [tagValue, idValue] = expectPair(entry, `$.adds[${i}]`);
    const tag = expectTag(tagValue, `$.adds[${i}][0]`);
    const id = expectString(idValue, `$.adds[${i}][1]`);
    if (adds.has(tag)) fail(`$.adds[${i}][0]`, "appears twice");
    adds.set(tag, id);
  });

  const removed = new Set<string>();
  expectArray(doc.removed, "$.removed").forEach((value, i) => {
    const tag = expectTag(value, `$.removed[${i}]`);
    if (removed.has(tag)) fail(`$.removed[${i}]`, "appears twice");
    // A removal only covers adds its device had seen, so it can never name a tag
    // that is not in the adds.
    if (!adds.has(tag)) fail(`$.removed[${i}]`, "removes a tag that was never added");
    removed.add(tag);
  });

  const fields = new Map<string, ItemFields>();
  expectArray(doc.fields, "$.fields").forEach((entry, i) => {
    const [idValue, item] = expectPair(entry, `$.fields[${i}]`);
    const id = expectString(idValue, `$.fields[${i}][0]`);
    if (fields.has(id)) fail(`$.fields[${i}][0]`, "appears twice");
    const path = `$.fields[${i}][1]`;
    const registers = expectObject(item, path, ["text", "done"]);
    fields.set(id, {
      text: decodeRegister(registers.text, `${path}.text`, expectString),
      done: decodeRegister(registers.done, `${path}.done`, expectBoolean),
    });
  });

  // An item can only be added together with its registers, so every add must
  // have them. (The reverse need not hold: registers outlive their adds.)
  let index = 0;
  for (const id of adds.values()) {
    if (!fields.has(id)) fail(`$.adds[${index}][1]`, "adds an item that has no registers");
    index++;
  }

  const items: OrSetState = { adds, removed };
  const state: ChecklistState = { items, fields };

  // A version 1 document has no frontier, because the device that wrote it did not keep one.
  // The newest stamp held from each device is the best that can be said of it, and it is
  // what such a device held, since nothing had been thrown away yet.
  let frontier = frontierOf(state);
  if (saved) {
    frontier = decodeFrontier(doc.frontier, "$.frontier");
    // A device has held every stamp in its checklist, so its frontier cannot be behind one.
    for (const stamp of stampsOf(state)) {
      if (!covers(frontier, stamp)) {
        fail("$.frontier", `is behind ${JSON.stringify(stamp.node)} at ${tagOf(stamp)}, which the checklist holds`);
      }
    }
  }

  // Versions 1 and 2 are what a device that is not managed writes. Versions 3 and 4 have a membership, and it always
  // holds something, since a device that holds nothing has no use for it. Version 5 is for a device that forgot
  // removals, which may be one that is not managed, given a roster by its caller, so its membership may be empty.
  let membership = unmanaged();
  if (managed || forgetting) {
    const members = readMembers(doc.roster);
    if (!members.ok) fail("$.roster", members.error);
    const joining = expectBoolean(doc.joining, "$.joining");
    if (joining && members.roster.size > 0) fail("$.joining", "is true although the device holds a roster, so it is not joining");
    if (managed && !joining && members.roster.size === 0) {
      fail("$.roster", "is empty and the device is not joining, so version 3 has nothing to say about it");
    }
    membership = { roster: members.roster, joining };
    // Version 4 is a version 3 that retired somebody, and nothing else, so it must name at least one device, each on the roster.
    // Version 5 always has the key, and it is empty for a device that retired nobody.
    if (doc.version === RETIRED_VERSION || forgetting) {
      const retired = readMembers(doc.retired, "retired");
      if (!retired.ok) fail("$.retired", retired.error);
      if (doc.version === RETIRED_VERSION && retired.roster.size === 0) {
        fail("$.retired", "is empty, so version 4 has nothing to say about it");
      }
      if (retired.roster.size > 0) membership = { ...membership, retired: retired.roster };
      const problem = membershipProblem(membership);
      if (problem !== undefined) fail("$.retired", problem);
    }
  }

  // Only version 5 has forgotten tags, and it always holds at least one, since a device that forgot nothing writes an older version.
  let forgotten = emptyForgotten();
  if (forgetting) {
    const cleared = readForgotten(doc.cleared, "cleared");
    if (!cleared.ok) fail("$.cleared", cleared.error);
    if (cleared.forgotten.size === 0) fail("$.cleared", "is empty, so version 5 has nothing to say about it");
    forgotten = cleared.forgotten;
  }

  // Checked last, so a document with a visible fault is told apart from one that
  // looks fine but no longer matches what was written (a flipped bit in a value).
  const written = expectString(doc.digest, "$.digest");
  const expected = forgetting
    ? savedDigest(state, frontier, membership, forgotten)
    : managed
      ? savedDigest(state, frontier, membership)
      : saved
        ? savedDigest(state, frontier)
        : digestOf(state);
  if (expected !== written) {
    fail("$.digest", "does not match the content, so the copy is damaged");
  }
  return { state, frontier, membership, forgotten, version: doc.version as number };
}

/**
 * Read a checklist back from text made by `encodeChecklist` or `encodeSaved`.
 *
 * The text may come from a file that was cut short, edited by hand, damaged by
 * the disk or written by something else, so nothing in it is trusted. The
 * reader never throws: it returns either the checklist or a message naming the
 * first thing that was wrong and where, such as `$.fields[2][1].text.stamp.wall`.
 *
 * A device may have saved its checklist under an older version of the layout than the one it
 * writes now, and it must still be able to open it. Reading an older version gives the same
 * answer as a newer one would have, with whatever the older one lacked worked out from the rest.
 */
export function decodeChecklist(text: string): DecodeResult {
  try {
    return { ok: true, ...read(text) };
  } catch (error) {
    if (error instanceof FormatError) return { ok: false, error: error.message };
    throw error;
  }
}
