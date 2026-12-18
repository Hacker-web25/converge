/** The name of one device on the simulated network. */
export type NodeId = string;

export interface NetworkOptions {
  /** Shortest delivery delay in ms (at least 1). Default 1. */
  readonly minDelay?: number;
  /** Longest delivery delay in ms. Default: the same as `minDelay`. */
  readonly maxDelay?: number;
  /** Chance from 0 to 1 that a message is silently lost. Default 0. */
  readonly dropRate?: number;
  /** Chance from 0 to 1 that a message that was not lost arrives twice. Default 0. */
  readonly duplicateRate?: number;
}

/** Running totals, handy for checking what the network did. */
export interface NetworkStats {
  /** Calls to `send`. */
  readonly sent: number;
  /** Messages handed to a handler. */
  readonly delivered: number;
  /** Messages the network lost. */
  readonly dropped: number;
  /** Extra copies the network made. */
  readonly duplicated: number;
  /** Messages lost because a partition separated sender and receiver. */
  readonly blocked: number;
}

/** Called when a message reaches a node. */
export type Handler<M> = (from: NodeId, message: M) => void;

interface InFlight<M> {
  /** Send order, used to keep delivery order stable when two messages are due together. */
  readonly seq: number;
  readonly deliverAt: number;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly message: M;
}

/**
 * An in-memory network that runs on a virtual clock, so a test can control
 * time exactly and replay a run. Nothing here uses real time.
 *
 * Messages are handed to the destination's handler when the clock reaches their
 * delivery time. Handlers may send more messages while they run.
 *
 * Each message gets a random delay between `minDelay` and `maxDelay`, so a
 * message sent later can overtake one sent earlier. All randomness comes from
 * the `random` function given to the constructor, so a seeded generator makes a
 * run repeatable.
 */
export class SimNetwork<M> {
  private time = 0;
  private nextSeq = 0;
  private readonly handlers = new Map<NodeId, Handler<M>>();
  private readonly inFlight: InFlight<M>[] = [];
  private readonly minDelay: number;
  private readonly maxDelay: number;
  private readonly dropRate: number;
  private readonly duplicateRate: number;
  private counts = { sent: 0, delivered: 0, dropped: 0, duplicated: 0, blocked: 0 };
  /** Which group each listed node is in. Empty means no partition. */
  private groupOf = new Map<NodeId, number>();

  constructor(
    private readonly random: () => number,
    options: NetworkOptions = {},
  ) {
    this.minDelay = options.minDelay ?? 1;
    this.maxDelay = options.maxDelay ?? this.minDelay;
    if (!Number.isInteger(this.minDelay) || this.minDelay < 1) {
      throw new RangeError(`minDelay must be a whole number of at least 1, got ${this.minDelay}`);
    }
    if (!Number.isInteger(this.maxDelay) || this.maxDelay < this.minDelay) {
      throw new RangeError(`maxDelay must be a whole number >= minDelay, got ${this.maxDelay}`);
    }
    this.dropRate = options.dropRate ?? 0;
    if (!(this.dropRate >= 0 && this.dropRate <= 1)) {
      throw new RangeError(`dropRate must be between 0 and 1, got ${this.dropRate}`);
    }
    this.duplicateRate = options.duplicateRate ?? 0;
    if (!(this.duplicateRate >= 0 && this.duplicateRate <= 1)) {
      throw new RangeError(`duplicateRate must be between 0 and 1, got ${this.duplicateRate}`);
    }
  }

  /** What has happened on the network so far. */
  get stats(): NetworkStats {
    return { ...this.counts };
  }

  /** The current virtual time in milliseconds, starting at 0. */
  get now(): number {
    return this.time;
  }

  /** How many messages have been sent but not delivered yet. */
  get pending(): number {
    return this.inFlight.length;
  }

  /**
   * Split the network. Nodes in different groups cannot reach each other until
   * `heal` is called; nodes not listed in any group stay together with each
   * other. Replaces any earlier partition.
   */
  partition(groups: readonly (readonly NodeId[])[]): void {
    const next = new Map<NodeId, number>();
    groups.forEach((group, index) => {
      for (const id of group) {
        if (!this.handlers.has(id)) throw new Error(`unknown node: ${id}`);
        if (next.has(id)) throw new Error(`node is in two groups: ${id}`);
        next.set(id, index);
      }
    });
    this.groupOf = next;
  }

  /** Remove the partition, so every node can reach every other again. */
  heal(): void {
    this.groupOf = new Map();
  }

  /** Can a message currently get from `a` to `b`? */
  connected(a: NodeId, b: NodeId): boolean {
    return (this.groupOf.get(a) ?? -1) === (this.groupOf.get(b) ?? -1);
  }

  /** Connect a node. Messages sent to `id` go to `handler`. */
  register(id: NodeId, handler: Handler<M>): void {
    if (this.handlers.has(id)) throw new Error(`node already registered: ${id}`);
    this.handlers.set(id, handler);
  }

  /**
   * Send a message. A partition between the two nodes loses it. Otherwise, unless
   * the network drops it, it arrives after a random delay
   * between `minDelay` and `maxDelay`. The network may also deliver it a second
   * time, with its own delay, so the copy can arrive before or after the first.
   */
  send(from: NodeId, to: NodeId, message: M): void {
    if (!this.handlers.has(from)) throw new Error(`unknown node: ${from}`);
    if (!this.handlers.has(to)) throw new Error(`unknown node: ${to}`);
    this.counts.sent++;
    if (!this.connected(from, to)) {
      this.counts.blocked++;
      return;
    }
    if (this.random() < this.dropRate) {
      this.counts.dropped++;
      return;
    }
    this.schedule(from, to, message);
    if (this.random() < this.duplicateRate) {
      this.counts.duplicated++;
      this.schedule(from, to, message);
    }
  }

  /** Queue one copy of a message with a fresh random delay. */
  private schedule(from: NodeId, to: NodeId, message: M): void {
    const delay = this.minDelay + Math.floor(this.random() * (this.maxDelay - this.minDelay + 1));
    this.enqueue({ seq: this.nextSeq++, deliverAt: this.time + delay, from, to, message });
  }

  /** Insert keeping the queue ordered by delivery time, then send order. */
  private enqueue(item: InFlight<M>): void {
    let index = this.inFlight.length;
    for (;;) {
      const previous = this.inFlight[index - 1];
      if (!previous || previous.deliverAt <= item.deliverAt) break;
      index--;
    }
    this.inFlight.splice(index, 0, item);
  }

  /**
   * Move the clock forward by `ms`, delivering every message that falls due, in
   * delivery-time order. The clock steps to each message's time as it is
   * delivered, so a reply sent from a handler is timed from that moment.
   * Returns how many messages were delivered.
   */
  advance(ms: number): number {
    if (!Number.isInteger(ms) || ms < 0) {
      throw new RangeError(`advance needs a whole number of milliseconds, got ${ms}`);
    }
    const target = this.time + ms;
    let delivered = 0;
    for (;;) {
      const next = this.inFlight[0];
      if (!next || next.deliverAt > target) break;
      this.inFlight.shift();
      this.time = next.deliverAt;
      if (!this.connected(next.from, next.to)) {
        // A partition started while this message was on its way.
        this.counts.blocked++;
        continue;
      }
      this.counts.delivered++;
      this.handlers.get(next.to)?.(next.from, next.message);
      delivered++;
    }
    this.time = target;
    return delivered;
  }
}
