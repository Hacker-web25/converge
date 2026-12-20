import { compareItemIds, listItems, type ChecklistState } from "../checklist";
import { Cluster } from "../cluster";
import type { NetworkOptions } from "../network";
import { hasElement } from "../orset";
import type { Peer } from "../peer";
import { loadChecklist, type LoadOutcome, type LoadResult } from "../persist";
import { COPIES, copyKey, deviceCopies, forgetDevice } from "./keys";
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
  /** The first 8 hex digits of the fingerprint of everything the device holds: equal lists, equal digits. */
  readonly digest: string;
}

/** Something that happened, and when: milliseconds of the devices' time since the page opened. */
export interface LogEntry {
  readonly time: number;
  readonly text: string;
}

export interface PlaygroundView {
  readonly devices: DeviceView[];
  /** Whether the devices hold exactly the same list, removed items and all. */
  readonly inSync: boolean;
  /** What happened lately, newest first. */
  readonly log: LogEntry[];
  /**
   * Why the last change did not happen, if it did not: the storage was full or
   * unreadable, or the text was too long. Goes away when a later change works.
   */
  readonly error: string | undefined;
}

/** How often, in the devices' time, `advance` looks whether they agree. */
const AGREEMENT_CHECK_MS = 10;

/** A tick that keeps failing to save gives up after this many messages, and goes on at the next tick. */
const MAX_FAILED_SAVES_PER_ADVANCE = 1000;

/** How many log entries are kept. */
export const LOG_LIMIT = 50;

/** The longest item text, in characters. */
export const MAX_TEXT_LENGTH = 200;

/** A device's storage refused a read or a write. */
class StorageFailure extends Error {
  constructor(
    readonly device: string,
    message: string,
  ) {
    super(message);
    this.name = "StorageFailure";
  }
}

/** One device's view of the page's storage: failures carry the device's name, and writes that work are reported. */
class DeviceStorage implements StorageLike {
  constructor(
    private readonly inner: StorageLike,
    private readonly device: string,
    private readonly saved: (device: string) => void,
  ) {}

  getItem(key: string): string | null {
    return this.guard("read its saved copies", () => this.inner.getItem(key));
  }

  setItem(key: string, value: string): void {
    this.guard("save", () => this.inner.setItem(key, value));
    this.saved(this.device);
  }

  removeItem(key: string): void {
    this.guard("save", () => this.inner.removeItem(key));
  }

  private guard<T>(doing: string, action: () => T): T {
    try {
      return action();
    } catch (cause) {
      const why = cause instanceof Error ? cause.message : String(cause);
      throw new StorageFailure(this.device, `The ${this.device} could not ${doing} (${why}), so nothing changed there.`);
    }
  }
}

const DEFAULT_NETWORK: NetworkOptions = { minDelay: 150, maxDelay: 450 };

/** An item's text as it reads in the log: quoted, and cut short if long. */
function quoted(text: string): string {
  const chars = [...text];
  return `\u201c${chars.length > 40 ? `${chars.slice(0, 39).join("")}\u2026` : text}\u201d`;
}

