import { compareItemIds, listItems, type ChecklistState } from "../checklist";
import { Cluster } from "../cluster";
import type { NetworkOptions } from "../network";
import { hasElement } from "../orset";
import type { Peer } from "../peer";
import { loadChecklist, type LoadOutcome } from "../persist";
import { COPIES, copyKey, deviceCopies } from "./keys";
import type { StorageLike } from "./storage-store";

/** The devices on the page. Two is enough to show a merge. */
export const DEVICES = ["phone", "laptop"] as const;
export type DeviceName = (typeof DEVICES)[number];

export interface PlaygroundOptions {
  /** Where the devices keep their copies: the page's localStorage, or a stand-in in a test. */
  readonly storage: StorageLike;
  /** Prefix for every key, so two playgrounds can share one storage. Default "converge". */
  readonly namespace?: string;
  /** Randomness for the network and the greetings. Default `Math.random`. */
  readonly random?: () => number;
  /** What the devices' clocks read when the page opens. Default `Date.now()`. */
  readonly now?: () => number;
  /** How slow and how unreliable the network between the devices is. Default: 150 to 450 ms, no loss. */
  readonly network?: NetworkOptions;
}

export interface ItemView {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
}

export interface DeviceView {
  readonly name: DeviceName;
  /** What the device shows: present items, oldest first. */
  readonly items: ItemView[];
  /** Items removed here or elsewhere that can still be restored, oldest first. */
  readonly removed: ItemView[];
  /** Whether the device can reach the other one. */
  readonly online: boolean;
}

export interface PlaygroundView {
  readonly devices: DeviceView[];
}

const DEFAULT_NETWORK: NetworkOptions = { minDelay: 150, maxDelay: 450 };

/** Items a device has the text of but no longer lists, as `restore` can bring them back. */
function removedItems(state: ChecklistState): ItemView[] {
  const gone: ItemView[] = [];
  for (const [id, fields] of state.fields) {
    if (!hasElement(state.items, id)) gone.push({ id, text: fields.text.value, done: fields.done.value });
  }
  return gone.sort((a, b) => compareItemIds(a.id, b.id));
}

/**
 * Two devices that share a checklist, with everything a page needs to drive them:
 * edits, taking a device offline, restarting it, and letting time pass. It knows
 * nothing about the page itself, so all of it can be tested without a browser.
 */
export class Playground {
  private readonly namespace: string;
  private readonly cluster: Cluster;
  private readonly offline = new Set<DeviceName>();

  constructor(private readonly options: PlaygroundOptions) {
    this.namespace = options.namespace ?? "converge";
    const random = options.random ?? Math.random;
    this.cluster = new Cluster(DEVICES, random, {
      ...(options.network ?? DEFAULT_NETWORK),
      gossipEvery: 300,
      startWall: (options.now ?? Date.now)(),
      storage: (device) => deviceCopies(options.storage, this.namespace, device),
    });
  }

  /** Everything a page needs to draw itself. */
  view(): PlaygroundView {
    return {
      devices: DEVICES.map((name) => ({
        name,
        items: listItems(this.peer(name).state),
        removed: removedItems(this.peer(name).state),
        online: !this.offline.has(name),
      })),
    };
  }

  /** Add an item on one device. Returns its id, or undefined if the text was empty. */
  add(device: DeviceName, text: string): string | undefined {
    const clean = text.trim();
    if (clean === "") return undefined;
    return this.peer(device).add(clean);
  }

  /**
   * Change an item's text on one device. Returns whether anything changed: it
   * does not when the text is empty, is what the item already says, or the item
   * is not on that device's list (it was removed in the meantime).
   */
  setText(device: DeviceName, id: string, text: string): boolean {
    const clean = text.trim();
    const current = this.shown(device, id);
    if (!current || clean === "" || clean === current.text) return false;
    this.peer(device).setText(id, clean);
    return true;
  }

