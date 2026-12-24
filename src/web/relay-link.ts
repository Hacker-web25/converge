import { retryDelay, type BackoffOptions } from "./backoff";
import type { Link } from "./link";

/** The part of a `WebSocket` that `RelayLink` uses, so a test can stand in for one. */
export interface SocketLike {
  /** 0 connecting, 1 open, 2 closing, 3 closed, as for a `WebSocket`. */
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

/** Where a link stands with its relay. */
export type RelayStatus = "connecting" | "open" | "waiting" | "closed";

/** What a `RelayLink` needs from its surroundings. */
export interface RelayLinkOptions {
  /** The address to connect to, such as `wss://relay.example/room/home`. */
  readonly url: string;
  /** Open a socket to it. In a page this is `(url) => new WebSocket(url)`. */
  readonly open: (url: string) => SocketLike;
  /** Run `run` once after `ms` milliseconds. Returns a function that cancels it. */
  readonly after: (run: () => void, ms: number) => () => void;
  /** How the waits between attempts grow. */
  readonly backoff?: BackoffOptions;
  /** How long a connection has to stay open before the next failure counts as a first failure again. Default 5000. */
  readonly stableAfter?: number;
}

const OPEN = 1;

/**
 * A link over a relay: every device on the same room of the same relay is on it. It does what
 * `BroadcastLink` does between tabs, between machines.
 *
 * It keeps itself connected. When the connection fails or is lost it waits, then tries
 * again, with longer waits after each failure, until `close` is called. Something sent while
 * it is not connected is gone, as the `Link` contract says of any send, and that is enough
 * because every time it connects it says so (`listenReady`) and the device greets, which makes
 * the others send whatever was missed.
 */
export class RelayLink implements Link {
  private socket: SocketLike | undefined;
  private current: RelayStatus = "connecting";
  private attempt = 0;
  private cancelWait: (() => void) | undefined;
  private cancelStable: (() => void) | undefined;
  private readonly messageHandlers = new Set<(text: string) => void>();
  private readonly readyHandlers = new Set<() => void>();
  private readonly statusHandlers = new Set<(status: RelayStatus) => void>();

  constructor(private readonly options: RelayLinkOptions) {
    this.connect();
  }

  get status(): RelayStatus {
    return this.current;
  }

  /** Send text to the others in the room, if connected. Throws if the link was closed; otherwise a send while not connected is lost. */
  send(text: string): void {
    if (this.current === "closed") throw new Error("this link is closed");
    const socket = this.socket;
    if (this.current !== "open" || socket === undefined || socket.readyState !== OPEN) return;
    try {
      socket.send(text);
    } catch {
      // The socket broke between the check and the send; its close event follows and starts the retry.
    }
  }

  listen(handler: (text: string) => void): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  /** Call `handler` each time the connection opens, including each time it opens again after a loss. */
  listenReady(handler: () => void): () => void {
    this.readyHandlers.add(handler);
    return () => {
      this.readyHandlers.delete(handler);
    };
  }

  /** Call `handler` each time the status changes. */
  listenStatus(handler: (status: RelayStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  /** Leave for good: hang up, stop trying to reconnect, and send and hear nothing more. */
  close(): void {
    if (this.current === "closed") return;
    this.cancelWait?.();
    this.cancelStable?.();
    this.cancelWait = this.cancelStable = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.setStatus("closed");
    this.messageHandlers.clear();
    this.readyHandlers.clear();
    if (socket) {
      this.detach(socket);
      try {
        socket.close(1000);
      } catch {
        // already gone
      }
    }
    this.statusHandlers.clear();
  }

  private connect(): void {
    this.setStatus("connecting");
    let socket: SocketLike;
    try {
      socket = this.options.open(this.options.url);
    } catch {
      this.lost(undefined);
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.setStatus("open");
      this.cancelStable = this.options.after(() => {
        this.attempt = 0;
      }, this.options.stableAfter ?? 5000);
      for (const handler of [...this.readyHandlers]) handler();
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== "string") return;
      for (const handler of [...this.messageHandlers]) handler(event.data);
    };
    const gone = (): void => this.lost(socket);
    socket.onclose = gone;
    socket.onerror = gone;
  }

  /** The connection failed or ended. Wait, then try again. */
  private lost(socket: SocketLike | undefined): void {
    if (this.current === "closed") return;
    if (socket !== undefined && this.socket !== socket) return;
    if (socket !== undefined) {
      this.detach(socket);
      try {
        socket.close();
      } catch {
        // already gone
      }
    }
    this.socket = undefined;
    this.cancelStable?.();
    this.cancelStable = undefined;
    this.setStatus("waiting");
    const wait = retryDelay(this.attempt, this.options.backoff);
    this.attempt += 1;
    this.cancelWait = this.options.after(() => {
      this.cancelWait = undefined;
      if (this.current === "waiting") this.connect();
    }, wait);
  }

  private detach(socket: SocketLike): void {
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
  }

  private setStatus(status: RelayStatus): void {
    if (this.current === status) return;
    this.current = status;
    for (const handler of [...this.statusHandlers]) handler(status);
  }
}
