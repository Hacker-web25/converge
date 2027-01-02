import { HybridClock } from "./clock";
import { SimNetwork, type NetworkOptions, type NodeId } from "./network";
import { Peer, type PeerOptions, type PeerSettings, type Refusal, type RefusedBy, type SyncMessage } from "./peer";
import { loadChecklist, saveChecklist } from "./persist";
import { mergeMemberships, unmanaged } from "./roster";
import type { Store } from "./store";

export interface ClusterOptions extends NetworkOptions {
  /** On average, how often each peer greets a random other peer, in ms. Default 100. */
  readonly gossipEvery?: number;
  /** How far the virtual clock moves per step of `run`, in ms. Default 10. */
  readonly tickMs?: number;
  /** What every device's wall clock reads at virtual time 0. Default 1_700_000_000_000. */
  readonly startWall?: number;
  /** How far each device's wall clock is off, in ms (negative means behind). Default 0. */
  readonly skews?: Readonly<Record<NodeId, number>>;
  /**
   * How far ahead of its own wall clock, in ms, each device allows a stamp from another device
   * to be (see `ClockOptions.maxDrift`). Default: no limit.
   */
  readonly maxDrift?: number;
  /**
   * Where each device keeps its copies, given its name. When this is set, every
   * device saves its checklist, its frontier, its roster and the removals it forgot to those stores after each
   * change, starts from whatever they already hold, and can be `restart`ed. Called once per device.
   */
  readonly storage?: (id: NodeId) => readonly Store[];
  /**
   * Settings for every device's `Peer`, such as when to send a whole list and how many
   * items to send in a message. A restarted device gets the same ones.
   */
  readonly peer?: PeerSettings;
}

/** A refusal, with the device that made it: `at` would not take a checklist from `from`. */
export interface ClusterRefusal extends Refusal {
  readonly at: NodeId;
}

/** A device being told it was refused: `device` was told by `by`. */
export interface ClusterRefusedBy extends RefusedBy {
  readonly device: NodeId;
}

/**
 * A few devices joined by a simulated network, all running on one virtual clock.
 *
 * Nothing here uses real time or real randomness: give it a seeded `random` and
 * a run can be replayed exactly. Edit a peer directly (`cluster.peer("a").add(...)`),
 * then `run` the clock and the peers sync by greeting each other.
 */
export class Cluster {
  readonly network: SimNetwork<SyncMessage>;
  /**
   * How many messages the peers have put on the network, by kind. A `hello` is a
   * few bytes; a `state` carries a whole checklist, so this shows how much sync
   * traffic is real work.
   */
  readonly sentByKind: Record<SyncMessage["kind"], number> = { hello: 0, state: 0, summary: 0, slice: 0, refused: 0, cleared: 0, roster: 0 };
  /** Every time a device refused a checklist for stamps too far ahead of its clock, in order. */
  readonly refusals: ClusterRefusal[] = [];
  /** Every time a device was told that another one refused what it sent, in order. */
  readonly refusedBy: ClusterRefusedBy[] = [];
  private readonly byId = new Map<NodeId, Peer>();
  private readonly nextHello = new Map<NodeId, number>();
  private readonly gossipEvery: number;
  private readonly tickMs: number;
  private readonly startWall: number;
  private readonly skews: Readonly<Record<NodeId, number>>;
  private readonly stores = new Map<NodeId, readonly Store[]>();
  private readonly storage: ClusterOptions["storage"];
  private readonly peerOptions: PeerSettings;
  private readonly maxDrift: number | undefined;

  constructor(
    ids: readonly NodeId[],
    private readonly random: () => number,
    options: ClusterOptions = {},
  ) {
    this.gossipEvery = options.gossipEvery ?? 100;
    this.tickMs = options.tickMs ?? 10;
    if (!Number.isInteger(this.gossipEvery) || this.gossipEvery < 1) {
      throw new RangeError(`gossipEvery must be a whole number of at least 1, got ${this.gossipEvery}`);
    }
    if (!Number.isInteger(this.tickMs) || this.tickMs < 1) {
      throw new RangeError(`tickMs must be a whole number of at least 1, got ${this.tickMs}`);
    }

    this.peerOptions = options.peer ?? {};
    this.storage = options.storage;
    this.maxDrift = options.maxDrift;
    this.network = new SimNetwork<SyncMessage>(random, options);
    this.startWall = options.startWall ?? 1_700_000_000_000;
    this.skews = options.skews ?? {};
    for (const id of ids) {
      if (options.storage) this.stores.set(id, options.storage(id));
      this.byId.set(id, this.createPeer(id, 0));
      // Look the peer up on every message, so a restarted device gets its mail.
      this.network.register(id, (from, message) => this.peer(id).receive(from, message));
      // Stagger the first greetings so peers do not all speak at once.
      this.nextHello.set(id, Math.floor(random() * this.gossipEvery));
    }
  }

