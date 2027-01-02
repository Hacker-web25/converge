import { emptyChecklist, mergeChecklists, type ChecklistState } from "./checklist";
import { decodeChecklist, encodeSaved } from "./codec";
import { canonicalForm } from "./digest";
import { emptyForgotten, mergeForgotten, sameForgotten, type Forgotten } from "./forgotten";
import { emptyFrontier, frontierOf, mergeFrontiers, sameFrontier, type Frontier } from "./frontier";
import { mergeMemberships, sameMembership, unmanaged, type Membership } from "./roster";
import type { Store } from "./store";

function needCopies(copies: readonly Store[]): void {
  if (copies.length === 0) throw new RangeError("at least one store is needed");
}

/** What a copy holds, if it holds a complete document that passes every check. */
function readable(
  copy: Store,
): { state: ChecklistState; frontier: Frontier; membership: Membership; forgotten: Forgotten } | undefined {
  const text = copy.read();
  if (text === undefined) return undefined;
  const decoded = decodeChecklist(text);
  return decoded.ok
    ? { state: decoded.state, frontier: decoded.frontier, membership: decoded.membership, forgotten: decoded.forgotten }
    : undefined;
}

/**
 * Save a checklist, its frontier and what the device keeps about who counts to every copy, one after the
 * other. The frontier is the newest stamp the device has held from each device, which can be further on than
 * the checklist (see `Frontier`). Without one, the frontier of the checklist is saved. The membership is the
 * roster the device holds and whether it is still waiting for one (see `Membership`), and a device that is
 * not managed has none to give. A device that has a roster saves it with the list in the same document, so a
 * roster that a device has told anyone of was in a copy before it was told, as a list is (see `Peer`).
 *
 * A store can be cut short by a crash part way through a write, leaving a
 * half-written document. Writing the copies strictly one at a time means a
 * crash can only ever damage the copy being written, and the rule for the
 * order is that a copy is only overwritten while another copy still holds
 * everything the device has so far.
 *
 * That needs more than "write them in the same order every time". A crash can
 * leave the second copy damaged, or old, and the first one good; if the next
 * save began with the first copy again, a second crash would leave nothing
 * that is both readable and up to date. So every save first looks at what each
 * copy holds and works out what the device has: everything the readable copies
 * hold together. Copies that are damaged, missing or behind are written first,
 * since they have nothing to lose, and the copies that are up to date are left
 * alone until those have been replaced. A copy is behind when its list, its
 * frontier or its membership is. Copies in the same state keep the order
 * they were given in. This reads and decodes every copy on each save.
 *
 * The tags the device forgot (see `Peer.clear`) are saved in the same document as the list, so that no copy holds
 * a list that has forgotten a removal without the memory of it. A copy that lacks a tag the others hold is behind,
 * like one that lacks a name on the roster, and is written first. Unlike the roster, the tags may shrink: a device
 * keeps only the newest few (`PeerOptions.maxCleared`), so a save that lets go of the oldest is not refused. A caller
 * that does not pass them saves a device that remembers nothing, so whoever saves for a `Peer` passes `Peer.forgotten()`.
 *
 * A save may not take anything off the roster a copy holds, make a device that a copy says is joining look as
 * if it never was, or make a device that a copy retired count again: a device that forgot its roster would deal
 * with everyone and take lists it must not take, one that forgot a retirement would wait for a device that the
 * others stopped waiting for, and nothing else would show either. Such a save throws a `RangeError` and writes
 * nothing. A device that holds what it loaded and only adds to it never meets this.
 *
 * If a write fails, the error is rethrown at once and the remaining copies are
 * left alone: the failed copy may now be damaged, and writing the next one too
 * would put two copies at risk at the same time.
 *
 * With a single copy there is nothing to protect it, and the very first save
 * has no good copy either: a crash then can leave nothing readable, though
 * there was nothing to lose.
 */
