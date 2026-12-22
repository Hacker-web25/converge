import type { ChannelLike } from "../../src/web/link";

type Listener = (event: { readonly data: unknown }) => void;

/** One end of a channel, like a `BroadcastChannel` object a tab opened. */
class End implements ChannelLike {
  readonly listeners = new Set<Listener>();
  closed = false;

  constructor(
    readonly name: string,
    private readonly world: FakeBroadcast,
  ) {}

  postMessage(message: unknown): void {
    if (this.closed) throw new Error("this channel is closed");
    this.world.post(this, message);
  }

  addEventListener(_type: "message", listener: Listener): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "message", listener: Listener): void {
    this.listeners.delete(listener);
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }
}

/**
 * Every `BroadcastChannel` a test opens, with delivery done by hand: a message goes to every other
 * open channel of the same name, never to the one that sent it, when `flush` is called.
 */
export class FakeBroadcast {
  readonly ends: End[] = [];
  private queue: { from: End; data: unknown }[] = [];

  open = (name: string): ChannelLike => {
    const end = new End(name, this);
    this.ends.push(end);
    return end;
  };

  post(from: End, data: unknown): void {
    this.queue.push({ from, data });
  }

  /** Deliver everything that was posted, and what that makes the tabs post in turn. Returns how many were handed over. */
  flush(limit = 10_000): number {
    let delivered = 0;
    while (this.queue.length > 0) {
      const { from, data } = this.queue.shift()!;
      for (const end of this.ends) {
        if (end === from || end.closed || end.name !== from.name) continue;
        for (const listener of [...end.listeners]) listener({ data });
        delivered++;
      }
      if (delivered > limit) throw new Error(`still delivering after ${limit} handovers`);
    }
    return delivered;
  }

  /** How many channels are open right now. */
  get openCount(): number {
    return this.ends.filter((end) => !end.closed).length;
  }
}
