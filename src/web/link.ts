/**
 * One end of a channel that carries text between tabs.
 *
 * It is what a device talks to, so a device does not know whether the other end is
 * another tab (`BroadcastChannel`) or, in a test, another object in the same
 * process (`MemoryHub`). Like `BroadcastChannel`, a link sends to every other link
 * on the channel and never to itself, sends nothing reliably (a text sent while
 * nobody listens is gone), and hands over what arrives later, not during `send`.
 */
export interface Link {
  /** Send text to every other link on the channel. Throws if this link is closed. */
  send(text: string): void;
  /** Call `handler` with every text that arrives. Returns a function that stops it. */
  listen(handler: (text: string) => void): () => void;
  /** Leave the channel. Nothing is sent or received after this. */
  close(): void;
  /**
   * Call `handler` each time the channel begins to reach others it could not reach a moment
   * ago, such as a link over a network each time it connects. A device greets then, because
   * what it sent while the channel was down is gone. Returns a function that stops it.
   * Optional: a channel that is always there, like the tabs of one browser, never calls it.
   */
  listenReady?(handler: () => void): () => void;
}

class HubLink implements Link {
  readonly handlers = new Set<(text: string) => void>();
  closed = false;

  constructor(private readonly hub: MemoryHub) {}

  send(text: string): void {
    if (this.closed) throw new Error("this link is closed");
    this.hub.post(this, text);
  }

  listen(handler: (text: string) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  close(): void {
    this.closed = true;
    this.handlers.clear();
    this.hub.leave(this);
  }
}

/** How unreliable a `MemoryHub` is. By default it is not. */
export interface HubOptions {
  /** Chance, from 0 to 1, that a text is lost on its way to one link. Default 0. */
  readonly loss?: number;
  /** Chance, from 0 to 1, that a text reaches one link twice. Default 0. */
  readonly duplicate?: number;
  /** Hand over the waiting texts in any order, not the order they were sent. Default false. */
  readonly reorder?: boolean;
  /** Where the chances come from. Default `Math.random`; tests pass a seeded one. */
  readonly random?: () => number;
}

/** What a hub has done so far. */
export interface HubStats {
  /** Texts handed to the hub by `send`, including those nobody was there to hear. */
  sent: number;
  /** Times a handler was called with a text. */
  delivered: number;
  /** Handovers that were lost on the way. */
  lost: number;
  /** Handovers that were made twice. */
  duplicated: number;
}

/**
 * A channel inside one process, for tests. Texts sent on its links wait in a queue
 * until `flush` hands them over, so the test decides when "later" is, and what
 * happens in between. It can also lose, repeat and reorder texts, as a tab that is
 * busy, frozen or being closed can.
 */
export class MemoryHub {
  readonly stats: HubStats = { sent: 0, delivered: 0, lost: 0, duplicated: 0 };
  private readonly links = new Set<HubLink>();
  private queue: { readonly to: HubLink[]; readonly text: string }[] = [];
  private readonly loss: number;
  private readonly duplicate: number;
  private readonly reorder: boolean;
  private readonly random: () => number;

  constructor(options: HubOptions = {}) {
    this.loss = options.loss ?? 0;
    this.duplicate = options.duplicate ?? 0;
    this.reorder = options.reorder ?? false;
    this.random = options.random ?? Math.random;
    for (const [name, chance] of [["loss", this.loss], ["duplicate", this.duplicate]] as const) {
      if (!(chance >= 0 && chance <= 1)) throw new Error(`${name} must be between 0 and 1`);
    }
  }

  /** A new link on this channel. */
  link(): Link {
    const link = new HubLink(this);
    this.links.add(link);
    return link;
  }

  /** How many texts have been sent and not yet handed over. */
  get pending(): number {
    return this.queue.length;
  }

  /** @internal Called by a link when it sends. */
  post(from: HubLink, text: string): void {
    this.stats.sent++;
    // Who hears a text is settled when it is sent, as on a real channel: a link that
    // joins later does not get it, and a text sent to nobody is gone.
    const to = [...this.links].filter((link) => link !== from);
    if (to.length > 0) this.queue.push({ to, text });
  }

