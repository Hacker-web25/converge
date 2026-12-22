import { claimName, type Claim, type LockManagerLike } from "./claims";
import { storedDevices } from "./keys";
import type { ListableStorage } from "./storage-store";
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
