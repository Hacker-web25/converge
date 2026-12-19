import {
  addItem,
  emptyChecklist,
  latestStamp,
  listItems,
  removeItem,
  restoreItem,
  setDone,
  setText,
  syncChecklist,
  type ChecklistItem,
  type ChecklistState,
} from "./checklist";
import type { HybridClock } from "./clock";
import { digestOf } from "./digest";
import type { NodeId } from "./network";

/**
 * What devices say to each other.
 *
 * - `hello` carries only a digest. It is cheap, and lets the receiver see
 *   whether the sender already has the same checklist.
 * - `state` carries a whole checklist. When `reply` is true the sender also
 *   wants the receiver's checklist back.
 */
export type SyncMessage =
  | { readonly kind: "hello"; readonly digest: string }
  | { readonly kind: "state"; readonly state: ChecklistState; readonly reply: boolean };

/** How a peer puts a message on the network. */
export type SendFn = (to: NodeId, message: SyncMessage) => void;

/** Optional settings for a `Peer`. */
export interface PeerOptions {
  /**
   * A checklist to start from instead of an empty one, such as one loaded from
   * storage after a restart.
   *
   * The device's clock is moved past every stamp in it. A restarted device has
   * a new clock, and its wall time may be behind what it was (a clock that was
   * reset, a flat battery). Without this, the first thing it added could get
   * the same stamp as something it added before the restart, and two different
   * items or values would share one identity.
   */
  readonly state?: ChecklistState;
}

/**
 * One device in the system: its copy of the checklist and its clock.
 *
 * Edits apply to the local copy straight away, with no network needed. Getting
 * them to other devices is done with `hello` and `receive`. No message is
 * assumed to arrive, arrive once, or arrive in order.
 */
export class Peer {
  /** This device's copy of the checklist. Replaced, never changed in place. */
  state: ChecklistState = emptyChecklist();

  constructor(
    readonly id: NodeId,
    readonly clock: HybridClock,
    private readonly send: SendFn,
    options: PeerOptions = {},
  ) {
    if (options.state) {
      this.state = options.state;
      const newest = latestStamp(options.state);
      if (newest) clock.receive(newest);
    }
  }

  /** The items this device currently shows, oldest first. */
  items(): ChecklistItem[] {
    return listItems(this.state);
  }

  /** Add an item. Returns its id. */
  add(text: string): string {
    const added = addItem(this.state, this.clock, text);
    this.state = added.state;
    return added.id;
  }

  setText(id: string, text: string): void {
    this.state = setText(this.state, this.clock, id, text);
  }

  setDone(id: string, done: boolean): void {
    this.state = setDone(this.state, this.clock, id, done);
  }

  remove(id: string): void {
    this.state = removeItem(this.state, id);
  }

  restore(id: string): void {
    this.state = restoreItem(this.state, this.clock, id);
  }

  /** A short fingerprint of this device's whole checklist. */
  digest(): string {
    return digestOf(this.state);
  }

  /** Tell another device what this device has, by fingerprint only. */
  hello(to: NodeId): void {
    this.send(to, { kind: "hello", digest: this.digest() });
  }

  /** Handle a message from another device. */
  receive(from: NodeId, message: SyncMessage): void {
    if (message.kind === "hello") {
      // Same fingerprint means same checklist, so there is nothing to send.
      if (message.digest !== this.digest()) {
        this.send(from, { kind: "state", state: this.state, reply: true });
      }
      return;
    }

    // A whole checklist: merge it in. Merging is safe to repeat and to do out of
    // order, so a duplicated or late message does no harm.
    const merged = syncChecklist(this.state, message.state, this.clock);
    this.state = merged;
    // Answer only if the sender asked and this device has something it lacks.
    if (message.reply && digestOf(merged) !== digestOf(message.state)) {
      this.send(from, { kind: "state", state: merged, reply: false });
    }
  }
}
