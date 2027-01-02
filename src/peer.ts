import { FINGERPRINT_LENGTH, bucketCount, bucketDigests, bucketOf, differingBuckets, isBucketCount, itemsInBuckets } from "./buckets";
import { itemCount, withoutKnown } from "./bundles";
import {
  addItem,
  emptyChecklist,
  listItems,
  removeItem,
  restoreItem,
  setDone,
  setText,
  syncChecklist,
  type ChecklistItem,
  type ChecklistState,
} from "./checklist";
import { ClockDriftError, type HybridClock } from "./clock";
import { digestOf } from "./digest";
import { emptyForgotten, mergeForgotten, newestForgotten, type Forgotten } from "./forgotten";
import { dominates, emptyFrontier, frontierOf, mergeFrontiers, newestStamp, type Frontier } from "./frontier";
import type { NodeId } from "./network";
import { byCode } from "./order";
import { isTag, type Tag } from "./orset";
import { bucketRuns, splitState } from "./pieces";
import {
  admitDevice,
  countingRoster,
  emptyRoster,
  MAX_MEMBERS,
  membersOf,
  membershipProblem,
  mergeRosters,
  retireDevice,
  rosterDigest,
  sameRoster,
  type Membership,
  type Roster,
} from "./roster";
import { clearTombstones, dropTags } from "./tombstones";

/**
 * What devices say to each other.
 *
 * - `hello` carries only a digest. It is cheap, and lets the receiver see
 *   whether the sender already has the same checklist.
 * - `summary` is how a device with a long list says what it has, without sending
 *   the list: the fingerprint of the whole list in `digest`, its items sorted into
 *   `count` groups (see `bucketCount`), and one fingerprint for each group, written
 *   one after another in `digests`. The receiver compares them with its own and
 *   answers with a `slice`.
 * - `slice` carries the sender's items from the groups named in `buckets` that
 *   differ between the two devices, and asks for the receiver's items from the
 *   same groups. Only the items of those groups are sent, so a long list that
 *   differs in a few places costs a few groups, not the whole list. When the
 *   groups that differ hold more items than `PeerOptions.pieceSize`, they go in
 *   several slices, each naming and carrying whole groups.
 * - `state` carries a checklist. When `reply` is true the sender also wants the
 *   receiver's checklist back, or rather whatever of it the sender lacks. A `state` is
 *   normally a whole checklist, and a reply to one is only the items the sender does not
 *   have as they are, in as many messages as it takes to keep each short (see
 *   `PeerOptions.pieceSize`). Either way it is a checklist that stands on its own, and
 *   merging it is all the receiver does.
 * - `refused` tells a device that what it sent was not taken in, and why: the newest stamp
 *   in it was `aheadBy` milliseconds ahead of the receiver's wall clock, and the receiver
 *   allows `limit`. Either clock may be the wrong one; the message only says how far apart
 *   they are. It asks for nothing and is never answered.
 * - `cleared` tells a device that sent a removal that the sender held it and has forgotten it (see
 *   `Peer.clear`), naming the tags. The receiver learns from it that the sender held the removal,
 *   which a device that has not forgotten the removal yet needs to know, since the sender no longer
 *   holds anything that would show it. It asks for nothing and is never answered.
 * - `roster` carries every device the sender has admitted (see `Peer.roster`), and in `retired`, when it has
 *   retired any, the ones on it that no longer count. The receiver joins both to its own when the sender is a
 *   device it counts, or when it has no roster at all and must start somewhere. When `reply` is true the sender
 *   also wants the receiver's roster back, and gets it if it differs. A roster is only names, so the whole of it
 *   is sent every time, and joining one is safe to repeat and to do in any order, which is why a lost or doubled
 *   message needs nothing done about it.
 *
 * A device that has a roster puts the fingerprint of it on each `hello`, `state`, `summary`, `slice` and
 * `cleared` it sends (`rosterDigest`). It says which devices the sender counts at the moment it says what it
 * holds, and a `hello` whose fingerprint is not the receiver's starts an exchange of rosters.
 */
export type SyncMessage =
  | { readonly kind: "hello"; readonly digest: string; readonly rosterDigest?: string }
  | { readonly kind: "refused"; readonly aheadBy: number; readonly limit: number }
  | { readonly kind: "cleared"; readonly tags: readonly string[]; readonly rosterDigest?: string }
  | { readonly kind: "roster"; readonly roster: Roster; readonly reply: boolean; readonly retired?: Roster }
  | { readonly kind: "state"; readonly state: ChecklistState; readonly reply: boolean; readonly rosterDigest?: string }
  | {
      readonly kind: "summary";
      readonly digest: string;
      readonly count: number;
      readonly digests: string;
      readonly rosterDigest?: string;
    }
  | {
      readonly kind: "slice";
      readonly count: number;
      readonly buckets: readonly number[];
      readonly state: ChecklistState;
      readonly rosterDigest?: string;
    };

/**
 * The messages that can show another device that this one holds something, and so carry `rosterDigest`: the
 * fingerprint of the roster the sender counts, put there by a device that has one. A device that has none
 * leaves it off, and a message from before rosters existed has none.
 */
export type MarkedMessage = Extract<SyncMessage, { kind: "hello" | "state" | "summary" | "slice" | "cleared" }>;

/** How a peer puts a message on the network. */
export type SendFn = (to: NodeId, message: SyncMessage) => void;

/**
 * A message that a device would not take, because the newest stamp in it was too far ahead of
 * the device's own wall clock (see `ClockOptions.maxDrift`). Nothing in the message was kept.
 */
export interface Refusal {
  /** The device that sent it. */
  readonly from: NodeId;
  /** How far ahead of this device's wall clock its newest stamp was, in milliseconds. */
  readonly aheadBy: number;
  /** The limit it went over, in milliseconds. */
  readonly limit: number;
}