/** A length of time as a person would say it. */
function span(ms: number): string {
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${+(ms / 1_000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${+(ms / 60_000).toFixed(1)} min`;
  return `${+(ms / 3_600_000).toFixed(1)} h`;
}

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
  private cluster: Cluster;
  private readonly offline = new Set<DeviceName>();
  private failure: { message: string; device: string | undefined } | undefined;
  private readonly entries: LogEntry[] = [];
  private agreeing: boolean;

  constructor(private readonly options: PlaygroundOptions) {
    this.namespace = options.namespace ?? "converge";
    this.cluster = this.build();
    this.agreeing = this.cluster.converged();
    // A page that opens onto saved lists says so; one that opens onto nothing has nothing to say.
    for (const device of DEVICES) {
      const load = loadChecklist(this.copiesOf(device));
      if (load.outcome !== "fresh") this.noteLoad(device, load);
    }
  }

  /** Both devices, each starting from whatever it has saved, with the network between them. */
  private build(): Cluster {
    return new Cluster(DEVICES, this.options.random ?? Math.random, {
      ...(this.options.network ?? DEFAULT_NETWORK),
      gossipEvery: 300,
      startWall: (this.options.now ?? Date.now)(),
      storage: (device) => this.copiesOf(device),
    });
  }

  /** A device's saved copies, going through a wrapper that names the device when storage fails. */
  private copiesOf(device: string) {
    const storage = new DeviceStorage(this.options.storage, device, (saved) => {
      // A write that works means whatever was wrong with this device's storage is over.
      if (this.failure?.device === saved) this.failure = undefined;
    });
    return deviceCopies(storage, this.namespace, device);
  }

  /** Run something that touches storage. A storage failure is recorded and swallowed. */
  private attempt<T>(action: () => T): T | undefined {
    try {
      return action();
    } catch (error) {
      if (!(error instanceof StorageFailure)) throw error;
      this.fail(error.message, error.device);
      return undefined;
    }
  }

  /** The text is too long for an item: say so, and report that nothing changed. */
  private tooLong(text: string): boolean {
    const length = [...text].length;
    if (length <= MAX_TEXT_LENGTH) return false;
    this.fail(`An item can have at most ${MAX_TEXT_LENGTH} characters; this one has ${length}.`, undefined);
    return true;
  }

  /**
   * Something did not work: show why, and log it, unless the log already ends
   * with the same words (a full storage fails again at every greeting).
   */
  private fail(message: string, device: string | undefined): void {
    this.failure = { message, device };
    if (this.entries.at(-1)?.text !== message) this.note(message);
  }

  /** A change worked: an earlier failure is old news, and what happened goes in the log. */
  private worked(happened: string): true {
    this.failure = undefined;
    this.note(happened);
    this.noteAgreement();
    return true;
  }

  /** Log the moment the devices come to hold the same list again. */
  private noteAgreement(): void {
    const agree = this.cluster.converged();
    if (agree && !this.agreeing) this.note(`${DEVICES.join(" and ")} agree again`);
    this.agreeing = agree;
  }

  /** Say what a device found in its saved copies. */
  private noteLoad(device: string, load: LoadResult): void {
    const count = listItems(load.state).length;
    const items = `${count} item${count === 1 ? "" : "s"}`;
    switch (load.outcome) {
      case "fresh":
        this.note(`${device} found nothing saved, so it starts empty`);
        break;
      case "ok":
        this.note(`${device} loaded ${items} from what it had saved`);
        break;
      case "recovered":
        this.note(`${device} loaded ${items}; one saved copy was damaged and the other was enough`);
        break;
      case "unreadable":
        this.note(`${device} could not read anything it had saved, so it starts empty and will ask the other device`);
        break;
    }
  }

  /** Put something in the log, stamped with the devices' time. */
  private note(text: string): void {
    this.entries.push({ time: this.cluster.network.now, text });
    if (this.entries.length > LOG_LIMIT) this.entries.shift();
  }

  /** Everything a page needs to draw itself. */
  view(): PlaygroundView {
    return {
      devices: DEVICES.map((name) => ({
        name,
        items: listItems(this.peer(name).state),
        removed: removedItems(this.peer(name).state),
        online: !this.offline.has(name),
        digest: this.peer(name).digest().slice(0, 8),
      })),
      inSync: this.cluster.converged(),
      log: [...this.entries].reverse(),
      error: this.failure?.message,
    };
  }

  /** Add an item on one device. Returns its id, or undefined if the text was empty. */
  add(device: DeviceName, text: string): string | undefined {
    const clean = text.trim();
    if (clean === "" || this.tooLong(clean)) return undefined;
    const id = this.attempt(() => this.peer(device).add(clean));
    if (id !== undefined) this.worked(`${device} added ${quoted(clean)}`);
    return id;
  }

  /**
   * Change an item's text on one device. Returns whether anything changed: it
   * does not when the text is empty, is what the item already says, or the item
   * is not on that device's list (it was removed in the meantime).
   */
  setText(device: DeviceName, id: string, text: string): boolean {
    const clean = text.trim();
    const current = this.shown(device, id);
    if (!current || clean === "" || clean === current.text || this.tooLong(clean)) return false;
    return (
      this.attempt(
        () => (this.peer(device).setText(id, clean), this.worked(`${device} changed ${quoted(current.text)} to ${quoted(clean)}`)),
      ) ?? false
    );
  }

  /** Tick or untick an item on one device. Returns whether anything changed. */
  setDone(device: DeviceName, id: string, done: boolean): boolean {
    const current = this.shown(device, id);
    if (!current || current.done === done) return false;
    return (
      this.attempt(
        () => (this.peer(device).setDone(id, done), this.worked(`${device} ${done ? "ticked" : "unticked"} ${quoted(current.text)}`)),
      ) ?? false
    );
  }

  /** Flip an item's ticked state on one device. Returns whether anything changed. */
  toggle(device: DeviceName, id: string): boolean {
    const current = this.shown(device, id);
    return current ? this.setDone(device, id, !current.done) : false;
  }

  /** Remove an item from one device's list. Returns whether it was there. */
  remove(device: DeviceName, id: string): boolean {
    const current = this.shown(device, id);
    if (!current) return false;
    return this.attempt(() => (this.peer(device).remove(id), this.worked(`${device} removed ${quoted(current.text)}`))) ?? false;
  }

  /**
   * Bring a removed item back, with the text and tick it had. Returns whether
   * anything changed: it does not for an item the device already shows, or has
   * never heard of.
   */
  restore(device: DeviceName, id: string): boolean {
    const known = this.peer(device).state.fields.get(id);
    if (!known || this.shown(device, id)) return false;
    return (
      this.attempt(() => (this.peer(device).restore(id), this.worked(`${device} restored ${quoted(known.text.value)}`))) ?? false
    );
  }

  /**
   * Cut a device off from the other one, or reconnect it. While either device is
   * offline no message gets through in either direction, and one that arrives in
   * that time is lost; the devices catch up with each other once both are back.
   * Returns whether anything changed.
   */
  setOnline(device: DeviceName, online: boolean): boolean {
    if (online === !this.offline.has(device)) return false;
    if (online) this.offline.delete(device);
    else this.offline.add(device);
    this.applyReachability();
    this.note(online ? `${device} is back online` : `${device} went offline`);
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
   * in memory is gone; messages already on their way still reach the new device.
   * Its clock comes back `clockBehindMs` behind where it was, as after a reset.
   * Returns how loading went: `ok`, `recovered` (a copy was damaged and the other
   * one was used), `fresh` (nothing was saved yet) or `unreadable` (nothing could
   * be read, so the device starts empty and learns the list from the other
   * device). Returns undefined, and leaves the device running as it was, if the
   * storage could not be read at all. The device stays online or offline as it was.
   */
  restart(device: DeviceName, clockBehindMs = 0): LoadOutcome | undefined {
    if (!Number.isFinite(clockBehindMs) || clockBehindMs < 0) {
      throw new RangeError(`clockBehindMs must be zero or more, got ${clockBehindMs}`);
    }
    const load = this.attempt(() => {
      const loaded = loadChecklist(this.copiesOf(device));
      this.cluster.restart(device, -Math.round(clockBehindMs));
      return loaded;
    });
    if (!load) return undefined;
    this.worked(`${device} restarted${clockBehindMs > 0 ? `, its clock ${span(Math.round(clockBehindMs))} behind` : ""}`);
    this.noteLoad(device, load);
    return load.outcome;
  }

  /**
   * Break one of a device's saved copies, as a crash in the middle of a write
   * would: what is left is the first half of the text. Nothing in memory
   * changes, so the damage shows up only when the device next restarts. Does
   * nothing, and reports an error, if the storage refuses.
   */
  damageCopy(device: DeviceName, copy = 0): void {
    if (!Number.isInteger(copy) || copy < 0 || copy >= COPIES) {
      throw new RangeError(`copy must be a whole number from 0 to ${COPIES - 1}, got ${copy}`);
    }
    const key = copyKey(this.namespace, device, copy);
    const storage = new DeviceStorage(this.options.storage, device, () => {});
    this.attempt(() => {
      const text = storage.getItem(key);
      storage.setItem(key, text ? text.slice(0, Math.max(1, Math.floor(text.length / 2))) : "{");
      this.note(`the ${device}'s saved copy ${copy + 1} was damaged`);
    });
  }

  /**
   * Throw everything away: both devices' saved copies, their lists, the log, the
   * error and the offline switches. The devices start again, empty and online,
   * with their time back at zero. Only this playground's keys are deleted.
   * Returns false, and changes nothing, if the storage refuses.
   */
  reset(): boolean {
    const forgotten = this.attempt(() => {
      for (const device of DEVICES) {
        forgetDevice(new DeviceStorage(this.options.storage, device, () => {}), this.namespace, device);
      }
      return true;
    });
    if (!forgotten) return false;
    this.offline.clear();
    this.failure = undefined;
    this.entries.length = 0;
    this.cluster = this.build();
    this.agreeing = this.cluster.converged();
    this.note("everything was cleared, and both devices start empty");
    return true;
  }

  /**
   * Let `ms` milliseconds of the devices' time pass, so messages can arrive. A
   * device that cannot save what it was sent does not take it: the error is
   * recorded, the time still passes, and the sender offers it again at its next
   * greeting.
   */
  advance(ms: number): void {
    const network = this.cluster.network;
    const target = network.now + Math.max(0, Math.round(ms));
    // Go a little at a time, so the log can say when the devices came to agree.
    while (network.now < target) {
      const until = Math.min(target, network.now + AGREEMENT_CHECK_MS);
      // A failed save stops the clock at the message that caused it, so carry on from there.
      for (let tries = 0; network.now < until && tries < MAX_FAILED_SAVES_PER_ADVANCE; tries++) {
        this.attempt(() => this.cluster.run(until - network.now));
      }
      this.noteAgreement();
    }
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
