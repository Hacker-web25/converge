import type { ChecklistState } from "../checklist";
import type { Frontier } from "../frontier";
import { openTabNames, type Claim, type LockManagerLike } from "./claims";
import { chooseName } from "./choose";
import { Device, SaveFailure, type ClockTrouble } from "./device";
import { checkItemText } from "./itemtext";
import { removedItems, type ItemView } from "./itemviews";
import { forgetDevice } from "./keys";
import type { Link } from "./link";
import { adoptCopies, claimOrphans } from "./orphans";
import { NAME_KEY } from "./remembered";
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
  /** How far ahead of its own clock the device lets another device's changes be stamped, in ms. Default: see `DeviceOptions.maxDrift`. */
  readonly maxDrift?: number;
}

/** Why an edit was not made. */
export type Refusal =
  /** There was nothing to add or change to: the text was empty. */
  | "empty"
  /** The text is longer than an item may be. */
  | "too-long"
  /** The edit would change nothing: the item already says that, or is already in that state. */
  | "unchanged"
  /** The item is not there, or not in the state the edit needs: it was removed (or restored) in the meantime. */
  | "missing"
  /** The browser would not keep the change, so it was not made. */
  | "not-saved";

/** What an edit came to. `id` is the id of the item an `add` made. */
export type EditResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly refusal: Refusal; readonly message: string };

/** Everything a page needs to draw a tab. */
export interface TabView {
  /** The name this tab's device goes by. */
  readonly name: string;
  /** What the tab shows: the items on the list, oldest first. */
  readonly items: ItemView[];
  /** Items that were removed here or elsewhere and can be restored, oldest first. */
  readonly removed: ItemView[];
  /** The first 8 hex digits of the fingerprint of everything the tab holds: equal lists, equal digits. */
  readonly digest: string;
  /** False when the browser would not keep the tab's list, so it is gone when the tab closes. */
  readonly remembers: boolean;
  /** The tabs that were closed whose lists this tab took over when it opened. */
  readonly adopted: readonly string[];
  /** Closed tabs whose saved list could not be read, and was left where it is. */
  readonly unreadable: readonly string[];
  /** Why the last change was not made or not kept, if it was not; gone once a change works. */
  readonly error: string | undefined;
  /** How many tabs are open, this one included, or undefined where the browser cannot say. */
  readonly tabs: number | undefined;
  /** The name this tab had before it had to change it, because another tab was using it too. */
  readonly renamedFrom: string | undefined;
  /** Devices whose clocks are too far from this tab's: the ones it left out, and the ones that left it out. */
  readonly clock: ClockTrouble;
}

const refused = (refusal: Refusal, message: string): EditResult => ({ ok: false, refusal, message });
const done = (id: string): EditResult => ({ ok: true, id });

/** What a tab found in storage that tabs which are now closed had left. */
interface Found {
  readonly claims: Claim[];
  readonly state: ChecklistState | undefined;
  readonly frontier: Frontier | undefined;
  readonly adopted: readonly string[];
  readonly unreadable: readonly string[];
}