/**
 * What a device is told when another device would not take what it sent: the other device
 * is `by`, and its clock said the stamp was `aheadBy` milliseconds ahead, over a limit of `limit`.
 * It means this device's clock and the other's are further apart than the other allows. It does
 * not say which of the two is right.
 */
export interface RefusedBy {
  readonly by: NodeId;
  readonly aheadBy: number;
  readonly limit: number;
}

/** Optional settings for a `Peer`. */
export interface PeerOptions {
  /**
   * A checklist to start from instead of an empty one, such as one loaded from
   * storage after a restart.
   *
   * The device's clock is moved past every stamp in it, whatever the limit on its drift:
   * the checklist is this device's own, and it must be able to open it. A restarted device has
   * a new clock, and its wall time may be behind what it was (a clock that was
   * reset, a flat battery). Without this, the first thing it added could get
   * the same stamp as something it added before the restart, and two different
   * items or values would share one identity.
   */
  readonly state?: ChecklistState;
  /**
   * The frontier that was saved with `state`: the newest stamp the device held from each device
   * before it stopped, which can be further on than the checklist shows. The device's clock is
   * moved past the newest stamp in it, like the checklist's. A frontier that is behind the
   * checklist is not trusted: the device starts from the join of the two.
   */
  readonly frontier?: Frontier;
  /**
   * Called with the new checklist, and the device's new frontier, just before they replace the
   * current ones, for every local edit and for every received state that changes the checklist.
   * It is where a device saves.
   *
   * Because it runs before the change takes effect, and a device only ever
   * sends its current checklist or a part of it, nothing is ever sent that has
   * not been passed to this hook first. A device that crashes and restarts from what it saved
   * therefore never lacks a stamp it has already told another device about.
   *
   * If it throws, the change is not applied and the error reaches the caller.
   * A received state that was dropped this way is not lost: the sender will
   * offer it again at its next greeting.
   */
  readonly onChange?: (state: ChecklistState, frontier: Frontier) => void;
  /**
   * Called each time this device refuses a checklist, or a part of one, because its newest
   * stamp is further ahead of this device's wall clock than the clock's `maxDrift` allows.
   * Nothing from that message is merged or saved, and the only thing sent back is a
   * `refused` message that tells the sender why. The sender offers the same again at its
   * next greeting, so this can be called many times for one cause; whoever shows it to a
   * person should show it once.
   */
  readonly onRefuse?: (refusal: Refusal) => void;
  /**
   * Called when another device sends a `refused` message: it would not take what this device
   * sent, because its clock puts this device's newest stamp too far ahead. This device's
   * changes will not reach it until the two clocks are closer, or the stamps are. The same
   * cause is told again at every greeting, so whoever shows it to a person should show it once.
   */
  readonly onRefusedBy?: (refused: RefusedBy) => void;
  /**
   * A list with up to this many items is sent whole when another device is found to
   * differ; a longer one is compared group by group first. A whole list that short is
   * about as small as the fingerprints would be, and it saves a round trip. Default 64.
   */
  readonly wholeStateUpTo?: number;
  /**
   * The most items one message carries when a device answers with the items the other
   * lacks. A longer answer goes as several messages, each a checklist of its own that
   * the receiver merges as it arrives. A message has a size limit on a real channel, so
   * this is what lets a device that is far behind catch up on a list of any length.
   * Default 250.
   */
  readonly pieceSize?: number;
  /**
   * How many other devices this device keeps a view of (see `Peer.seenBy`). A device that
   * has been written to by this many names is not given a view of a new one, unless it has
   * already written something this device holds, so that a stranger that makes up names
   * cannot make this device keep an unbounded amount. Default `MAX_VIEWS`.
   */
  readonly maxViews?: number;
  /**
   * Called when what this device knows of another device grows (see `Peer.seenBy`), with the
   * device and its new view. It is not called when a message shows nothing new, which is most
   * of them once the devices are in step. It cannot refuse anything: an error from it reaches
   * whoever delivered the message.
   */
  readonly onView?: (device: NodeId, view: Frontier) => void;
  /**
   * How many removals this device remembers having forgotten (see `Peer.clear`), so as not to take
   * them back from a device that still holds them. Past this the oldest are let go of, and one of
   * those can come back from a device that holds it, as a removal, until it is forgotten again.
   * 0 remembers none. It is the newest ones by stamp that are kept. Default `MAX_CLEARED`.
   */
  readonly maxCleared?: number;
  /**
   * The removals this device had forgotten before it stopped, as `Peer.forgotten` gave them and it saved them. A
   * device that starts from them turns away an add that one of them covered, as it did before it stopped, and does not
   * take back a removal that a device which still holds it sends. Without them a device that starts again has
   * forgotten that it forgot. At most `maxCleared` are kept, the newest by stamp, and a tag that is not written as
   * this program writes tags is refused with a `RangeError`.
   */
  readonly forgotten?: Forgotten;
  /**
   * The roster to start from: the devices that count (see `Peer.roster`). A device that was given one
   * before it stopped starts from it. Without one the device is not managed, and does what it always did.
   */
  readonly roster?: Roster;
  /**
   * The devices on `roster` that were retired (see `Peer.retired`), for a device that saved them and starts again.
   * Every one of them must be on the roster. Without it nobody was retired.
   */
  readonly retired?: Roster;
  /**
   * Say that this device is joining a group of devices that have a roster, and does not have it yet. It
   * has nothing, and it takes nothing from any device until it holds a roster that names the sender, so the
   * list it is first given comes from a device that counts. Ignored when `roster` is given. A device
   * that has a list of its own cannot join: it would bring along whatever was forgotten before it came.
   */
  readonly joining?: boolean;
  /**
   * Say that the list in `state` is what this device wrote while it was joining, because it saved it and starts
   * again. A device that is joining takes nothing, so everything in such a list is its own and new, and it can start
   * from it. Without this a joining device that is given a list is refused. Only a device that saved its own
   * writes while it was joining can say it: a list from anywhere else brings back what the others forgot.
   * Ignored when the device is not joining.
   */
  readonly resuming?: boolean;
  /**
   * Called with the new roster, and the devices on it that were retired, just before they replace the current
   * ones, whether this device admitted or retired someone or took in a roster from another device. It is where a
   * device saves them, and the same rule holds as for `onChange`: a roster that was not passed to it is never put
   * on a message. If it throws, nothing changes and the error reaches the caller.
   */
  readonly onRoster?: (roster: Roster, retired: Roster) => void;
  /**
   * Called when a device that is not on the roster greets this one, which is how a device that wants to
   * join makes itself known. Only a device that is on the roster hears it, since only such a device can
   * admit another, and who may join is decided by whoever answers by calling `admit`. The same device is
   * heard at every greeting until it is admitted, so whoever shows it to a person should show it once.
   */
  readonly onJoinRequest?: (device: NodeId) => void;
}

