import type { SocketLike } from "../../src/web/relay-link";

/** One socket of a fake relay: what it sends goes to the other sockets in its room when the test pumps the network. */
export class NetSocket implements SocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: string[] = [];

  constructor(
    readonly url: string,
    private readonly network: FakeRelayNetwork,
  ) {}

  get room(): string {
    return new URL(this.url).pathname;
  }

  send(text: string): void {
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(text);
    this.network.queue.push({ from: this, text });
  }

  close(): void {
    this.readyState = 3;
  }
}

/**
 * Stands in for a relay and the network to it: sockets are made by `open`, come up when the test
 * says so, and pass each text to every other open socket in the same room, as a relay does.
 */
export class FakeRelayNetwork {
  readonly sockets: NetSocket[] = [];
  readonly queue: { from: NetSocket; text: string }[] = [];

  /** Has the shape of `BrowserParts.socket`. */
  readonly open = (url: string): SocketLike => {
    const socket = new NetSocket(url, this);
    this.sockets.push(socket);
    return socket;
  };

  /** The sockets that are still waiting to connect come up. */
  connectAll(): void {
    for (const socket of this.sockets) {
      if (socket.readyState === 0) {
        socket.readyState = 1;
        socket.onopen?.();
      }
    }
  }

  /** The sockets that were still trying to connect fail, as when the relay cannot be reached. */
  failAll(): void {
    for (const socket of this.sockets) {
      if (socket.readyState === 0) {
        socket.readyState = 3;
        socket.onerror?.();
        socket.onclose?.();
      }
    }
  }

  /** The relay goes away: every open socket is lost. */
  dropAll(): void {
    for (const socket of this.sockets) {
      if (socket.readyState === 1) {
        socket.readyState = 3;
        socket.onerror?.();
        socket.onclose?.();
      }
    }
  }

  /** Hand over everything that was sent, and what that makes the devices send, until nothing is waiting. */
  pump(limit = 10_000): number {
    let handed = 0;
    while (this.queue.length > 0) {
      const { from, text } = this.queue.shift()!;
      for (const socket of [...this.sockets]) {
        if (socket === from || socket.readyState !== 1 || socket.room !== from.room) continue;
        handed += 1;
        socket.onmessage?.({ data: text });
      }
      if (handed > limit) throw new Error(`still handing over after ${limit} texts`);
    }
    return handed;
  }
}
