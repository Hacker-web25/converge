// Node only: uses node:http. Nothing in the browser bundles imports this directory.
import { STATUS_CODES, createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { Connection, type Transport } from "./connection";
import { checkUpgrade, upgradeResponse } from "./handshake";
import { Rooms, roomFromUrl, type RoomLimits } from "./rooms";

/** What a relay can be told. */
export interface RelayOptions {
  /** How many rooms and how many members each. */
  readonly rooms?: RoomLimits;
  /** The most one message may carry, in bytes. Default one mebibyte. */
  readonly maxMessage?: number;
}

/** Write an HTTP answer to a connection that asked to become a WebSocket, and hang up. */
function refuse(socket: Duplex, status: number, reason: string, headers: Readonly<Record<string, string>> = {}): void {
  const body = `${reason}\n`;
  const lines = [
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}`,
    "Connection: close",
    "Content-Type: text/plain; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body)}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "",
    body,
  ];
  socket.end(lines.join("\r\n"));
}

/** The part of a socket a `Connection` writes to. */
function transportOf(socket: Duplex): Transport {
  return {
    write: (bytes) => {
      socket.write(bytes);
    },
    end: () => {
      socket.end();
    },
    destroy: () => {
      socket.destroy();
    },
  };
}

/**
 * A relay: a small server that devices on different machines connect to over WebSocket, so
 * that what one of them says reaches the others.
 *
 * It knows nothing about checklists. A client connects to `/room/<name>`, and every text it
 * sends goes, unchanged, to every other client in the same room. What the texts mean, and
 * whether they are well formed, is for the devices to judge: they already check every message
 * they read, because the tabs of one browser are no more trustworthy than strangers.
 *
 * Nothing is kept. A message sent while nobody else is in the room is gone, and the room
 * itself goes when its last client leaves; devices make up for that by greeting each other
 * again when they connect.
 */
export class Relay {
  private readonly server: Server;
  private readonly rooms: Rooms<Connection>;
  private readonly maxMessage: number | undefined;

  constructor(options: RelayOptions = {}) {
    this.rooms = new Rooms(options.rooms);
    this.maxMessage = options.maxMessage;
    this.server = createServer((request, response) => this.answer(request.url, request, response));
    this.server.on("upgrade", (request, socket, head) => this.upgrade(request, socket, head));
  }

  /** How many rooms have someone in them, and how many clients there are in all. */
  get stats(): { readonly rooms: number; readonly clients: number } {
    return { rooms: this.rooms.roomCount, clients: this.rooms.memberCount };
  }

  /** Answer a plain HTTP request: `/health` says the relay is up, anything else says how to connect. */
  private answer(url: string | undefined, request: IncomingMessage, response: ServerResponse): void {
    request.resume();
    if ((url ?? "").split("?", 1)[0] === "/health") {
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ ok: true, ...this.stats }));
      return;
    }
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("This is a converge relay. Connect to /room/<name> with a WebSocket.\n");
  }

  /** Start listening. Resolves with the port, which is chosen if 0 is given. */
  listen(port = 0, host = "127.0.0.1"): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, host, () => {
        this.server.off("error", reject);
        resolve((this.server.address() as AddressInfo).port);
      });
    });
  }

  /** Stop listening and hang up on everyone. */
  close(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => socket.destroy());
    const room = roomFromUrl(request.url);
    if (room === undefined) return refuse(socket, 404, "Connect to /room/<name>.");
    const check = checkUpgrade(request);
    if (!check.ok) {
      return refuse(socket, check.status, check.reason, check.status === 426 ? { "Sec-WebSocket-Version": "13" } : {});
    }
    const connection: Connection = new Connection(
      transportOf(socket),
      {
        message: (text) => {
          for (const other of this.rooms.others(room, connection)) other.sendText(text);
        },
        closed: () => this.rooms.leave(room, connection),
      },
      this.maxMessage === undefined ? {} : { maxMessage: this.maxMessage },
    );
    const joined = this.rooms.join(room, connection);
    if (joined === "room-full") return refuse(socket, 503, "That room is full.", { "Retry-After": "10" });
    if (joined === "too-many-rooms") return refuse(socket, 503, "This relay has no room for another room.", { "Retry-After": "10" });
    socket.write(upgradeResponse(check.key));
    socket.on("data", (chunk: Buffer) => connection.receive(chunk));
    // An HTTP server keeps its side of a socket open after the client finishes writing, so
    // a client that just drops the connection would stay in its room for good unless this end
    // hangs up too.
    socket.on("end", () => {
      connection.transportEnded();
      socket.end();
    });
    socket.on("close", () => connection.transportEnded());
    if (head.length > 0) connection.receive(head);
  }
}