  /** Tick or untick an item on one device. Returns whether anything changed. */
  setDone(device: DeviceName, id: string, done: boolean): boolean {
    const current = this.shown(device, id);
    if (!current || current.done === done) return false;
    this.peer(device).setDone(id, done);
    return true;
  }

  /** Flip an item's ticked state on one device. Returns whether anything changed. */
  toggle(device: DeviceName, id: string): boolean {
    const current = this.shown(device, id);
    return current ? this.setDone(device, id, !current.done) : false;
  }

  /** Remove an item from one device's list. Returns whether it was there. */
  remove(device: DeviceName, id: string): boolean {
    if (!this.shown(device, id)) return false;
    this.peer(device).remove(id);
    return true;
  }

  /**
   * Bring a removed item back, with the text and tick it had. Returns whether
   * anything changed: it does not for an item the device already shows, or has
   * never heard of.
   */
  restore(device: DeviceName, id: string): boolean {
    const known = this.peer(device).state.fields.has(id);
    if (!known || this.shown(device, id)) return false;
    this.peer(device).restore(id);
    return true;
  }

  /**
   * Cut a device off from the other one, or reconnect it. While either device is
   * offline no message gets through in either direction, and a message already
   * on its way is lost; the devices catch up with each other once both are back.
   * Returns whether anything changed.
   */
  setOnline(device: DeviceName, online: boolean): boolean {
    if (online === !this.offline.has(device)) return false;
    if (online) this.offline.delete(device);
    else this.offline.add(device);
    this.applyReachability();
    return true;
  }

  private applyReachability(): void {
    const network = this.cluster.network;
    if (this.offline.size === 0) {
      network.heal();
      return;
    }
    const connected = DEVICES.filter((name) => !this.offline.has(name));
    const alone = DEVICES.filter((name) => this.offline.has(name)).map((name) => [name]);
    network.partition(connected.length > 0 ? [connected, ...alone] : alone);
  }

  /**
   * Make a device crash and start again from what it saved. Everything it held
   * in memory is gone, and so is any message it had not yet received... except
   * that messages already on their way still reach the new device. Its clock
   * comes back `clockBehindMs` behind where it was, as after a reset. Returns
   * how loading went: `ok`, `recovered` (a copy was damaged and the other one
   * was used), `fresh` (nothing was saved yet) or `unreadable` (nothing could be
   * read, so the device starts empty and learns the list from the other device).
   * The device stays online or offline as it was.
   */
  restart(device: DeviceName, clockBehindMs = 0): LoadOutcome {
    if (!Number.isFinite(clockBehindMs) || clockBehindMs < 0) {
      throw new RangeError(`clockBehindMs must be zero or more, got ${clockBehindMs}`);
    }
    const { outcome } = loadChecklist(deviceCopies(this.options.storage, this.namespace, device));
    this.cluster.restart(device, -Math.round(clockBehindMs));
    return outcome;
  }

  /**
   * Break one of a device's saved copies, as a crash in the middle of a write
   * would: what is left is the first half of the text. Nothing in memory
   * changes, so the damage shows up only when the device next restarts.
   */
  damageCopy(device: DeviceName, copy = 0): void {
    if (!Number.isInteger(copy) || copy < 0 || copy >= COPIES) {
      throw new RangeError(`copy must be a whole number from 0 to ${COPIES - 1}, got ${copy}`);
    }
    const key = copyKey(this.namespace, device, copy);
    const text = this.options.storage.getItem(key);
    const kept = text ? text.slice(0, Math.max(1, Math.floor(text.length / 2))) : "{";
    this.options.storage.setItem(key, kept);
  }

  /** Let `ms` milliseconds of the devices' time pass, so messages can arrive. */
  advance(ms: number): void {
    this.cluster.run(Math.max(0, Math.round(ms)));
  }

  /** The item as one device shows it, if it shows it. */
  private shown(device: DeviceName, id: string): ItemView | undefined {
    return this.peer(device)
      .items()
      .find((item) => item.id === id);
  }

  private peer(device: DeviceName): Peer {
    return this.cluster.peer(device);
  }
}
