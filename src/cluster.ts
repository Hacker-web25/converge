import { HybridClock } from "./clock";
import { SimNetwork, type NetworkOptions, type NodeId } from "./network";
import { Peer, type SyncMessage } from "./peer";

export interface ClusterOptions extends NetworkOptions {
  /** On average, how often each peer greets a random other peer, in ms. Default 100. */
  readonly gossipEvery?: number;
  /** How far the virtual clock moves per step of `run`, in ms. Default 10. */
  readonly tickMs?: number;
  /** What every device's wall clock reads at virtual time 0. Default 1_700_000_000_000. */
  readonly startWall?: number;
  /** How far each device's wall clock is off, in ms (negative means behind). Default 0. */
  readonly skews?: Readonly<Record<NodeId, number>>;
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
  readonly sentByKind: Record<SyncMessage["kind"], number> = { hello: 0, state: 0 };
  private readonly byId = new Map<NodeId, Peer>();
  private readonly nextHello = new Map<NodeId, number>();
  private readonly gossipEvery: number;
  private readonly tickMs: number;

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

    this.network = new SimNetwork<SyncMessage>(random, options);
    const startWall = options.startWall ?? 1_700_000_000_000;
    for (const id of ids) {
      const skew = options.skews?.[id] ?? 0;
      const clock = new HybridClock(id, () => startWall + skew + this.network.now);
      const peer = new Peer(id, clock, (to, message) => {
        this.sentByKind[message.kind]++;
        this.network.send(id, to, message);
      });
      this.byId.set(id, peer);
      this.network.register(id, (from, message) => peer.receive(from, message));
      // Stagger the first greetings so peers do not all speak at once.
      this.nextHello.set(id, Math.floor(random() * this.gossipEvery));
    }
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
