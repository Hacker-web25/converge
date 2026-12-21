import type { ChecklistItem, ChecklistState } from "../checklist";
import { HybridClock, type WallClock } from "../clock";
import { digestOf } from "../digest";
import { Peer, type SyncMessage } from "../peer";
import { loadChecklist, saveChecklist, type LoadResult } from "../persist";
import { deviceCopies } from "./keys";
import type { Link } from "./link";
import type { StorageLike, StorageStore } from "./storage-store";
import { EVERYONE, decodeMessage, encodeMessage } from "./wire";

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
 * It listens as soon as it is made. It says what it has when `greet` is called, and
 * after each edit of its own; a device that hears a greeting from a device that has
 * something different sends its checklist, and the two merge. Nothing here assumes a
 * message arrives, or arrives once, or in order, so a device that was away, or a
 * message that was lost, is put right by the next greeting.
 */
export class Device {
  readonly id: string;
  /** How loading what was saved went, and what each copy was like. */
  readonly loaded: LoadResult;

  private readonly peer: Peer;
  private readonly copies: StorageStore[];
  private readonly link: Link;
  private readonly stopListening: () => void;
  private lastFailure: string | undefined;
  private closed = false;

  constructor(options: DeviceOptions) {
    this.id = options.id;
    this.link = options.link;
    this.copies = deviceCopies(options.storage, options.namespace ?? "converge", options.id);
    this.loaded = loadChecklist(this.copies);
    const clock = new HybridClock(options.id, options.now);
    this.peer = new Peer(options.id, clock, (to, message) => this.send(to, message), {
      state: this.loaded.state,
      onChange: (state) => this.save(state),
    });
    this.stopListening = this.link.listen((text) => this.hear(text));
  }

  /** Put a message on the link. A closed device sends nothing. */
  private send(to: string, message: SyncMessage): void {
    if (this.closed) return;
    this.link.send(encodeMessage({ from: this.id, to, message }));
  }

  /** Handle text that arrived on the link. */
  private hear(text: string): void {
    const decoded = decodeMessage(text);
    if (!decoded.ok) return;
    const { from, message } = decoded.envelope;
    this.peer.receive(from, message);
  }

  /** Tell every other device what this one has, by fingerprint. Costs one short message. */
  greet(): void {
    this.peer.hello(EVERYONE);
  }

  /** Stop listening and close the link. The checklist can still be read and edited, but is no longer shared. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopListening();
    this.link.close();
  }

  /** Save a checklist to every copy. Throws a `SaveFailure` when it cannot. */
  private save(state: ChecklistState): void {
    try {
      saveChecklist(this.copies, state);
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
    return id;
  }

  setText(id: string, text: string): void {
    this.peer.setText(id, text);
    this.greet();
  }

  setDone(id: string, done: boolean): void {
    this.peer.setDone(id, done);
    this.greet();
  }

  remove(id: string): void {
    this.peer.remove(id);
    this.greet();
  }

  restore(id: string): void {
    this.peer.restore(id);
    this.greet();
  }
}
