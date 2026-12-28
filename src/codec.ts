import { stampsOf, type ChecklistState, type ItemFields } from "./checklist";
import { digestOf, fingerprintOf } from "./digest";
import { canonicalFrontier, covers, dominates, frontierOf, type Frontier } from "./frontier";
import type { Hlc } from "./hlc";
import type { LwwRegister } from "./lww";
import { byCode } from "./order";
import { parseTag, tagOf, type OrSetState } from "./orset";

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
 * The digest of a saved document: a fingerprint of the checklist's digest and of the frontier,
 * so damage to either one shows.
 */
function savedDigest(state: ChecklistState, frontier: Frontier): string {
  return fingerprintOf(`${digestOf(state)}:${canonicalFrontier(frontier)}`);
}

/**
 * Write what a device saves: its checklist and its frontier, the newest stamp it has held from
 * each device. The frontier has to be at least as far on as the checklist, which it always is for
 * a device that keeps it up to date, and this throws a `RangeError` when it is not, because the
 * reader would refuse such a document.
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
 */
export function encodeSaved(state: ChecklistState, frontier: Frontier): string {
  if (!dominates(frontier, frontierOf(state))) {
    throw new RangeError("the frontier is behind a stamp in the checklist");
  }
  const stamps = [...frontier.values()].sort((a, b) => byCode(a.node, b.node)).map(encodeStamp);
  const digest = savedDigest(state, frontier);
  return JSON.stringify({ format: FORMAT, version: SAVED_VERSION, ...encodeBody(state), frontier: stamps, digest });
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
      readonly version: number;
    }
  | { readonly ok: false; readonly error: string };

/** What the reader finds in a document. */
interface Document {
  readonly state: ChecklistState;
  readonly frontier: Frontier;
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
  const stamp = parseTag(tag);
  if (!stamp || !Number.isSafeInteger(stamp.wall) || !Number.isSafeInteger(stamp.counter) || tagOf(stamp) !== tag) {
    return fail(path, "is not a tag as this program writes them");
  }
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

/** The keys of a version 1 document, and of a version 2 one, which has the frontier as well. */
const CHECKLIST_KEYS = ["format", "version", "adds", "removed", "fields", "digest"];
const SAVED_KEYS = ["format", "version", "adds", "removed", "fields", "frontier", "digest"];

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
  // that is not version 2 is held to the keys of version 1, and refused for its version below.
  const saved = isRecord(parsed) && parsed.version === SAVED_VERSION;
  const doc = expectObject(parsed, "$", saved ? SAVED_KEYS : CHECKLIST_KEYS);
  if (doc.format !== FORMAT) fail("$.format", `must be "${FORMAT}"`);
  if (doc.version !== VERSION && doc.version !== SAVED_VERSION) {
    fail(
      "$.version",
      `unsupported version ${JSON.stringify(doc.version)}, this reader knows ${VERSION} and ${SAVED_VERSION}`,
    );
  }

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

  // Checked last, so a document with a visible fault is told apart from one that
  // looks fine but no longer matches what was written (a flipped bit in a value).
  const written = expectString(doc.digest, "$.digest");
  if ((saved ? savedDigest(state, frontier) : digestOf(state)) !== written) {
    fail("$.digest", "does not match the content, so the copy is damaged");
  }
  return { state, frontier, version: saved ? SAVED_VERSION : VERSION };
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
