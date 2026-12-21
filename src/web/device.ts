import type { ChecklistItem, ChecklistState } from "../checklist";
import { HybridClock, type WallClock } from "../clock";
import { digestOf } from "../digest";
import { Peer } from "../peer";
import { loadChecklist, saveChecklist, type LoadResult } from "../persist";
import { deviceCopies } from "./keys";
import type { StorageLike, StorageStore } from "./storage-store";

export interface DeviceOptions {
  /** The device's name. Every device that syncs must have one of its own. */
  readonly id: string;
  /** Where the device keeps its copies: the page's localStorage, or a stand-in in a test. */
  readonly storage: StorageLike;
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
 * One device: a checklist that is kept in storage, and edited.
 *
 * It starts from what it saved last time, and saves every change before the change
 * takes effect. If a save fails, the change is not made, so what the device shows
 * is always what it could keep. A device that is closed and opened again under the
 * same name picks up where it was.
 */
export class Device {
  readonly id: string;
  /** How loading what was saved went, and what each copy was like. */
  readonly loaded: LoadResult;

  private readonly peer: Peer;
  private readonly copies: StorageStore[];
  private lastFailure: string | undefined;

  constructor(options: DeviceOptions) {
    this.id = options.id;
    this.copies = deviceCopies(options.storage, options.namespace ?? "converge", options.id);
    this.loaded = loadChecklist(this.copies);
    const clock = new HybridClock(options.id, options.now);
    // Nothing is sent yet: there is no link to send on.
    this.peer = new Peer(options.id, clock, () => {}, {
      state: this.loaded.state,
      onChange: (state) => this.save(state),
    });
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
    return this.peer.add(text);
  }

  setText(id: string, text: string): void {
    this.peer.setText(id, text);
  }

  setDone(id: string, done: boolean): void {
    this.peer.setDone(id, done);
  }

  remove(id: string): void {
    this.peer.remove(id);
  }

  restore(id: string): void {
    this.peer.restore(id);
  }
}
