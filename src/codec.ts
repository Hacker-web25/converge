import type { ChecklistState } from "./checklist";
import type { Hlc } from "./hlc";
import type { LwwRegister } from "./lww";
import { byCode } from "./order";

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
