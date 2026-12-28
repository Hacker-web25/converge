import { emptyChecklist, mergeChecklists, type ChecklistState } from "../checklist";
import { emptyFrontier, mergeFrontiers, type Frontier } from "../frontier";
import { loadChecklist } from "../persist";
import { claimName, type Claim, type LockManagerLike } from "./claims";
import { deviceCopies, storedDevices } from "./keys";
import type { ListableStorage, StorageLike } from "./storage-store";
import { isTabName } from "./tabname";

/**
 * Take hold of the tabs' saved lists that no open tab uses. A tab that is closed leaves
 * its two copies in storage under its name, and the name is free once the browser has
 * taken back its lock, so a name that is stored and not held belongs to a tab that has
 * gone. Each name found is claimed, as a tab's own would be, so that two tabs that open at
 * once do not both pick up the same list, and the claim is kept until the caller lets go.
 *
 * Only names that look like a tab's are looked at, so the demo's phone and laptop, and
 * anything else kept in the same storage, are left alone. `own` is the calling tab's name.
 * If the browser will not do locks, nothing is claimed and the error is let through: with
 * no way to tell a closed tab from an open one, nothing can be called left behind.
 */
export async function claimOrphans(
  storage: ListableStorage,
  namespace: string,
  locks: LockManagerLike,
  own: string,
): Promise<Claim[]> {
  const claims: Claim[] = [];
  try {
    for (const name of storedDevices(storage, namespace)) {
      if (name === own || !isTabName(name)) continue;
      const claim = await claimName(locks, name);
      if (claim) claims.push(claim);
    }
  } catch (error) {
    for (const claim of claims) claim.release();
    throw error;
  }
  return claims;
}

/** What was read from the lists that closed tabs left behind. */
export interface Adoption {
  /** Everything the readable lists held, merged into one. */
  readonly state: ChecklistState;
  /** The newest stamp those tabs held from each device, joined. It can be ahead of what `state` shows. */
  readonly frontier: Frontier;
  /** The tabs whose lists were read and are in `state`. Once `state` is saved, their copies are no longer needed. */
  readonly adopted: readonly string[];
  /** The tabs that have something saved which could not be read at all. Their copies are not touched. */
  readonly unreadable: readonly string[];
}

/**
 * Read the saved lists of these tabs and merge them, and join what they had seen. Merging cannot lose an edit, and it
 * does not matter in what order the lists are merged or how often. A list with one damaged
 * copy is still read from its good copy. A list with no readable copy is reported and not
 * counted as adopted, so that whoever uses the result does not throw away something that
 * nobody could read. This only reads: nothing is written or deleted here.
 */
export function adoptCopies(storage: StorageLike, namespace: string, names: readonly string[]): Adoption {
  let state = emptyChecklist();
  let frontier = emptyFrontier();
  const adopted: string[] = [];
  const unreadable: string[] = [];
  for (const name of names) {
    const loaded = loadChecklist(deviceCopies(storage, namespace, name));
    if (loaded.outcome === "unreadable") {
      unreadable.push(name);
      continue;
    }
    state = mergeChecklists(state, loaded.state);
    frontier = mergeFrontiers(frontier, loaded.frontier);
    adopted.push(name);
  }
  return { state, frontier, adopted, unreadable };
}
