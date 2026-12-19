import type { ChecklistState, ItemFields } from "./checklist";
import type { Hlc } from "./hlc";
import type { LwwRegister } from "./lww";
import { byCode } from "./order";
import type { OrSetState } from "./orset";

/** Names the kind of document, so a file of something else is not mistaken for a checklist. */
export const FORMAT = "converge-checklist";

/**
 * Version of the layout below. A reader that meets a version it does not know
 * must refuse the data rather than guess at it.
 */
export const VERSION = 1;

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
 *     "fields":  [[itemId, { "text": register, "done": register }], ...] }
 *
 * where a register is `{ "value": ..., "stamp": { "wall", "counter", "node" } }`.
 * Pairs are written as arrays, not as objects keyed by item id, so an id can
 * be any string at all, including `__proto__`.
 */
export function encodeChecklist(state: ChecklistState): string {
  const adds = [...state.items.adds].sort(([a], [b]) => byCode(a, b));
  const removed = [...state.items.removed].sort(byCode);
  const fields = [...state.fields]
    .sort(([a], [b]) => byCode(a, b))
    .map(([id, item]) => [
      id,
      { text: encodeRegister(item.text), done: encodeRegister(item.done) },
    ]);
  return JSON.stringify({ format: FORMAT, version: VERSION, adds, removed, fields });
}

/** What `decodeChecklist` gives back: the checklist, or a reason the text is not one. */
export type DecodeResult =
  | { readonly ok: true; readonly state: ChecklistState }
  | { readonly ok: false; readonly error: string };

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

function read(text: string): ChecklistState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return fail("$", `not valid JSON (${error instanceof Error ? error.message : "unreadable"})`);
  }

  const doc = expectObject(parsed, "$", ["format", "version", "adds", "removed", "fields"]);
  if (doc.format !== FORMAT) fail("$.format", `must be "${FORMAT}"`);
  if (doc.version !== VERSION) {
    fail("$.version", `unsupported version ${JSON.stringify(doc.version)}, this reader knows ${VERSION}`);
  }

  const adds = new Map<string, string>();
  expectArray(doc.adds, "$.adds").forEach((entry, i) => {
    const [tag, id] = expectPair(entry, `$.adds[${i}]`);
    adds.set(expectString(tag, `$.adds[${i}][0]`), expectString(id, `$.adds[${i}][1]`));
  });

  const removed = new Set<string>();
  expectArray(doc.removed, "$.removed").forEach((tag, i) => {
    removed.add(expectString(tag, `$.removed[${i}]`));
  });

  const fields = new Map<string, ItemFields>();
  expectArray(doc.fields, "$.fields").forEach((entry, i) => {
    const [id, item] = expectPair(entry, `$.fields[${i}]`);
    const path = `$.fields[${i}][1]`;
    const registers = expectObject(item, path, ["text", "done"]);
    fields.set(expectString(id, `$.fields[${i}][0]`), {
      text: decodeRegister(registers.text, `${path}.text`, expectString),
      done: decodeRegister(registers.done, `${path}.done`, expectBoolean),
    });
  });

  const items: OrSetState = { adds, removed };
  return { items, fields };
}

/**
 * Read a checklist back from text made by `encodeChecklist`.
 *
 * The text may come from a file that was cut short, edited by hand, damaged by
 * the disk or written by something else, so nothing in it is trusted. The
 * reader never throws: it returns either the checklist or a message naming the
 * first thing that was wrong and where, such as `$.fields[2][1].text.stamp.wall`.
 */
export function decodeChecklist(text: string): DecodeResult {
  try {
    return { ok: true, state: read(text) };
  } catch (error) {
    if (error instanceof FormatError) return { ok: false, error: error.message };
    throw error;
  }
}
