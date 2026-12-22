import { claimName, type Claim, type LockManagerLike } from "./claims";
import { rememberName, tabNameFor } from "./remembered";
import type { StorageLike } from "./storage-store";
import { makeTabName } from "./tabname";

/** The name a tab will use, and what it did to get it. */
export interface ChosenName {
  readonly name: string;
  /** The hold on the name, kept until it is released. Undefined when names cannot be held here. */
  readonly claim: Claim | undefined;
  /** True when the name is the one the tab had before a reload. */
  readonly remembered: boolean;
  /** How many names were found to be held by other tabs before this one was free. */
  readonly taken: number;
}

/** How many new names to try before giving up. Each is a fresh draw out of about two billion. */
export const NAME_ATTEMPTS = 20;

/**
 * Pick the name for this tab and hold it. The tab asks for the name it had before a
 * reload, which its `sessionStorage` kept. If another tab holds that name, as happens
 * when the browser copies a tab (a duplicate starts with its parent's session storage),
 * this tab draws new names until it finds one that is free, and keeps that for next time.
 *
 * Where the browser cannot hold names (no locks, or a page that is not allowed them), the
 * tab gets a name all the same, with no claim, and the device's own check for a second
 * tab with the same name is what guards it.
 */
export async function chooseName(
  session: StorageLike,
  locks: LockManagerLike | undefined,
  random: () => number,
  attempts: number = NAME_ATTEMPTS,
): Promise<ChosenName> {
  const first = tabNameFor(session, random);
  if (!locks) return { name: first.name, claim: undefined, remembered: first.remembered, taken: 0 };

  let taken = 0;
  let name = first.name;
  for (let attempt = 0; attempt <= attempts; attempt++) {
    let claim: Claim | undefined;
    try {
      claim = await claimName(locks, name);
    } catch {
      // Locks do not work here. That says nothing about whether the name is taken.
      return { name: first.name, claim: undefined, remembered: first.remembered, taken: 0 };
    }
    if (claim) {
      const kept = attempt === 0 && first.remembered;
      if (attempt > 0) rememberName(session, name);
      return { name, claim, remembered: kept, taken };
    }
    taken++;
    name = makeTabName(random);
  }
  throw new Error(`could not find a tab name that nobody else has, after ${attempts + 1} tries`);
}
