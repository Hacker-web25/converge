import { emptyChecklist, mergeChecklists, type ChecklistState } from "./checklist";
import { decodeChecklist, encodeChecklist } from "./codec";
import type { Store } from "./store";

function needCopies(copies: readonly Store[]): void {
  if (copies.length === 0) throw new RangeError("at least one store is needed");
}

/**
 * Save a checklist to every copy, one after the other, in the order given.
 *
 * A store can be cut short by a crash part way through a write, leaving a
 * half-written document. Writing the copies strictly one at a time means a
 * crash can only ever damage the copy being written; every other copy is
 * still a complete document, either the previous one or the new one. With two
 * copies there is therefore always at least one good copy to load.
 *
 * If a write fails, the error is rethrown at once and the remaining copies are
 * left alone. The failed copy may now be damaged, and writing the next one too
 * would put two copies at risk at the same time.
 */
export function saveChecklist(copies: readonly Store[], state: ChecklistState): void {
  needCopies(copies);
  const text = encodeChecklist(state);
  for (const copy of copies) copy.write(text);
}

/** What was found in one copy. */
export type CopyReport =
  | { readonly status: "missing" }
  | { readonly status: "ok" }
  | { readonly status: "damaged"; readonly error: string };

/**
 * How loading went:
 *
 * - `fresh`       nothing was ever saved: every copy is missing
 * - `ok`          at least one copy was read, and none was damaged
 * - `recovered`   at least one copy was read, but another was damaged
 * - `unreadable`  something is stored but none of it could be read
 *
 * On `unreadable` the returned checklist is empty. The caller must not save it
 * over what is there: the damaged copies may still be worth keeping or looking at.
 */
export type LoadOutcome = "fresh" | "ok" | "recovered" | "unreadable";

export interface LoadResult {
  readonly state: ChecklistState;
  readonly outcome: LoadOutcome;
  /** One report per copy, in the order the copies were given. */
  readonly copies: readonly CopyReport[];
}

/**
 * Load a checklist from its copies.
 *
 * Every copy that can be read is merged into the result. Copies saved by the
 * same device are older and newer versions of one checklist, and merging them
 * gives the newest. That is the same operation that joins any two devices'
 * checklists, so it also copes with copies that differ in other ways. A damaged
 * or missing copy is skipped and reported, never trusted, and never rewritten
 * here: loading only reads.
 *
 * Errors thrown by a store's `read` (a permission problem, a failing disk) are
 * not data damage and are not caught.
 */
export function loadChecklist(copies: readonly Store[]): LoadResult {
  needCopies(copies);
  let state = emptyChecklist();
  const reports: CopyReport[] = [];
  for (const copy of copies) {
    const text = copy.read();
    if (text === undefined) {
      reports.push({ status: "missing" });
      continue;
    }
    const decoded = decodeChecklist(text);
    if (decoded.ok) {
      state = mergeChecklists(state, decoded.state);
      reports.push({ status: "ok" });
    } else {
      reports.push({ status: "damaged", error: decoded.error });
    }
  }
  const good = reports.filter((report) => report.status === "ok").length;
  const damaged = reports.filter((report) => report.status === "damaged").length;
  const outcome: LoadOutcome =
    good > 0 ? (damaged > 0 ? "recovered" : "ok") : damaged > 0 ? "unreadable" : "fresh";
  return { state, outcome, copies: reports };
}
