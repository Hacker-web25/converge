import type { Hlc } from "../../src/hlc";
import type { ChecklistLog, WriteRecord } from "./checklist-sim";

/** Is stamp `a` newer than stamp `b`? Written out here on purpose, apart from the library. */
export function newer(a: Hlc, b: Hlc): boolean {
  if (a.wall !== b.wall) return a.wall > b.wall;
  if (a.counter !== b.counter) return a.counter > b.counter;
  return a.node > b.node;
}

/** The value of the newest write in a log, or undefined if there were none. */
export function newestValue<T>(writes: readonly WriteRecord<T>[] | undefined): T | undefined {
  let best: WriteRecord<T> | undefined;
  for (const write of writes ?? []) {
    if (!best || newer(write.stamp, best.stamp)) best = write;
  }
  return best?.value;
}

/**
 * What the final checklist must contain, worked out from the log alone:
 * an item is present if some add of it was never covered by a removal, and
 * each field holds the newest write ever made to it.
 */
export function expectedItems(log: ChecklistLog) {
  const present = new Set<string>();
  for (const [tag, id] of log.adds) {
    if (!log.covered.has(tag)) present.add(id);
  }
  return [...present]
    .sort()
    .map((id) => ({
      id,
      text: newestValue(log.texts.get(id)),
      done: newestValue(log.dones.get(id)),
    }));
}
