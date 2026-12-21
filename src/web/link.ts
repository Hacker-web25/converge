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

/**
 * A channel inside one process, for tests. Texts sent on its links wait in a queue
 * until `flush` hands them over, so the test decides when "later" is, and what
 * happens in between.
 */
export class MemoryHub {
  private readonly links = new Set<HubLink>();
  private queue: { readonly to: HubLink[]; readonly text: string }[] = [];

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
    // Who hears a text is settled when it is sent, as on a real channel: a link that
    // joins later does not get it, and a text sent to nobody is gone.
    const to = [...this.links].filter((link) => link !== from);
    if (to.length > 0) this.queue.push({ to, text });
  }

  /** @internal Called by a link when it closes. */
  leave(link: HubLink): void {
    this.links.delete(link);
  }

  /**
   * Hand over every text sent so far, oldest first, and whatever the handlers send
   * in answer, until nothing is waiting. Each text goes to the links that were on the
   * channel when it was sent, if they are still open. Returns how many handovers were made.
   *
   * It throws if it is still going after `limit` handovers, which means the
   * devices on the channel keep answering each other.
   */
  flush(limit = 10_000): number {
    let delivered = 0;
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      for (const link of next.to) {
        if (link.closed) continue;
        for (const handler of [...link.handlers]) {
          if (++delivered > limit) throw new Error(`still delivering after ${limit} handovers`);
          handler(next.text);
        }
      }
    }
    return delivered;
  }
}
