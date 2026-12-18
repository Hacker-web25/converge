/** The name of one device on the simulated network. */
export type NodeId = string;

export interface NetworkOptions {
  /** Shortest delivery delay in ms (at least 1). Default 1. */
  readonly minDelay?: number;
  /** Longest delivery delay in ms. Default: the same as `minDelay`. */
  readonly maxDelay?: number;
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
  }

  /** The current virtual time in milliseconds, starting at 0. */
  get now(): number {
    return this.time;
  }

  /** How many messages have been sent but not delivered yet. */
  get pending(): number {
    return this.inFlight.length;
  }

  /** Connect a node. Messages sent to `id` go to `handler`. */
  register(id: NodeId, handler: Handler<M>): void {
    if (this.handlers.has(id)) throw new Error(`node already registered: ${id}`);
    this.handlers.set(id, handler);
  }

  /** Send a message. It arrives after a random delay between `minDelay` and `maxDelay`. */
  send(from: NodeId, to: NodeId, message: M): void {
    if (!this.handlers.has(from)) throw new Error(`unknown node: ${from}`);
    if (!this.handlers.has(to)) throw new Error(`unknown node: ${to}`);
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
      this.handlers.get(next.to)?.(next.from, next.message);
      delivered++;
    }
    this.time = target;
    return delivered;
  }
}