/**
 * The settings of a `Peer` that are about how it syncs, as opposed to where it starts from
 * and what it does on a change, which whoever makes the peer looks after. A cluster or a
 * device takes these and hands them to every peer it makes.
 */
export type PeerSettings = Omit<
  PeerOptions,
  "state" | "frontier" | "onChange" | "roster" | "retired" | "joining" | "resuming" | "onRoster" | "forgotten"
>;

/** The default for `PeerOptions.wholeStateUpTo`. */
export const WHOLE_STATE_UP_TO = 64;

/** The default for `PeerOptions.pieceSize`. */
export const PIECE_SIZE = 250;

/** The default for `PeerOptions.maxViews`. */
export const MAX_VIEWS = 100;

/** The default for `PeerOptions.maxCleared`. */
export const MAX_CLEARED = 10_000;

/** The most tags one `cleared` message names. The wire format refuses a longer one. */
export const MAX_NOTICE_TAGS = 1_000;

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

  /**
   * The newest stamp this device has held from each device, itself included. It only grows, and
   * unlike `frontierOf(state)` it does not fall when a write is replaced by a newer one and its
   * stamp goes with it. It is never behind the checklist. Replaced, never changed in place.
   */
  frontier: Frontier = emptyFrontier();

  /**
   * Every device that was ever admitted, the retired ones included. It only grows, and it is empty for a device that
   * is not managed. It is made by `found` and `admit` and merged from other devices (see `Peer.receive`). The devices
   * that count are the ones on it that were not retired (see `members`). Replaced, never changed in place.
   */
  roster: Roster = emptyRoster();

  /**
   * The devices on the roster that no longer count, because one that counted retired them (see `retire`). It only
   * grows too, and nothing takes a name out of it, so a device that was retired stays retired. Replaced, never changed
   * in place.
   */
  retired: Roster = emptyRoster();

  /** The devices that count: the roster less the retired ones. What is worked out from the roster is worked out for this. */
  private counting: Roster = emptyRoster();
  private readonly joining: boolean;
  private readonly onRoster: ((roster: Roster, retired: Roster) => void) | undefined;
  private readonly onJoinRequest: ((device: NodeId) => void) | undefined;
  private readonly views = new Map<NodeId, Frontier>();
  private readonly removalViews = new Map<NodeId, Set<Tag>>();
  private readonly removalSources = new Map<NodeId, ReadonlySet<Tag>>();
  /** The removals this device forgot, at most `maxCleared` of them, the newest by stamp. Replaced, never changed in place. */
  private cleared: Forgotten = emptyForgotten();
  private readonly maxCleared: number;
  private readonly maxViews: number;
  private readonly onView: ((device: NodeId, view: Frontier) => void) | undefined;
  private readonly onChange: ((state: ChecklistState, frontier: Frontier) => void) | undefined;
  private readonly onRefuse: ((refusal: Refusal) => void) | undefined;
  private readonly onRefusedBy: ((refused: RefusedBy) => void) | undefined;
  private readonly wholeStateUpTo: number;
  private readonly pieceSize: number;

  constructor(
    readonly id: NodeId,
    readonly clock: HybridClock,
    private readonly send: SendFn,
    options: PeerOptions = {},
  ) {
    this.onChange = options.onChange;
    this.onRefuse = options.onRefuse;
    this.onRefusedBy = options.onRefusedBy;
    this.wholeStateUpTo = options.wholeStateUpTo ?? WHOLE_STATE_UP_TO;
    if (!Number.isSafeInteger(this.wholeStateUpTo) || this.wholeStateUpTo < 0) {
      throw new RangeError(`wholeStateUpTo must be a whole number, 0 or more, got ${this.wholeStateUpTo}`);
    }
    this.pieceSize = options.pieceSize ?? PIECE_SIZE;
    if (!Number.isSafeInteger(this.pieceSize) || this.pieceSize < 1) {
      throw new RangeError(`pieceSize must be a whole number, 1 or more, got ${this.pieceSize}`);
    }
    this.onView = options.onView;
    this.maxViews = options.maxViews ?? MAX_VIEWS;
    if (!Number.isSafeInteger(this.maxViews) || this.maxViews < 0) {
      throw new RangeError(`maxViews must be a whole number, 0 or more, got ${this.maxViews}`);
    }
    this.maxCleared = options.maxCleared ?? MAX_CLEARED;
    if (!Number.isSafeInteger(this.maxCleared) || this.maxCleared < 0) {
      throw new RangeError(`maxCleared must be a whole number, 0 or more, got ${this.maxCleared}`);
    }
    if (options.forgotten) {
      for (const tag of options.forgotten) {
        if (!isTag(tag)) throw new RangeError(`${JSON.stringify(tag)} is not a tag as this program writes them, so it cannot be kept as forgotten`);
      }
      this.cleared = newestForgotten(options.forgotten, this.maxCleared);
    }
    if (options.state) this.state = options.state;
    this.onRoster = options.onRoster;
    this.onJoinRequest = options.onJoinRequest;
    if (options.roster) {
      if (options.roster.size > MAX_MEMBERS) {
        throw new RangeError(`a roster holds at most ${MAX_MEMBERS} devices, got ${options.roster.size}`);
      }
      this.roster = options.roster;
    }
    if (options.retired) {
      const problem = membershipProblem({ roster: this.roster, joining: false, retired: options.retired });
      if (problem !== undefined) throw new RangeError(problem);
      this.retired = options.retired;
    }
    this.counting = countingRoster(this.roster, this.retired);
    this.joining = (options.joining ?? false) && this.roster.size === 0;
    if (this.joining && !options.resuming && (this.state.items.adds.size > 0 || this.state.fields.size > 0)) {
      throw new RangeError("a device that is joining starts with no list: it would bring back what the others forgot");
    }
    this.frontier = mergeFrontiers(options.frontier ?? emptyFrontier(), frontierOf(this.state));
    const newest = newestStamp(this.frontier);
    if (newest) clock.adopt(newest);
  }

  /** The devices that count, in code unit order: the ones on the roster that were not retired. Nobody, for a device that is not managed. */
  members(): NodeId[] {
    return membersOf(this.counting);
  }

  /** True when the device counts: it is on this device's roster and was not retired. With no argument, whether this device does. */
  isMember(device: NodeId = this.id): boolean {
    return this.counting.has(device);
  }

  /** The devices that were retired, in code unit order. */
  retiredDevices(): NodeId[] {
    return membersOf(this.retired);
  }

  /** True when the device was retired. With no argument, whether this device was, which it learns when a device that counts tells it. */
  isRetired(device: NodeId = this.id): boolean {
    return this.retired.has(device);
  }

  /**
   * What this device keeps about who counts, as a device saves it and starts from it again: its roster, the devices
   * on it that were retired, and whether it is still waiting for a roster. Give them to `PeerOptions.roster`,
   * `PeerOptions.retired` and `PeerOptions.joining` and a new device is the one that was saved. A device that holds
   * a roster is not waiting for one, so `joining` is false then, whatever the device was started with. The key
   * for the retired devices is left off when there are none.
   */
  membership(): Membership {
    const joining = this.joining && this.roster.size === 0;
    return this.retired.size === 0 ? { roster: this.roster, joining } : { roster: this.roster, joining, retired: this.retired };
  }

  /**
   * The removals this device forgot and remembers having forgotten: the newest `maxCleared` of them, by stamp. It is
   * what a device saves with its list, and what `PeerOptions.forgotten` starts a device from again, so that a device
   * that is started again still turns away an add whose removal it forgot. Only the tags are kept: the removals and
   * the adds they covered are gone from the list. The set is never changed once made.
   */
  forgotten(): Forgotten {
    return this.cleared;
  }

  /**
   * The fingerprint of the devices this device counts, or undefined when it has no roster. It is what a device puts on
   * a message to say which devices it counts, and what it compares with the fingerprint on a message it gets. It is
   * worked out from the devices that count and not from the whole roster, so a device that retired one and a device
   * that never had it count the same devices and have the same fingerprint.
   */
  rosterDigest(): string | undefined {
    return this.roster.size === 0 ? undefined : rosterDigest(this.counting);
  }

  /**
   * Start a roster with this device on it, for a group that has none. It is how the first device of a
   * group makes the group managed: it holds a roster of one, and others join by being admitted. A
   * device that already has a roster, or that is joining one, cannot found another.
   */
  found(): void {
    if (this.roster.size > 0) throw new Error(`${this.id} already has a roster`);
    if (this.joining) throw new Error(`${this.id} is joining a roster, so it cannot found one`);
    this.commitRoster(admitDevice(this.roster, this.id), this.retired);
  }

  /**
   * Put a device on the roster, so that it counts from now on. Only a device that is on the roster can
   * admit another. Returns false when the device was already on it. A name that a device cannot have, and a full
   * roster, are refused with a `RangeError`.
   *
   * Admitting someone is a decision about who may hold the list, and nothing here makes it: whoever calls
   * this decides. The new device must start with no list of its own (see `PeerOptions.joining`).
   */
  admit(device: NodeId): boolean {
    if (!this.roster.has(this.id)) throw new Error(`${this.id} is not on the roster, so it cannot admit ${device}`);
    if (!this.counting.has(this.id)) throw new Error(`${this.id} was retired, so it cannot admit ${device}`);
    if (this.retired.has(device)) throw new RangeError(`${device} was retired, and a retired device cannot be admitted again`);
    const next = admitDevice(this.roster, device);
    if (next === this.roster) return false;
    this.commitRoster(next, this.retired);
    this.announceRoster();
    return true;
  }

  /**
   * Retire a device: it stops counting, for good, and this device and the ones that hear of it stop waiting for it
   * before they forget a removal. It is how a device that never comes back, a tab that closed for good or a phone
   * that was lost, stops holding every removal up. Only a device that counts can retire one, and only a device that
   * is on the roster can be retired. Returns false when the device was retired already. A device cannot retire itself.
   *
   * It cannot be undone, and that is what makes forgetting safe. A device that is retired is not waited for, so
   * the others may forget a removal that it never showed it held, and if it came back holding the add the removal
   * covers it would bring the item back on every device that forgot it. So it is kept out instead: a retired
   * name cannot be admitted again (see `admit`), and a device that counts gives a retired device no list and
   * takes none from it, whether it is sent at once or after a restart, since the retirement is saved with the
   * roster. Whoever calls this decides that the device is gone, and nothing here checks it: a device that is retired
   * while it is still in use is cut off from the others, and has to start again under another name.
   *
   * The roster and the retired devices are saved before they are sent (see `PeerOptions.onRoster`), and are sent to
   * every device on the roster, the retired one included, so that it learns why it hears nothing.
   */
  retire(device: NodeId): boolean {
    if (!this.counting.has(this.id)) throw new Error(`${this.id} does not count, so it cannot retire ${device}`);
    if (device === this.id) throw new RangeError(`${this.id} cannot retire itself`);
    const next = retireDevice(this.roster, this.retired, device);
    if (next === this.retired) return false;
    this.commitRoster(this.roster, next);
    this.announceRoster();
    return true;
  }

  /**
   * Tell every device on the roster, the new one and the retired ones included, what the roster is. The roster is
   * saved before it is sent (see `commitRoster`). A message that is lost is made up for by a greeting, so nothing
   * waits for an answer.
   */
  private announceRoster(): void {
    for (const device of membersOf(this.roster)) {
      if (device !== this.id) this.send(device, this.rosterMessage(false));
    }
  }

  /** The message that tells what this device holds of the roster: every device, and the retired ones when there are any. */
  private rosterMessage(reply: boolean): SyncMessage {
    return this.retired.size === 0
      ? { kind: "roster", roster: this.roster, reply }
      : { kind: "roster", roster: this.roster, reply, retired: this.retired };
  }

  /**
   * Whether this device gives list data to the device, and takes it from it. A device that is not managed deals
   * with everyone, as it always did. One that has a roster, or is waiting for one, deals only with the devices that
   * count, and only while it counts itself: a device that has not seen itself admitted holds no list, and a device
   * that has not been admitted must not be handed one, since the others do not wait for it before they forget.
   * A device that was retired is in the same place as one that was never admitted, on purpose. It is not waited
   * for either, so what it holds must not come back in, and it must not be given a list it could carry away
   * from the devices that forgot. Everything else a device says goes to anyone, since it holds nothing of the list.
   */
  private dealsWith(device: NodeId): boolean {
    if (this.roster.size === 0 && !this.joining) return true;
    return this.counting.has(this.id) && this.counting.has(device);
  }

  /** Put a message on the network, marked with the fingerprint of the roster this device counts when it has one. */
  private say(to: NodeId, message: MarkedMessage): void {
    const rosterDigest = this.rosterDigest();
    this.send(to, rosterDigest === undefined ? message : { ...message, rosterDigest });
  }

  /** Hand a new roster and the devices retired from it to `onRoster`, then make them this device's. */
  private commitRoster(next: Roster, retired: Roster): void {
    this.onRoster?.(next, retired);
    this.roster = next;
    this.retired = retired;
    this.counting = countingRoster(next, retired);
  }

  /** The items this device currently shows, oldest first. */
  items(): ChecklistItem[] {
    return listItems(this.state);
  }

  /**
   * Hand a new checklist, and the frontier that goes with it, to `onChange`, then make them
   * this device's. The frontier takes in what the new checklist holds and keeps everything it
   * held before, which a checklist that has had a stamp written over may no longer show.
   */
  private commit(next: ChecklistState): void {
    const frontier = mergeFrontiers(this.frontier, frontierOf(next));
    this.onChange?.(next, frontier);
    this.state = next;
    this.frontier = frontier;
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

  /**
   * What this device knows another device holds: a frontier that the other device's own is at
   * least as far on as, for every device in it. It only ever grows, and it is empty for a device
   * that has never sent anything this device could learn from. It is a lower bound, never a
   * guess: it says what the other device has been seen to hold, so it can be behind what the
   * other device holds now, and it is never ahead of it.
   *
   * It is learned from messages that are sent anyway. A `state` or a `slice` from a device
   * holds every stamp in it, so the sender holds every stamp in it. A `hello` or a `summary`
   * whose fingerprint is the same as this device's own checklist's shows that the sender holds
   * the same checklist, so every stamp in it. Nothing is asked for and
   * nothing is acknowledged, so a device that has caught up with this one is only known to have
   * when it next sends something.
   */
  seenBy(device: NodeId): Frontier {
    return this.views.get(device) ?? emptyFrontier();
  }

  /**
   * The other devices this one knows of, by name: the ones it holds a stamp from, and the ones
   * that have sent it something it could learn from. A device that has never written and has
   * never been heard from is not known. There is no way to tell that a device has left for
   * good, so a name stays for as long as this device does.
   */
  devices(): NodeId[] {
    const names = new Set<NodeId>([...this.frontier.keys(), ...this.views.keys()]);
    names.delete(this.id);
    return [...names].sort(byCode);
  }

  /**
   * The devices that are not known to hold every stamp in this device's checklist. A device
   * that has caught up with this one is in the list until it next sends something (see `seenBy`),
   * and one that is known only by a stamp it wrote is in it until it has been heard from. A stamp
   * that a newer write has replaced is not counted, since no device could be missing it. A device that was
   * retired is never in it: nothing is waiting for it, and it is not sent anything.
   */
  behind(): NodeId[] {
    const mine = frontierOf(this.state);
    return this.devices().filter((device) => !this.retired.has(device) && !dominates(this.seenBy(device), mine));
  }

  /**
   * Take in what a message shows a device holds. The device is not this one: a message with
   * this device's own name was sent by another device that shares it, and its stamps say
   * nothing about what this one holds.
   */
  private learn(from: NodeId, held: Frontier): void {
    if (from === this.id) return;
    const before = this.views.get(from);
    if (before === undefined && this.views.size >= this.maxViews && !this.frontier.has(from)) return;
    const after = before === undefined ? held : mergeFrontiers(before, held);
    if (after === before) return;
    this.views.set(from, after);
    this.onView?.(from, after);
  }

  /**
   * The other devices that are known to hold the removal of `tag`, by name: this device holds the
   * removal too, and each of these has been seen to. It is what a device needs to know before it may
   * forget a removal (see `clear`), and like a view it is a lower bound: a device that holds a removal
   * and has not said so is not in the list, and one that is in it holds the removal still, or has
   * forgotten it after every device had it.
   *
   * It is learned from the messages that are sent anyway, by the same two kinds of evidence as a
   * view. A `state` or a `slice` holds the removals in it, so the sender holds them. A `hello` or a
   * `summary` whose fingerprint is the same as this device's own checklist's shows that the sender
   * holds the same checklist, so every removal in it. Only removals this device holds are kept, so
   * what it knows cannot be larger than its own checklist. Like views, this is not saved.
   */
  holdersOfRemoval(tag: Tag): NodeId[] {
    const holders: NodeId[] = [];
    for (const [device, held] of this.removalViews) {
      if (held.has(tag)) holders.push(device);
    }
    return holders.sort(byCode);
  }

  /**
   * The removals this device could forget now: each one that every device that counts is known to
   * hold (see `holdersOfRemoval`). This device itself is not asked, and a name given twice counts
   * once. With nobody else counting, every removal is ready.
   *
   * The devices that count are this device's own (`Peer.members`) unless a roster is given. A device that does not
   * count itself, which includes every device that has no roster and every device that was retired, has no
   * devices it may count and forgets nothing, where an empty roster that is given would make every removal ready.
   * Proof from a device counts only when it and this device counted the same devices when it sent it, and a device
   * admitted since is waited for like the rest, so a device that has joined and not spoken, or that never will,
   * holds every removal up until another device retires it. Once it is retired it is no longer asked, and every
   * device that counts has the same fingerprint of who is left, which is how the proof gets through again.
   *
   * A roster that is given is whoever calls this who says who counts. A device that is left off it is not waited
   * for, so if it holds an add and has not seen its removal, forgetting the removal lets that add come back
   * to every device the next time it syncs.
   */
  clearable(roster?: Iterable<NodeId>): Tag[] {
    if (roster === undefined && !this.counting.has(this.id)) return [];
    const others = [...new Set(roster ?? this.counting)].filter((device) => device !== this.id);
    const ready: Tag[] = [];
    for (const tag of this.state.items.removed) {
      if (others.every((device) => this.removalViews.get(device)?.has(tag))) ready.push(tag);
    }
    return ready.sort(byCode);
  }

  /**
   * Forget the removals `clearable` lists, with the adds they cover, and hand the smaller checklist to
   * `onChange` like any other change. Returns how many were forgotten. What a person sees does not
   * change, and nor do the registers of a removed item, so it can still be restored.
   *
   * The device's frontier keeps every stamp the forgotten tags carried. That is what stops a device that
   * is started again from what it saved from handing out a tag it has used: the checklist alone no
   * longer shows the newest stamp it made.
   *
   * It also remembers the tags (see `PeerOptions.maxCleared`), and `forgotten()` already holds them when the smaller
   * checklist is handed to `onChange`, so a device that saves there saves the list and the memory of what it
   * forgot in one document. If `onChange` throws, nothing was forgotten and the memory is as it was. A device that
   * has not forgotten a removal still sends it, with the add it covers, and without this memory the next merge
   * would put both back.
   * Whatever arrives with a tag it remembers is left out, whether it comes with the removal or without
   * it. Without it means a device that never saw the removal and still holds the add alive, which the
   * roster is there to rule out. If one turns up all the same, its add is turned away here for as long
   * as the tag is remembered.
   */
  clear(roster?: Iterable<NodeId>): number {
    const tags = this.clearable(roster);
    if (tags.length === 0) return 0;
    // The memory is made before the list is handed over, so that what is saved with the smaller list names
    // what it forgot, and it is put back if the list is not taken.
    const before = this.cleared;
    this.remember(tags);
    try {
      this.commit(clearTombstones(this.state, tags));
    } catch (error) {
      this.cleared = before;
      throw error;
    }
    for (const held of this.removalViews.values()) {
      for (const tag of tags) held.delete(tag);
    }
    this.removalSources.clear();
    return tags.length;
  }

  /**
   * Remember that these tags were forgotten, and keep the newest `maxCleared` of all the tags this device forgot,
   * by stamp. It is the tags that decide which are let go of and not the order they were forgotten in, so the same
   * tags are kept by a device that is started again from the ones it saved.
   */
  private remember(tags: readonly Tag[]): void {
    this.cleared = newestForgotten(mergeForgotten(this.cleared, tags), this.maxCleared);
  }

  /**
   * What a device sent, without the adds this device has forgotten the removals of, and without those
   * removals. Merging the rest is all that is done with a message, so what it leaves out does not come
   * back. A message that holds none of them is returned as it is.
   *
   * The sender is told which removals were left out. It still holds them, and it can only forget them
   * when it knows that every device on its roster held them, which a device that has forgotten them no
   * longer shows by anything it sends. An add that came without its removal is left out without a word:
   * its sender holds nothing this device could confirm.
   */
  private withoutCleared(from: NodeId, received: ChecklistState): ChecklistState {
    if (this.cleared.size === 0) return received;
    const found = new Set<Tag>();
    if (received.items.adds.size <= this.cleared.size) {
      for (const tag of received.items.adds.keys()) {
        if (this.cleared.has(tag)) found.add(tag);
      }
    } else {
      for (const tag of this.cleared) {
        if (received.items.adds.has(tag)) found.add(tag);
      }
    }
    if (found.size === 0) return received;
    if (from !== this.id) {
      const forgotten = [...found].filter((tag) => received.items.removed.has(tag)).sort(byCode);
      const size = Math.min(this.pieceSize, MAX_NOTICE_TAGS);
      for (let at = 0; at < forgotten.length; at += size) {
        this.say(from, { kind: "cleared", tags: forgotten.slice(at, at + size) });
      }
    }
    return dropTags(received, found);
  }

  /**
   * Take in that a device holds these removals. Only the ones this device holds itself are kept, so a
   * sender cannot make it remember more than its own checklist has. `own` says the removals are this
   * device's own, which a fingerprint that matches shows the sender to hold, so the same answer is
   * not worked out again for the same checklist.
   */
  private learnRemovals(from: NodeId, held: ReadonlySet<Tag>, rostersAgree: boolean, own = false): void {
    // Proof counts only when the sender and this device count the same devices (`rostersAgree`). A sender that
    // counts one this device has not heard of is held to what that device holds as well, and this device must
    // know that before it forgets anything on the strength of the sender. See `Peer.clear`.
    if (from === this.id || !rostersAgree) return;
    if (own && this.removalSources.get(from) === held) return;
    const mine = this.state.items.removed;
    // Nothing to learn, and nothing to note: a name that shows nothing is not given a place.
    if (mine.size === 0) return;
    const [few, many] = held.size <= mine.size ? [held, mine] : [mine, held];
    let known = this.removalViews.get(from);
    for (const tag of few) {
      if (!many.has(tag)) continue;
      if (known === undefined) {
        // A device that has written something this one holds always gets a place; a stranger only while there is room.
        if (this.removalViews.size >= this.maxViews && !this.frontier.has(from)) return;
        known = new Set();
        this.removalViews.set(from, known);
      }
      known.add(tag);
    }
    if (own) this.removalSources.set(from, held);
  }

  /**
   * Take in that a device holds every removal this device holds in the groups where its summary
   * matches. A group's fingerprint covers each item in it exactly as it is, removals included, so
   * the sender holds the same removals there, and nothing needs to be sent to show it. Without
   * this, two devices that differ in one group could never learn that they agree on the rest, and
   * devices that each forgot something different would wait on each other for good.
   */
  private learnRemovalsInAgreeingGroups(
    from: NodeId,
    count: number,
    differing: readonly number[],
    rostersAgree: boolean,
  ): void {
    const { removed, adds } = this.state.items;
    if (removed.size === 0) return;
    const apart = new Set(differing);
    const matching = new Set<Tag>();
    for (const tag of removed) {
      const id = adds.get(tag);
      if (id !== undefined && !apart.has(bucketOf(id, count))) matching.add(tag);
    }
    this.learnRemovals(from, matching, rostersAgree);
  }

  /** A short fingerprint of this device's whole checklist. */
  digest(): string {
    return digestOf(this.state);
  }

  /** Tell another device what this device has, by fingerprint only. */
  hello(to: NodeId): void {
    this.say(to, { kind: "hello", digest: this.digest() });
  }

  /** Handle a message from another device. */
  receive(from: NodeId, message: SyncMessage): void {
    switch (message.kind) {
      case "hello":
        this.onHello(from, message.digest, message.rosterDigest);
        return;
      case "state":
        this.onState(from, message, message.rosterDigest === this.rosterDigest());
        return;
      case "summary":
        this.onSummary(from, message.digest, message.count, message.digests, message.rosterDigest === this.rosterDigest());
        return;
      case "slice":
        this.onSlice(from, message.count, message.buckets, message.state, message.rosterDigest === this.rosterDigest());
        return;
      case "refused":
        // It asks for nothing, and is not answered, so two devices that refuse each other do not go on forever.
        this.onRefusedBy?.({ by: from, aheadBy: message.aheadBy, limit: message.limit });
        return;
      case "cleared":
        // Nothing to answer: the sender is only saying that it held these, and it is not waiting for anything.
        // A device that does not count shows nothing, since nobody waits for it.
        if (this.dealsWith(from)) {
          this.learnRemovals(from, new Set(message.tags), message.rosterDigest === this.rosterDigest());
        }
        return;
      case "roster":
        this.onRosterMessage(from, message.roster, message.retired, message.reply);
        return;
    }
  }

  private onRosterMessage(from: NodeId, theirs: Roster, theirRetired: Roster | undefined, reply: boolean): void {
    // A roster is believed from a device that counts. A device with no roster has to start from somewhere, so it
    // takes the first it is sent, from anyone. One that would grow the roster past the limit is not taken, and nor
    // is one that retires a device it does not name, which no device sends. A device that was retired is not
    // believed, or it could admit whom it liked, and retire the devices that retired it.
    if (this.roster.size === 0 || this.counting.has(from)) {
      const merged = mergeRosters(this.roster, theirs);
      const retired = theirRetired === undefined ? this.retired : mergeRosters(this.retired, theirRetired);
      const fits = retired === this.retired || [...retired].every((device) => merged.has(device));
      if ((merged !== this.roster || retired !== this.retired) && merged.size <= MAX_MEMBERS && fits) {
        this.commitRoster(merged, retired);
      }
    }
    // The sender asked for this device's roster, and it only gets one if it lacks something, a retirement included:
    // an answer is never answered.
    if (reply && !(sameRoster(this.roster, theirs) && sameRoster(this.retired, theirRetired ?? emptyRoster()))) {
      this.send(from, this.rosterMessage(false));
    }
  }

  private onHello(from: NodeId, digest: string, theirRoster: string | undefined): void {
    const rostersAgree = theirRoster === this.rosterDigest();
    // A greeting that counts other devices than this one does is how two devices find out that their rosters
    // differ. Each asks the other for its roster, and each joins what it is sent, so they end up counting the
    // same devices. It costs nothing while they agree, which is nearly always.
    if (!rostersAgree) {
      this.send(from, this.rosterMessage(true));
    }
    if (!this.dealsWith(from)) {
      // A device that does not count is told who does, above, and given nothing of the list. If it wants to
      // join, this is how it says so.
      if (this.counting.has(this.id) && !this.retired.has(from)) this.onJoinRequest?.(from);
      return;
    }
    // Same fingerprint means same checklist, so there is nothing to send. It also means the
    // sender holds every stamp this device's checklist does, which is worth knowing.
    if (digest === this.digest()) {
      this.learn(from, frontierOf(this.state));
      this.learnRemovals(from, this.state.items.removed, rostersAgree, true);
      return;
    }
    const items = itemCount(this.state);
    if (items <= this.wholeStateUpTo) {
      this.say(from, { kind: "state", state: this.state, reply: true });
      return;
    }
    // A long list is not sent to find out how it differs: say what is in each group instead.
    const count = bucketCount(items);
    this.say(from, { kind: "summary", digest: this.digest(), count, digests: bucketDigests(this.state, count) });
  }

  private onState(from: NodeId, message: Extract<SyncMessage, { kind: "state" }>, rostersAgree: boolean): void {
    // A list from a device that does not count is turned away whole: nothing of it is merged, learned or answered.
    if (!this.dealsWith(from)) return;
    // A checklist, or a part of one: merge it in. Merging is safe to repeat and to do out of
    // order, so a duplicated or late message does no harm. What this device has forgotten stays out.
    const heard = this.withoutCleared(from, message.state);
    const merged = this.merge(from, heard);
    // The sender holds what it sent, whether or not this device took it in.
    this.learn(from, frontierOf(message.state));
    this.learnRemovals(from, message.state.items.removed, rostersAgree);
    // A checklist that was refused for its clock changed nothing here, but the sender still asked
    // for what this device holds that it lacks, and that is safe to give: these stamps are not
    // the ones that are too far ahead. Without it, a device whose clock is off would hear of
    // nothing new until it greeted again. What goes back is never answered (see `sendPieces`).
    const held = merged ?? this.state;
    // Answer only if the sender asked and this device has something it lacks. The sender's
    // whole checklist is in hand, so what it lacks is known exactly, and that is all that
    // goes back: the items it has never heard of, and the ones it holds older.
    if (message.reply) {
      this.sendPieces(from, withoutKnown(held, heard));
    }
  }

  private onSummary(from: NodeId, digest: string, count: number, digests: string, rostersAgree: boolean): void {
    if (!this.dealsWith(from)) return;
    // A summary that does not make sense is not answered. A device that reads text off a
    // channel has already refused it; this is for a message that arrives some other way.
    if (!isBucketCount(count) || digests.length !== count * FINGERPRINT_LENGTH) return;
    const differing = differingBuckets(bucketDigests(this.state, count), digests);
    if (differing.length === 0) {
      // The same checklist as the sender's: a summary that was overtaken, or sent twice.
      if (digest === this.digest()) {
        this.learn(from, frontierOf(this.state));
        this.learnRemovals(from, this.state.items.removed, rostersAgree, true);
        return;
      }
      // Every group is the same, yet the checklists are not. The groups cover everything in a
      // checklist that has items, so this is not a difference a slice can carry: it is a clash
      // of fingerprints, or something in the checklist that no item owns. Whatever it is, the
      // whole checklist settles it, and the sender merges and answers.
      this.say(from, { kind: "state", state: this.state, reply: true });
      return;
    }
    this.learnRemovalsInAgreeingGroups(from, count, differing, rostersAgree);
    // The items of the differing groups go in slices of about `pieceSize` items, each naming
    // only the groups it carries. A group is never cut, because the receiver answers a slice
    // with its own items from the groups named, and can only tell which of them the sender
    // lacks if it has been given the sender's whole group.
    for (const buckets of bucketRuns(this.state, count, differing, this.pieceSize)) {
      this.say(from, { kind: "slice", count, buckets, state: itemsInBuckets(this.state, count, buckets) });
    }
  }

  private onSlice(
    from: NodeId,
    count: number,
    buckets: readonly number[],
    state: ChecklistState,
    rostersAgree: boolean,
  ): void {
    if (!this.dealsWith(from)) return;
    const heard = this.withoutCleared(from, state);
    const merged = this.merge(from, heard);
    this.learn(from, frontierOf(state));
    this.learnRemovals(from, state.items.removed, rostersAgree);
    if (!isBucketCount(count)) return;
    // The sender's items from these groups are all in hand, so the answer is exactly what
    // it lacks from them: this device's items in the same groups, less what it just sent. A
    // slice that was refused for its clock is answered the same way, from what this device holds.
    this.sendPieces(from, withoutKnown(itemsInBuckets(merged ?? this.state, count, buckets), heard));
  }

  /**
   * Send a part of the checklist that the other device lacks, as one message or, when it
   * has more items than `pieceSize`, as several. Pieces do not ask for an answer: the
   * receiver is being told what it lacks, and the pieces are not the whole of what this
   * device holds, so an answer to each would only send back what it already has.
   */
  private sendPieces(to: NodeId, news: ChecklistState): void {
    for (const piece of splitState(news, this.pieceSize)) {
      this.say(to, { kind: "state", state: piece, reply: false });
    }
  }

  /**
   * Merge a checklist, or a part of one, into this device's, saving first if that changes
   * anything. Returns what the device holds afterwards, or nothing if the message was refused
   * because its stamps are too far ahead of this device's clock: then nothing was merged, and
   * the sender has been told so.
   */
  private merge(from: NodeId, received: ChecklistState): ChecklistState | undefined {
    let merged: ChecklistState;
    try {
      merged = syncChecklist(this.state, received, this.clock);
    } catch (error) {
      if (!(error instanceof ClockDriftError)) throw error;
      this.onRefuse?.({ from, aheadBy: error.aheadBy, limit: error.limit });
      this.send(from, { kind: "refused", aheadBy: error.aheadBy, limit: error.limit });
      return undefined;
    }
    // A duplicate or out-of-date message changes nothing, so it costs no save.
    if (digestOf(merged) !== digestOf(this.state)) this.commit(merged);
    return merged;
  }
}