  /**
   * Build a device: a clock that reads `wallOffset` ms off the cluster's time
   * (on top of the device's own skew), and a peer that saves to the device's
   * stores and starts from what they hold, if it has any: the list, the frontier, the roster, whether
   * it is still joining, and the removals it forgot, so that a device that restarts still turns away an add whose
   * removal it forgot. `joining` says that a device is being made to join a roster, which it is only the
   * first time; after that what the copies say is what counts. A device whose copies say it was joining
   * may hold a list, since it can write before it is told the roster, and it starts from it.
   */
  private createPeer(id: NodeId, wallOffset: number, joining = false): Peer {
    const skew = this.skews[id] ?? 0;
    const clock = new HybridClock(id, () => this.startWall + skew + wallOffset + this.network.now, {
      ...(this.maxDrift === undefined ? {} : { maxDrift: this.maxDrift }),
    });
    const send = (to: NodeId, message: SyncMessage) => {
      this.sentByKind[message.kind]++;
      this.network.send(id, to, message);
    };
    const settings: PeerSettings = {
      ...this.peerOptions,
      onRefuse: (refusal) => {
        this.refusals.push({ at: id, ...refusal });
        this.peerOptions.onRefuse?.(refusal);
      },
      onRefusedBy: (refused) => {
        this.refusedBy.push({ device: id, ...refused });
        this.peerOptions.onRefusedBy?.(refused);
      },
    };
    const copies = this.stores.get(id);
    if (!copies) return new Peer(id, clock, send, { ...settings, joining });
    const loaded = loadChecklist(copies);
    const membership = mergeMemberships(loaded.membership, { ...unmanaged(), joining });
    // The roster is saved before the device holds it, and so before it can tell anyone, the way a list is.
    // The device is not there yet when it is made, but it is when a roster is taken in or admitted.
    let device: Peer | undefined;
    const made = new Peer(id, clock, send, {
      ...settings,
      state: loaded.state,
      frontier: loaded.frontier,
      forgotten: loaded.forgotten,
      roster: membership.roster,
      ...(membership.retired === undefined ? {} : { retired: membership.retired }),
      joining: membership.joining,
      // What a device wrote while it was joining is in its copies with the flag, and starts again from them.
      resuming: loaded.membership.joining,
      // What the device forgot is saved in the same document as the list it forgot it from.
      onChange: (state, frontier) => saveChecklist(copies, state, frontier, (device as Peer).membership(), (device as Peer).forgotten()),
      // The devices retired are saved with the roster, so a device that restarts still turns a retired one away.
      onRoster: (roster, retired) =>
        saveChecklist(
          copies,
          (device as Peer).state,
          (device as Peer).frontier,
          retired.size === 0 ? { roster, joining: false } : { roster, joining: false, retired },
          (device as Peer).forgotten(),
        ),
    });
    device = made;
    return made;
  }

  /**
   * Make a device and put it on the network after the cluster has started, as a device that is joining a roster. It
   * has no list and no roster, and takes no list from any device until a roster that names it and the sender
   * reaches it. Nothing admits it: a device on the roster has to (`Peer.admit`), or `join` does both.
   */
  addDevice(id: NodeId): Peer {
    if (this.byId.has(id)) throw new Error(`device already exists: ${id}`);
    if (this.storage) this.stores.set(id, this.storage(id));
    const joined = this.createPeer(id, 0, true);
    this.byId.set(id, joined);
    // A device that is joining says so in its copies at once, so that one that restarts before it hears
    // anything is still joining and not open to every device.
    const copies = this.stores.get(id);
    if (copies) saveChecklist(copies, joined.state, joined.frontier, joined.membership(), joined.forgotten());
    this.network.register(id, (from, message) => this.peer(id).receive(from, message));
    // Its first greeting comes within one interval, like the first greetings of the devices the cluster began with.
    this.nextHello.set(id, this.network.now + Math.floor(this.random() * this.gossipEvery));
    return this.peer(id);
  }

  /**
   * Add a device to the cluster and have `via`, a device on the roster, admit it. The new device is told the roster,
   * and is given the list by the first device that counts it which greets it.
   */
  join(id: NodeId, via: NodeId): Peer {
    this.peer(via); // fail on an unknown device before adding one
    const joined = this.addDevice(id);
    this.peer(via).admit(id);
    return joined;
  }

