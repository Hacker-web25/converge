import type { StorageLike } from "./storage-store";
import { isTabName, makeTabName } from "./tabname";

/** Where a tab keeps its name. This goes in `sessionStorage`, which a reload keeps and another tab does not share. */
export const NAME_KEY = "converge-tab:name";

/** A tab's name, and whether it is the one the tab already had. */
export interface TabName {
  readonly name: string;
  /** True when the name was found saved, as after a reload; false when it was just made. */
  readonly remembered: boolean;
}

/** Save a tab's name under `NAME_KEY`. Says whether it could: some browsers refuse every write. */
export function rememberName(session: StorageLike, name: string): boolean {
  try {
    session.setItem(NAME_KEY, name);
    return true;
  } catch {
    return false;
  }
}

/**
 * The name this tab had before it was reloaded, or a new one, saved for next time.
 * A saved value that is not a tab name (damaged, or from some other version) is not
 * trusted and is replaced. If the browser will not let the tab read or write what it
 * keeps, it still gets a name; it only cannot keep it across a reload.
 */
export function tabNameFor(session: StorageLike, random: () => number): TabName {
  let saved: string | null = null;
  try {
    saved = session.getItem(NAME_KEY);
  } catch {
    saved = null;
  }
  if (isTabName(saved)) return { name: saved, remembered: true };
  const name = makeTabName(random);
  rememberName(session, name);
  return { name, remembered: false };
}
