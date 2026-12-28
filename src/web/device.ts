import { mergeChecklists, type ChecklistItem, type ChecklistState } from "../checklist";
import { HybridClock, type WallClock } from "../clock";
import { digestOf } from "../digest";
import { frontierOf, mergeFrontiers, sameFrontier, type Frontier } from "../frontier";
import { Peer, type PeerSettings, type SyncMessage } from "../peer";
import { loadChecklist, saveChecklist, type LoadResult } from "../persist";
import { deviceCopies } from "./keys";
import type { Link } from "./link";
import type { StorageLike, StorageStore } from "./storage-store";
import { EVERYONE, decodeMessage, encodeMessage } from "./wire";

/**
 * The default for `DeviceOptions.maxDrift`: five minutes. Devices that keep time with a network
 * are within seconds of each other; a clock that is minutes out has been set by hand, or has
 * the wrong date or zone, and the changes made on it are stamped in someone else's future.
 */
export const DEFAULT_MAX_DRIFT = 5 * 60_000;

export interface DeviceOptions {
  /** The device's name. Every device that syncs must have one of its own. */
  readonly id: string;
  /** Where the device keeps its copies: the page's localStorage, or a stand-in in a test. */
  readonly storage: StorageLike;
  /** How the device reaches the others. The device closes it when it is closed. */
  readonly link: Link;
  /** Prefix for every key, so two apps can share one storage. Default "converge". */
  readonly namespace?: string;
  /** What the device's clock reads. Default `Date.now`. */
  readonly now?: WallClock;
  /**
   * How far ahead of this device's own clock, in milliseconds, a change from another device may
   * be stamped before this device refuses it. A device whose clock is far ahead stamps its
   * changes far ahead, and taking one in would put every clock that takes it in into that
   * future for good. Default `DEFAULT_MAX_DRIFT`. `Infinity` takes everything in. See `Device.clockTrouble`.
   */
  readonly maxDrift?: number;
  /**
   * Called once, when another device is found to have the same name as this one. See `Device.clashed`.
   * The page should close this device and make another under a new name.
   */
  readonly onClash?: () => void;
  /**
   * A checklist to start with, on top of whatever was saved: the two are merged, and the
   * result is saved before the device is made. This is how a device that had to take a new
   * name keeps what the old one had. If it cannot be saved, the constructor throws a `SaveFailure`.
   */
  readonly initial?: ChecklistState;
  /**
   * The frontier that goes with `initial`: what the device `initial` came from had seen. It is
   * joined with the frontier that was saved and with the one `initial` and the saved list give,
   * and saved with them, so that a device that takes over another's list also takes over the
   * newest stamp that one held from each device, which the list alone may no longer show.
   */
  readonly initialFrontier?: Frontier;
  /**
   * How the device syncs with the others: when it sends a whole list and how many items it
   * puts in a message (see `PeerOptions`). The defaults suit a list of any length that fits
   * in storage; this is for a page that wants to change them.
   */
  readonly peer?: PeerSettings;
}

/** One other device whose clock and this device's are too far apart, and by how much. */
export interface ClockGap {
  /** The other device's name. */
  readonly device: string;
  /** How far ahead the stamp was, in milliseconds, by the clock of the device that refused it. */
  readonly aheadBy: number;
  /** What the device that refused it allows, in milliseconds. */
  readonly limit: number;
}

/**
 * Clocks that disagree, as far as this device has found out. Neither list says which clock is
 * the wrong one, only that two of them are further apart than a device allows.
 */
export interface ClockTrouble {
  /** Devices whose changes this device refused because they were stamped too far ahead of its clock. */
  readonly refused: readonly ClockGap[];
  /** Devices that refused this device's changes, because they were stamped too far ahead of theirs. */
  readonly refusedBy: readonly ClockGap[];
}

/** What a device has done with the texts that reached it. */
export interface DeviceStats {
  /** Messages that were for this device and were handled. */
  handled: number;
  /** Texts that were not a sync message, and so were thrown away. */
  refused: number;
  /** Messages for another device, which this one heard because the channel reaches everyone. */
  addressedElsewhere: number;
  /** Messages for this device that changed nothing because the change could not be saved. */
  notSaved: number;
  /** Messages that carried this device's own name, so came from another device with the same one. */
  clashes: number;
  /** Why the last refused text was refused. */
  lastRefusal: string | undefined;
  /** Messages with a change in them that were left out because it was stamped too far ahead of this device's clock. */
  driftRefused: number;
}