  /**
   * Have `by`, a device that counts, retire `device`: it stops counting on `by` and on every device that hears of it,
   * for good (`Peer.retire`). It is how a device that will not come back stops holding up the forgetting of removals.
   * The retired device need not be running, and is not asked. Returns false when it was retired already.
   */
  retire(by: NodeId, device: NodeId): boolean {
    return this.peer(by).retire(device);
  }

  /** Make `id` the first device on a roster, which it then holds alone (`Peer.found`). */
  found(id: NodeId): void {
    this.peer(id).found();
  }

  /**
   * Make a device crash and start again. Everything it held in memory is gone;
   * it comes back with a new clock and the checklist it had saved. Since each
   * change is saved before it takes effect, that is everything it held, including
   * an edit it made but never got to send. `wallOffset` shifts the new clock
   * (negative is behind), as when a device restarts with its clock reset.
   * Messages already on their way to it are delivered to the new device.
   *
   * Needs the cluster to have been built with `storage`.
   */
  restart(id: NodeId, wallOffset = 0): Peer {
    this.peer(id); // fail on an unknown device
    if (!this.stores.has(id)) throw new Error("restart needs a cluster built with storage");
    const revived = this.createPeer(id, wallOffset);
    this.byId.set(id, revived);
    return revived;
  }

  /** One device by name. */
  peer(id: NodeId): Peer {
    const peer = this.byId.get(id);
    if (!peer) throw new Error(`unknown node: ${id}`);
    return peer;
  }

  /** Every device, in the order they were given. */
  get peers(): Peer[] {
    return [...this.byId.values()];
  }

  /** Let `ms` of virtual time pass, with peers greeting each other and messages flowing. */
  run(ms: number): void {
    if (!Number.isInteger(ms) || ms < 0) {
      throw new RangeError(`run needs a whole number of milliseconds, got ${ms}`);
    }
    for (let elapsed = 0; elapsed < ms; ) {
      const step = Math.min(this.tickMs, ms - elapsed);
      this.greetIfDue();
      this.network.advance(step);
      elapsed += step;
    }
  }

  /**
   * Have the devices on `roster` (all of them unless it is given) forget the removals that every device
   * on the roster is known to hold, each by its own knowledge (see `Peer.clear`). The roster is who
   * counts: a device that is left off it is not asked and does not clear. Returns how many removals were
   * forgotten, counting each device's own.
   */
  clear(roster: readonly NodeId[] = [...this.byId.keys()]): number {
    let forgotten = 0;
    for (const id of roster) forgotten += this.peer(id).clear(roster);
    return forgotten;
  }

  /**
   * Have every device forget the removals that every device on its own roster is known to hold (`Peer.clear` with
   * no roster given). A device with no roster forgets nothing. Returns how many removals were forgotten, counting
   * each device's own. Unlike `clear`, nobody says who counts: each device uses the roster it holds.
   */
  clearOnRosters(): number {
    let forgotten = 0;
    for (const peer of this.byId.values()) forgotten += peer.clear();
    return forgotten;
  }

  /** Do all devices hold exactly the same checklist? */
  converged(): boolean {
    const [first, ...rest] = this.peers;
    if (!first) return true;
    const digest = first.digest();
    return rest.every((peer) => peer.digest() === digest);
  }

  /**
   * Run until every device holds the same checklist, for at most `maxMs`.
   * Returns how many ms it took (0 if they already agreed), or undefined if they
   * still disagreed when time ran out.
   *
   * Once all devices agree they stay in agreement: a message still on its way
   * can only carry a state that every device already includes.
   */
  runUntilConverged(maxMs: number): number | undefined {
    if (!Number.isInteger(maxMs) || maxMs < 0) {
      throw new RangeError(`runUntilConverged needs a whole number of milliseconds, got ${maxMs}`);
    }
    let elapsed = 0;
    while (!this.converged()) {
      if (elapsed >= maxMs) return undefined;
      const step = Math.min(this.tickMs, maxMs - elapsed);
      this.run(step);
      elapsed += step;
    }
    return elapsed;
  }

  /** Each peer whose turn has come greets one random other peer, then waits a random while. */
  private greetIfDue(): void {
    for (const peer of this.byId.values()) {
      if (this.network.now < (this.nextHello.get(peer.id) ?? 0)) continue;
      const others = [...this.byId.keys()].filter((id) => id !== peer.id);
      const target = others[Math.floor(this.random() * others.length)];
      if (target !== undefined) peer.hello(target);
      // Wait between half and one and a half intervals, so the average is `gossipEvery`.
      const wait = Math.max(1, Math.round(this.gossipEvery * (0.5 + this.random())));
      this.nextHello.set(peer.id, this.network.now + wait);
    }
  }
}