const NOTHING_FOUND: Found = { claims: [], state: undefined, frontier: undefined, adopted: [], unreadable: [] };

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
    let tab: TabSession | undefined;
    try {
      const { device, remembers } = TabSession.openDevice(deps, chosen.name, found.state, found.frontier, () => tab?.nameClashed());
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
      tab = new TabSession(deps, device, chosen.claim, remembers, found.adopted, found.unreadable);
      return tab;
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
      const { state, frontier, adopted, unreadable } = adoptCopies(
        deps.storage,
        TAB_NAMESPACE,
        claims.map((claim) => claim.name),
      );
      return {
        claims,
        state: adopted.length > 0 ? state : undefined,
        frontier: adopted.length > 0 ? frontier : undefined,
        adopted,
        unreadable,
      };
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
    initialFrontier: Frontier | undefined,
    onClash: () => void,
  ): { device: Device; remembers: boolean } {
    const make = (storage: ListableStorage): Device => {
      const link = deps.channel();
      try {
        return new Device({
          id: name,
          storage,
          link,
          namespace: TAB_NAMESPACE,
          onClash,
          ...(deps.now ? { now: deps.now } : {}),
          ...(deps.maxDrift === undefined ? {} : { maxDrift: deps.maxDrift }),
          ...(initial ? { initial } : {}),
          ...(initialFrontier ? { initialFrontier } : {}),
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
  private closed = false;
  private renaming: Promise<void> | undefined;
  private renamedFrom: string | undefined;
  private editError: string | undefined;
  private tabCount: number | undefined;
  private readonly listeners = new Set<() => void>();
  private unwatch: () => void;

  private constructor(
    private readonly deps: TabDeps,
    device: Device,
    claim: Claim | undefined,
    private keeps: boolean,
    /** The tabs that were closed whose lists this tab took over when it opened. */
    readonly adopted: readonly string[],
    /** The closed tabs that have something saved which could not be read, and was left where it is. */
    readonly unreadable: readonly string[],
  ) {
    this.current = device;
    this.claim = claim;
    this.unwatch = device.subscribe(() => this.notify());
  }

  /** False when the tab could not use the browser's storage, so what it holds is gone when it closes. */
  get remembers(): boolean {
    return this.keeps;
  }

  /** The tab's device. Always read it from here: it can be replaced, as when a tab has to change its name. */
  get device(): Device {
    return this.current;
  }

  /** The name this tab's device goes by. */
  get name(): string {
    return this.current.id;
  }

  /** The item on this tab's list with this id, if it is there. */
  private shown(id: string) {
    return this.current.items().find((item) => item.id === id);
  }

  /** Run an edit and remember how it went: a text that was too long or a change that was not kept is shown until a change works. */
  private run(edit: () => EditResult): EditResult {
    const before = this.editError;
    const result = edit();
    if (result.ok) this.editError = undefined;
    else if (result.refusal === "too-long" || result.refusal === "not-saved") this.editError = result.message;
    // An edit that worked has told the listeners already, through the device; an error appearing or going away has not.
    if (this.editError !== before) this.notify();
    return result;
  }

  /** Make a change to the device. A change the browser would not keep is reported, and not made. */
  private change(make: () => string): EditResult {
    try {
      return done(make());
    } catch (error) {
      if (error instanceof SaveFailure) return refused("not-saved", error.message);
      throw error;
    }
  }

  /** Add an item to the list. The text is trimmed, and must not be empty or too long. */
  add(typed: string): EditResult {
    return this.run(() => {
      const check = checkItemText(typed);
      if (!check.ok) return refused(check.problem, check.message);
      return this.change(() => this.current.add(check.text));
    });
  }

  /** Change an item's text. */
  setText(id: string, typed: string): EditResult {
    return this.run(() => {
      const item = this.shown(id);
      if (!item) return refused("missing", "That item is not on the list any more.");
      const check = checkItemText(typed);
      if (!check.ok) return refused(check.problem, check.message);
      if (check.text === item.text) return refused("unchanged", "The item already says that.");
      return this.change(() => (this.current.setText(id, check.text), id));
    });
  }

  /** Tick or untick an item. */
  setDone(id: string, ticked: boolean): EditResult {
    return this.run(() => {
      const item = this.shown(id);
      if (!item) return refused("missing", "That item is not on the list any more.");
      if (item.done === ticked) return refused("unchanged", ticked ? "The item is already ticked." : "The item is already unticked.");
      return this.change(() => (this.current.setDone(id, ticked), id));
    });
  }

  /** Flip an item between ticked and not. */
  toggle(id: string): EditResult {
    const item = this.shown(id);
    return item ? this.setDone(id, !item.done) : this.run(() => refused("missing", "That item is not on the list any more."));
  }

  /** Take an item off the list. It can be restored. */
  remove(id: string): EditResult {
    return this.run(() => {
      if (!this.shown(id)) return refused("missing", "That item is not on the list any more.");
      return this.change(() => (this.current.remove(id), id));
    });
  }

  /** Bring a removed item back, with the text and tick it had. */
  restore(id: string): EditResult {
    return this.run(() => {
      if (!this.current.state.fields.has(id)) return refused("missing", "This tab has never heard of that item.");
      if (this.shown(id)) return refused("unchanged", "That item is already on the list.");
      return this.change(() => (this.current.restore(id), id));
    });
  }

  /** What a page needs to draw this tab, as it is now. */
  view(): TabView {
    const device = this.current;
    return {
      name: device.id,
      items: device.items().map(({ id, text, done }) => ({ id, text, done })),
      removed: removedItems(device.state),
      digest: device.digest().slice(0, 8),
      remembers: this.keeps,
      adopted: this.adopted,
      unreadable: this.unreadable,
      error: this.editError ?? device.failure,
      tabs: this.tabCount,
      renamedFrom: this.renamedFrom,
      clock: device.clockTrouble,
    };
  }

  /** Call `listener` whenever `view()` may have changed. Returns a function that stops it. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    if (this.closed) return;
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * Ask the browser how many tabs are open, and tell the listeners if the number changed. A tab
   * cannot be told when another one opens or closes, so the page asks now and then. Without
   * locks, or where they cannot be listed, the number stays unknown.
   */
  async refreshTabs(): Promise<void> {
    const locks = this.deps.locks;
    if (!locks || !this.claim || this.closed) return;
    const names = await openTabNames(locks);
    if (this.closed) return;
    const count = names === undefined ? undefined : new Set([...names, this.name]).size;
    if (count === this.tabCount) return;
    this.tabCount = count;
    this.notify();
  }

  /**
   * Another tab is using this tab's name. The device has stopped sharing, so that the two do not
   * take each other's changes for their own; this finds the tab a name of its own, and carries its
   * list there. Both tabs find out, so both change theirs.
   */
  private nameClashed(): void {
    if (this.closed || this.renaming) return;
    this.renaming = this.rename().finally(() => {
      this.renaming = undefined;
    });
  }

  /** Whether the tab is changing its name. Resolves when it has. */
  async renamed(): Promise<void> {
    while (this.renaming) await this.renaming;
  }

  private async rename(): Promise<void> {
    const old = this.current;
    try {
      // The name that was kept is the one that clashed: choosing again must not start from it.
      this.deps.session.removeItem(NAME_KEY);
    } catch {
      // A name that cannot be forgotten is replaced when a new one is kept.
    }
    let chosen;
    try {
      chosen = await chooseName(this.deps.session, this.deps.locks, this.deps.random ?? Math.random);
    } catch (error) {
      this.fail(`could not take a new name: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (this.closed) {
      chosen.claim?.release();
      return;
    }
    let opened;
    try {
      // Read the list as it is now and switch in the same step, so that no edit falls between the two.
      // The new device saves the list under its new name before it takes over; the old copies stay
      // where they are, for the next tab to take over, as nobody else's list is lost by leaving them.
      opened = TabSession.openDevice(this.deps, chosen.name, old.state, old.frontier, () => this.nameClashed());
    } catch (error) {
      chosen.claim?.release();
      this.fail(`could not take a new name: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const previous = this.claim;
    this.unwatch();
    this.current = opened.device;
    this.claim = chosen.claim;
    this.keeps = opened.remembers;
    this.renamedFrom = old.id;
    this.unwatch = opened.device.subscribe(() => this.notify());
    previous?.release();
    old.close();
    opened.device.greet();
    this.notify();
    void this.refreshTabs();
  }

  private fail(message: string): void {
    this.editError = message;
    this.notify();
  }

  /** Close the device, let go of the name, and stop sharing. The tab's lists stay in storage for the next tab to take. */
  close(): void {
    this.closed = true;
    this.listeners.clear();
    this.unwatch();
    this.current.close();
    this.claim?.release();
    this.claim = undefined;
  }
}