/** A change was not made because it could not be saved. */
export class SaveFailure extends Error {
  constructor(reason: string) {
    super(`could not save: ${reason}`);
    this.name = "SaveFailure";
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One device: a checklist that is kept in storage, edited, and kept in step with the
 * other devices on its link.
 *
 * It starts from what it saved last time, and saves every change before the change
 * takes effect. If a save fails, the change is not made, so what the device shows
 * is always what it could keep. A device that is closed and opened again under the
 * same name picks up where it was.
 *
 * It listens as soon as it is made. It says what it has when `greet` is called, each time its
 * link says it is ready (a link over a network, each time it connects), and after each edit of its own; a device that hears a greeting from a device that has
 * something different sends its checklist, and the two merge. Nothing here assumes a
 * message arrives, or arrives once, or in order, so a device that was away, or a
 * message that was lost, is put right by the next greeting.
 *
 * A change that arrives from another device and cannot be saved is left out, and does not
 * throw: `failure` says why, and the change comes again once there is room. A change made
 * on this device that cannot be saved does throw, to whoever made it.
 */
export class Device {
  readonly id: string;
  /** How loading what was saved went, and what each copy was like. */
  readonly loaded: LoadResult;
  /** What has become of the texts that reached this device. */
  readonly stats: DeviceStats = {
    handled: 0,
    refused: 0,
    addressedElsewhere: 0,
    notSaved: 0,
    clashes: 0,
    lastRefusal: undefined,
    driftRefused: 0,
  };

  private readonly peer: Peer;
  private readonly copies: StorageStore[];
  private readonly link: Link;
  private readonly stopListening: () => void;
  private readonly stopReady: (() => void) | undefined;
  private readonly onClash: (() => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private lastFailure: string | undefined;
  private closed = false;
  private clash = false;
  private readonly refusedFrom = new Map<string, ClockGap>();
  private readonly refusedByOthers = new Map<string, ClockGap>();
  private troubleVersion = 0;
  private viewVersion = 0;
  private refusedInThisMessage = false;

  constructor(options: DeviceOptions) {
    this.id = options.id;
    this.link = options.link;
    this.onClash = options.onClash;
    this.copies = deviceCopies(options.storage, options.namespace ?? "converge", options.id);
    this.loaded = loadChecklist(this.copies);
    const start = options.initial ? mergeChecklists(this.loaded.state, options.initial) : this.loaded.state;
    const frontier = mergeFrontiers(
      mergeFrontiers(this.loaded.frontier, options.initialFrontier ?? this.loaded.frontier),
      frontierOf(start),
    );
    // Saved first, like every other change: a device never shows what it could not keep.
    if (digestOf(start) !== digestOf(this.loaded.state) || !sameFrontier(frontier, this.loaded.frontier)) {
      this.save(start, frontier);
    }
    const clock = new HybridClock(options.id, options.now, { maxDrift: options.maxDrift ?? DEFAULT_MAX_DRIFT });
    this.peer = new Peer(options.id, clock, (to, message) => this.send(to, message), {
      ...options.peer,
      state: start,
      frontier,
      onChange: (state, frontier) => this.save(state, frontier),
      onRefuse: (refusal) => {
        this.refusedInThisMessage = true;
        this.stats.driftRefused++;
        this.noteGap(this.refusedFrom, { device: refusal.from, aheadBy: refusal.aheadBy, limit: refusal.limit });
        options.peer?.onRefuse?.(refusal);
      },
      onRefusedBy: (refused) => {
        this.noteGap(this.refusedByOthers, { device: refused.by, aheadBy: refused.aheadBy, limit: refused.limit });
        options.peer?.onRefusedBy?.(refused);
      },
      onView: (device, view) => {
        this.viewVersion++;
        options.peer?.onView?.(device, view);
      },
    });
    this.stopListening = this.link.listen((text) => this.hear(text));
    // A link over a network loses what was sent while it was down; greeting again when it is back
    // makes the others send whatever this device missed.
    this.stopReady = this.link.listenReady?.(() => this.greet());
  }

  /** Put a message on the link. A closed device, or one that shares its name, sends nothing. */
  private send(to: string, message: SyncMessage): void {
    if (this.closed || this.clash) return;
    this.link.send(encodeMessage({ from: this.id, to, message }));
  }

  /**
   * Handle text that arrived on the link. The channel reaches every tab, and any
   * script on the site can post to it, so anything may arrive: what is not a sync
   * message, or is meant for another device, is counted and left alone.
   */
  private hear(text: string): void {
    const decoded = decodeMessage(text);
    if (!decoded.ok) {
      this.stats.refused++;
      this.stats.lastRefusal = decoded.error;
      return;
    }
    const { from, to, message } = decoded.envelope;
    // A channel does not hand a device its own messages, so a message with this device's name
    // on it was written by another device with the same name: two tabs that were given one id.
    // They would write to the same copies in storage and take each other's changes for
    // their own, so this one stops, and the page is told to take another name.
    if (from === this.id) {
      this.stats.clashes++;
      if (!this.clash) {
        this.clash = true;
        this.onClash?.();
        this.notify();
      }
      return;
    }
    if (this.clash) return;
    if (to !== EVERYONE && to !== this.id) {
      this.stats.addressedElsewhere++;
      return;
    }
    this.stats.handled++;
    const before = this.digest();
    const failureBefore = this.lastFailure;
    const troubleBefore = this.troubleVersion;
    const viewsBefore = this.viewVersion;
    this.refusedInThisMessage = false;
    try {
      this.peer.receive(from, message);
      // A device whose changes were refused before and are taken now has put its clock right,
      // or time has caught up with its stamps: it is no longer a trouble.
      if ((message.kind === "state" || message.kind === "slice") && !this.refusedInThisMessage) {
        if (this.refusedFrom.delete(from)) this.troubleVersion++;
      }
    } catch (error) {
      // A change that cannot be saved is not made (see `Peer`'s `onChange`), so the device is
      // as it was. Nobody is waiting on the answer, and the other device sends again at its
      // next greeting, so the failure is kept for `failure` rather than thrown into the link.
      if (!(error instanceof SaveFailure)) throw error;
      this.stats.notSaved++;
    }
    if (
      this.digest() !== before ||
      this.lastFailure !== failureBefore ||
      this.troubleVersion !== troubleBefore ||
      this.viewVersion !== viewsBefore
    ) {
      this.notify();
    }
  }

  /**
   * Remember that a device's clock is too far from this one's. Told again at every greeting, but
   * the same cause is kept once, with the largest gap seen, and only a new device or a bigger gap
   * counts as a change that a page should draw again.
   */
  private noteGap(into: Map<string, ClockGap>, gap: ClockGap): void {
    const known = into.get(gap.device);
    if (known && known.aheadBy >= gap.aheadBy && known.limit === gap.limit) return;
    into.set(gap.device, gap);
    this.troubleVersion++;
  }

  /**
   * The clocks this device has found to disagree with its own, and which way: who it refused,
   * and who refused it. Empty when all is well. It lasts as long as the device does.
   */
  get clockTrouble(): ClockTrouble {
    return { refused: [...this.refusedFrom.values()], refusedBy: [...this.refusedByOthers.values()] };
  }

  /**
   * The other devices this device knows of, by name. See `Peer.devices`. A tab that closed
   * and a device that left for good stay in it, since nothing says they will not be back.
   */
  devices(): string[] {
    return this.peer.devices();
  }

  /** What this device has seen another device hold: a lower bound on its frontier. See `Peer.seenBy`. */
  seenBy(device: string): Frontier {
    return this.peer.seenBy(device);
  }

  /** The devices not yet known to hold everything in this device's list. See `Peer.behind`. */
  behind(): string[] {
    return this.peer.behind();
  }

  /**
   * Call `listener` whenever what this device holds or says about itself changes: after an
   * edit made here, after a message from another device that changed the list, after one
   * that could not be saved (so `failure` changed), when another device is found whose clock
   * is too far from this one's (so `clockTrouble` changed), when a message shows more of what another
   * device holds (so `seenBy`, `devices` or `behind` may have changed), and when a second device with the
   * same name is found. The listener is not called for an edit that was refused, or for a
   * message that changed nothing. Returns a function that stops it. A closed device calls no
   * listener. A listener that throws stops the call that was notifying it, so keep listeners short.
   */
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
   * True once another device has been heard using this device's name. From then on this device
   * sends nothing and hears nothing; it can still be read and edited, but should be closed and
   * replaced by one with a name of its own.
   */
  get clashed(): boolean {
    return this.clash;
  }

  /** Tell every other device what this one has, by fingerprint. Costs one short message. */
  greet(): void {
    this.peer.hello(EVERYONE);
  }

  /** Stop listening and close the link. The checklist can still be read and edited, but is no longer shared. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.stopListening();
    this.stopReady?.();
    this.link.close();
  }

  /** Save a checklist and the frontier that goes with it to every copy. Throws a `SaveFailure` when it cannot. */
  private save(state: ChecklistState, frontier: Frontier): void {
    try {
      saveChecklist(this.copies, state, frontier);
    } catch (error) {
      const failure = new SaveFailure(describe(error));
      this.lastFailure = failure.message;
      throw failure;
    }
    this.lastFailure = undefined;
  }

  /** Why the last save failed, or undefined if the last save worked. */
  get failure(): string | undefined {
    return this.lastFailure;
  }

  /** The whole checklist as this device has it, removed items included. */
  get state(): ChecklistState {
    return this.peer.state;
  }

  /**
   * The newest stamp this device has held from each device, itself included. It is saved with
   * the checklist and only grows. See `Frontier`.
   */
  get frontier(): Frontier {
    return this.peer.frontier;
  }

  /** The items this device shows, oldest first. */
  items(): ChecklistItem[] {
    return this.peer.items();
  }

  /** A short fingerprint of the whole checklist. */
  digest(): string {
    return digestOf(this.peer.state);
  }

  /** Add an item. Returns its id. */
  add(text: string): string {
    const id = this.peer.add(text);
    this.greet();
    this.notify();
    return id;
  }

  setText(id: string, text: string): void {
    this.peer.setText(id, text);
    this.greet();
    this.notify();
  }

  setDone(id: string, done: boolean): void {
    this.peer.setDone(id, done);
    this.greet();
    this.notify();
  }

  remove(id: string): void {
    this.peer.remove(id);
    this.greet();
    this.notify();
  }

  restore(id: string): void {
    this.peer.restore(id);
    this.greet();
    this.notify();
  }
}