  /** @internal Called by a link when it closes. */
  leave(link: HubLink): void {
    this.links.delete(link);
  }

  /** Forget the waiting text at `index` (0 is the oldest), as if it were lost on its way to everyone. */
  drop(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.queue.length) {
      throw new Error(`no waiting text at ${index}`);
    }
    const [gone] = this.queue.splice(index, 1);
    this.stats.lost += gone!.to.length;
  }

  /**
   * Hand over one waiting text: the oldest, or any of them if the hub reorders.
   * Returns how many times a handler was called. Does nothing when nothing waits.
   */
  step(): number {
    if (this.queue.length === 0) return 0;
    const at = this.reorder ? Math.floor(this.random() * this.queue.length) : 0;
    const [next] = this.queue.splice(at, 1);
    let calls = 0;
    for (const link of next!.to) {
      if (link.closed) continue;
      if (this.loss > 0 && this.random() < this.loss) {
        this.stats.lost++;
        continue;
      }
      const twice = this.duplicate > 0 && this.random() < this.duplicate;
      if (twice) this.stats.duplicated++;
      for (let copy = 0; copy < (twice ? 2 : 1); copy++) {
        for (const handler of [...link.handlers]) {
          this.stats.delivered++;
          calls++;
          handler(next!.text);
        }
      }
    }
    return calls;
  }

  /**
   * Hand over every text sent so far, and whatever the handlers send in answer,
   * until nothing is waiting. Each text goes to the links that were on the channel
   * when it was sent, if they are still open. Returns how many times a handler was
   * called.
   *
   * It throws if it is still going after `limit` calls, which means the devices on
   * the channel keep answering each other.
   */
  flush(limit = 10_000): number {
    let calls = 0;
    while (this.queue.length > 0) {
      calls += this.step();
      if (calls > limit) throw new Error(`still delivering after ${limit} handovers`);
    }
    return calls;
  }
}

/** The part of a `BroadcastChannel` that `BroadcastLink` uses, so a test can stand in for one. */
export interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  close(): void;
}

/**
 * A link over a `BroadcastChannel`: every tab of the same site that opens a channel
 * with the same name is on it. The browser delivers a text to each of the other
 * tabs, never to the one that sent it, a little later.
 *
 * Only text is handed to a device. Anything else on the channel, from another
 * script on the site or another version of the page, is ignored.
 */
export class BroadcastLink implements Link {
  private closed = false;

  constructor(private readonly channel: ChannelLike) {}

  send(text: string): void {
    if (this.closed) throw new Error("this link is closed");
    this.channel.postMessage(text);
  }

  listen(handler: (text: string) => void): () => void {
    const onMessage = (event: { readonly data: unknown }): void => {
      if (typeof event.data === "string") handler(event.data);
    };
    this.channel.addEventListener("message", onMessage);
    return () => this.channel.removeEventListener("message", onMessage);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.channel.close();
  }
}

/**
 * Several links used as one: a text sent goes out on every link, and a text that arrives on any
 * of them is handed over. A tab uses it to be on the channel of the tabs of its own browser and on
 * a relay at once, so that the tabs of one browser still reach each other when the relay cannot be reached.
 *
 * A text can reach a device twice, by two links, which a device does not mind.
 */
export class CombinedLink implements Link {
  constructor(private readonly links: readonly Link[]) {}

  /** Send on every link. If some fail, the others still get it, and the first failure is thrown after. */
  send(text: string): void {
    let failure: unknown;
    let failed = false;
    for (const link of this.links) {
      try {
        link.send(text);
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
      }
    }
    if (failed) throw failure;
  }

  listen(handler: (text: string) => void): () => void {
    const stops = this.links.map((link) => link.listen(handler));
    return () => {
      for (const stop of stops) stop();
    };
  }

  /** Called when any link that can say so becomes ready. */
  listenReady(handler: () => void): () => void {
    const stops = this.links.flatMap((link) => (link.listenReady ? [link.listenReady(handler)] : []));
    return () => {
      for (const stop of stops) stop();
    };
  }

  close(): void {
    for (const link of this.links) link.close();
  }
}