export function saveChecklist(
  copies: readonly Store[],
  state: ChecklistState,
  frontier: Frontier = frontierOf(state),
  membership: Membership = unmanaged(),
  forgotten: Forgotten = emptyForgotten(),
): void {
  needCopies(copies);
  const text = encodeSaved(state, frontier, membership, forgotten);
  const held = copies.map(readable);
  // What the device has is the checklist, the frontier, the membership and the tags it forgot, and a copy can
  // be behind in any of them: a frontier can move on while the checklist stays the same, once data can be thrown away,
  // and a roster can grow while neither changes.
  let newest = emptyChecklist();
  let newestFrontier = emptyFrontier();
  let newestMembership = unmanaged();
  let newestForgotten = emptyForgotten();
  for (const copy of held) {
    if (!copy) continue;
    newest = mergeChecklists(newest, copy.state);
    newestFrontier = mergeFrontiers(newestFrontier, copy.frontier);
    newestMembership = mergeMemberships(newestMembership, copy.membership);
    newestForgotten = mergeForgotten(newestForgotten, copy.forgotten);
  }
  if (!sameMembership(mergeMemberships(membership, newestMembership), membership)) {
    throw new RangeError(
      "the membership to save is behind what a copy holds, so saving it would forget the roster or make a retired device count again",
    );
  }
  const target = canonicalForm(newest);

  const upToDate: Store[] = [];
  const behind: Store[] = [];
  copies.forEach((copy, index) => {
    const holds = held[index];
    const current =
      holds &&
      canonicalForm(holds.state) === target &&
      sameFrontier(holds.frontier, newestFrontier) &&
      sameMembership(holds.membership, newestMembership) &&
      sameForgotten(holds.forgotten, newestForgotten);
    (current ? upToDate : behind).push(copy);
  });
  for (const copy of [...behind, ...upToDate]) copy.write(text);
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
  /**
   * The newest stamp the device held from each device, joined over every copy that could be
   * read. Never behind the checklist. A copy saved before there were frontiers has the
   * frontier of its checklist.
   */
  readonly frontier: Frontier;
  /**
   * What the device kept about who counts, joined over every copy that could be read: the roster is
   * the union of the copies' rosters, and the device is still joining only while that roster is empty
   * and a copy says it was (see `mergeMemberships`). A copy saved before there were rosters, and one a
   * device that is not managed saved, says nobody and not joining.
   */
  readonly membership: Membership;
  /**
   * The tags of the removals the device forgot, joined over every copy that could be read, so a tag that only
   * one copy holds is found. A copy saved before version 5, and one saved by a device that forgot nothing, has none.
   * It can hold more than a device keeps (`PeerOptions.maxCleared`), since copies that were cut short may hold tags
   * that the last complete save let go of; the device keeps the newest when it starts.
   */
  readonly forgotten: Forgotten;
  readonly outcome: LoadOutcome;
  /** One report per copy, in the order the copies were given. */
  readonly copies: readonly CopyReport[];
  /**
   * The version of the layout each copy was written in, in the order the copies were given, or
   * undefined for a copy that is missing or damaged. A copy in an older version is read as it
   * always was and is not rewritten here, since loading only reads; the next save writes every
   * copy in the newest version.
   */
  readonly versions: readonly (number | undefined)[];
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
  let frontier = emptyFrontier();
  let membership = unmanaged();
  let forgotten = emptyForgotten();
  const reports: CopyReport[] = [];
  const versions: (number | undefined)[] = [];
  for (const copy of copies) {
    const text = copy.read();
    if (text === undefined) {
      reports.push({ status: "missing" });
      versions.push(undefined);
      continue;
    }
    const decoded = decodeChecklist(text);
    if (decoded.ok) {
      state = mergeChecklists(state, decoded.state);
      frontier = mergeFrontiers(frontier, decoded.frontier);
      membership = mergeMemberships(membership, decoded.membership);
      forgotten = mergeForgotten(forgotten, decoded.forgotten);
      reports.push({ status: "ok" });
      versions.push(decoded.version);
    } else {
      reports.push({ status: "damaged", error: decoded.error });
      versions.push(undefined);
    }
  }
  const good = reports.filter((report) => report.status === "ok").length;
  const damaged = reports.filter((report) => report.status === "damaged").length;
  const outcome: LoadOutcome =
    good > 0 ? (damaged > 0 ? "recovered" : "ok") : damaged > 0 ? "unreadable" : "fresh";
  return { state, frontier, membership, forgotten, outcome, copies: reports, versions };
}
