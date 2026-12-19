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
  /**
   * Called with the new checklist just before it replaces the current one, for
   * every local edit and for every received state that changes the checklist.
   * It is where a device saves.
   *
   * Because it runs before the change takes effect, and a device only ever
   * sends its current checklist, nothing is ever sent that has not been passed
   * to this hook first. A device that crashes and restarts from what it saved
   * therefore never lacks a stamp it has already told another device about.
   *
   * If it throws, the change is not applied and the error reaches the caller.
   * A received state that was dropped this way is not lost: the sender will
   * offer it again at its next greeting.
   */
  readonly onChange?: (state: ChecklistState) => void;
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

  private readonly onChange: ((state: ChecklistState) => void) | undefined;

  constructor(
    readonly id: NodeId,
    readonly clock: HybridClock,
    private readonly send: SendFn,
    options: PeerOptions = {},
  ) {
    this.onChange = options.onChange;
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

  /** Hand a new checklist to `onChange`, then make it this device's checklist. */
  private commit(next: ChecklistState): void {
    this.onChange?.(next);
    this.state = next;
  }

  /** Add an item. Returns its id. */
  add(text: string): string {
    const added = addItem(this.state, this.clock, text);
    this.commit(added.state);
    return added.id;
  }

  setText(id: string, text: string): void {
    this.commit(setText(this.state, this.clock, id, text));
  }

  setDone(id: string, done: boolean): void {
    this.commit(setDone(this.state, this.clock, id, done));
  }

  remove(id: string): void {
    this.commit(removeItem(this.state, id));
  }

  restore(id: string): void {
    this.commit(restoreItem(this.state, this.clock, id));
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
    // A duplicate or out-of-date message changes nothing, so it costs no save.
    if (digestOf(merged) !== digestOf(this.state)) this.commit(merged);
    // Answer only if the sender asked and this device has something it lacks.
    if (message.reply && digestOf(merged) !== digestOf(message.state)) {
      this.send(from, { kind: "state", state: merged, reply: false });
    }
  }
}
