import type { Claim, LockManagerLike } from "./claims";
import { chooseName } from "./choose";
import { Device } from "./device";
import type { Link } from "./link";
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

/**
 * One browser tab, as one device of the shared checklist. It picks a name that no other open
 * tab has, opens a device under that name on the shared channel, and keeps the device's
 * lists in the browser's storage.
 *
 * If the browser will not keep anything in its storage, the tab still works: the device
 * keeps its lists in memory, shares them with the other tabs while it is open, and
 * `remembers` is false so the page can say so.
 */
export class TabSession {
  /** Open a tab. Rejects only if no free name can be found, which takes twenty draws in a row going wrong. */
  static async open(deps: TabDeps): Promise<TabSession> {
    const chosen = await chooseName(deps.session, deps.locks, deps.random ?? Math.random);
    try {
      const { device, remembers } = TabSession.openDevice(deps, chosen.name);
      device.greet();
      return new TabSession(deps, device, chosen.claim, remembers);
    } catch (error) {
      chosen.claim?.release();
      throw error;
    }
  }

  /** Open the device on the real storage, or, if that cannot be used, on one that lasts as long as the tab. */
  private static openDevice(deps: TabDeps, name: string): { device: Device; remembers: boolean } {
    const make = (storage: ListableStorage): Device => {
      const link = deps.channel();
      try {
        return new Device({ id: name, storage, link, namespace: TAB_NAMESPACE, ...(deps.now ? { now: deps.now } : {}) });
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
