import type { ChecklistState } from "../checklist";
import type { Claim, LockManagerLike } from "./claims";
import { chooseName } from "./choose";
import { Device } from "./device";
import { forgetDevice } from "./keys";
import type { Link } from "./link";
import { adoptCopies, claimOrphans } from "./orphans";
import { MemoryStorage, storageWorks, type ListableStorage, type StorageLike } from "./storage-store";

/** The prefix of every key the tab page keeps its lists under. The demo page uses another, so the two never meet. */
export const TAB_NAMESPACE = "converge-tabs";

/** What a tab needs from the browser. Each is the part of the real thing that is used, so a test can stand in for it. */
export interface TabDeps {
  /** Shared by every tab of the site, as `localStorage` is: where the lists are kept. */
  readonly storage: ListableStorage;
  /** Kept by this tab alone, and through a reload, as `sessionStorage` is: where the tab keeps its name. */
  readonly session: StorageLike;
  /** The browser's `navigator.locks`, if it has them: how tabs hold their names. */
  readonly locks?: LockManagerLike | undefined;
  /** Make a link on the channel that all the tabs share. Called once per device the tab opens. */
  readonly channel: () => Link;
  /** Where the tab's name comes from. Default `Math.random`. */
  readonly random?: () => number;
  /** What the device's clock reads. Default `Date.now`. */
  readonly now?: () => number;
}

/** What a tab found in storage that tabs which are now closed had left. */
interface Found {
  readonly claims: Claim[];
  readonly state: ChecklistState | undefined;
  readonly adopted: readonly string[];
  readonly unreadable: readonly string[];
}

const NOTHING_FOUND: Found = { claims: [], state: undefined, adopted: [], unreadable: [] };

/**
 * One browser tab, as one device of the shared checklist. It picks a name that no other open
 * tab has, opens a device under that name on the shared channel, and keeps the device's
 * lists in the browser's storage.
 *
 * A tab that is closed leaves its lists in storage. The next tab to open takes them over:
 * it merges the lists of every tab that is no longer open into its own, and once its own
 * copies are saved it deletes theirs, so the lists do not pile up. A list that cannot be
 * read is left where it is.
 *
 * If the browser will not keep anything in its storage, the tab still works: the device
 * keeps its lists in memory, shares them with the other tabs while it is open, and
 * `remembers` is false so the page can say so.
 */
export class TabSession {
  /** Open a tab. Rejects only if no free name can be found, which takes twenty draws in a row going wrong. */
  static async open(deps: TabDeps): Promise<TabSession> {
    const chosen = await chooseName(deps.session, deps.locks, deps.random ?? Math.random);
    const found = await TabSession.collect(deps, chosen.name);
    try {
      const { device, remembers } = TabSession.openDevice(deps, chosen.name, found.state);
      // Only once the tab's own copies hold what was found is it safe to delete the copies it came from,
      // and only if those are real copies: a tab running on memory has saved nothing.
      if (remembers) {
        for (const name of found.adopted) {
          try {
            forgetDevice(deps.storage, TAB_NAMESPACE, name);
          } catch {
            // Left behind, they are taken over again by the next tab, and merging them again changes nothing.
          }
        }
      }
      device.greet();
      return new TabSession(deps, device, chosen.claim, remembers, found.adopted, found.unreadable);
    } catch (error) {
      chosen.claim?.release();
      throw error;
    } finally {
      for (const claim of found.claims) claim.release();
    }
  }

  /** Claim and read the lists of the tabs that are closed. Finds nothing where that cannot be told or read. */
  private static async collect(deps: TabDeps, own: string): Promise<Found> {
    if (!deps.locks || !storageWorks(deps.storage)) return NOTHING_FOUND;
    let claims: Claim[] = [];
    try {
      claims = await claimOrphans(deps.storage, TAB_NAMESPACE, deps.locks, own);
      const { state, adopted, unreadable } = adoptCopies(
        deps.storage,
        TAB_NAMESPACE,
        claims.map((claim) => claim.name),
      );
      return { claims, state: adopted.length > 0 ? state : undefined, adopted, unreadable };
    } catch {
      for (const claim of claims) claim.release();
      return NOTHING_FOUND;
    }
  }

  /** Open the device on the real storage, or, if that cannot be used, on one that lasts as long as the tab. */
  private static openDevice(
    deps: TabDeps,
    name: string,
    initial: ChecklistState | undefined,
  ): { device: Device; remembers: boolean } {
    const make = (storage: ListableStorage): Device => {
      const link = deps.channel();
      try {
        return new Device({
          id: name,
          storage,
          link,
          namespace: TAB_NAMESPACE,
          ...(deps.now ? { now: deps.now } : {}),
          ...(initial ? { initial } : {}),
        });
      } catch (error) {
        link.close();
        throw error;
      }
    };
    if (storageWorks(deps.storage)) {
      try {
        // Reading what was saved can fail even where writing works, so opening is part of the test.
        return { device: make(deps.storage), remembers: true };
      } catch {
        // fall through to memory
      }
    }
    return { device: make(new MemoryStorage()), remembers: false };
  }

  private current: Device;
  private claim: Claim | undefined;

  private constructor(
    private readonly deps: TabDeps,
    device: Device,
    claim: Claim | undefined,
    /** False when the tab could not use the browser's storage, so what it holds is gone when it closes. */
    readonly remembers: boolean,
    /** The tabs that were closed whose lists this tab took over when it opened. */
    readonly adopted: readonly string[],
    /** The closed tabs that have something saved which could not be read, and was left where it is. */
    readonly unreadable: readonly string[],
  ) {
    this.current = device;
    this.claim = claim;
  }

  /** The tab's device. Always read it from here: it can be replaced, as when a tab has to change its name. */
  get device(): Device {
    return this.current;
  }

  /** The name this tab's device goes by. */
  get name(): string {
    return this.current.id;
  }

  /** Close the device, let go of the name, and stop sharing. The tab's lists stay in storage for the next tab to take. */
  close(): void {
    this.current.close();
    this.claim?.release();
    this.claim = undefined;
  }
}
