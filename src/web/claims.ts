import { isTabName } from "./tabname";

/**
 * The part of the browser's `navigator.locks` that claiming a name needs. A real
 * `LockManager` fits, and so does a stand-in in a test.
 */
export interface LockManagerLike {
  request(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => unknown): Promise<unknown>;
  query?(): Promise<{ held?: ReadonlyArray<{ name?: string | undefined }> | undefined }>;
}

/** Every lock a tab takes has this in front of its name, so other locks on the same site are not mistaken for tabs. */
export const LOCK_PREFIX = "converge-tab:";

/** A name held for as long as the tab lives, or until `release`. */
export interface Claim {
  readonly name: string;
  /** Let the name go. Calling it again does nothing. */
  release(): void;
}

/**
 * Take a name, if nobody has it. The browser gives a lock to one holder at a time and
 * takes it back when the holder's page is closed or crashes, so a name that is held
 * belongs to a tab that is open, and one that is not held belongs to nobody. Gives
 * `undefined` when somebody holds it. Rejects if the browser will not do locks at all
 * (they need a secure page), which is not the same as the name being taken.
 */
export function claimName(locks: LockManagerLike, name: string): Promise<Claim | undefined> {
  return new Promise((resolve, reject) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    locks
      .request(LOCK_PREFIX + name, { ifAvailable: true }, (lock) => {
        if (lock === null || lock === undefined) {
          resolve(undefined);
          return undefined;
        }
        resolve({ name, release: () => release() });
        return held; // the lock is kept until this settles
      })
      // Once the claim is made this does nothing, so a rejection only counts when it came first.
      .catch(reject);
  });
}

/**
 * The names of the tabs that are open right now, or `undefined` when the browser cannot
 * list its locks. Anything that is not a tab's lock is left out.
 */
export async function openTabNames(locks: LockManagerLike): Promise<string[] | undefined> {
  if (!locks.query) return undefined;
  try {
    const { held } = await locks.query();
    const names = new Set<string>();
    for (const lock of held ?? []) {
      const name = lock.name;
      if (typeof name !== "string" || !name.startsWith(LOCK_PREFIX)) continue;
      const tab = name.slice(LOCK_PREFIX.length);
      if (isTabName(tab)) names.add(tab);
    }
    return [...names];
  } catch {
    return undefined;
  }
}
