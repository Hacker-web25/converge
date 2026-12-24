import { afterEach, describe, expect, it } from "vitest";
import { createConnection } from "node:net";
import { Relay } from "../src/server/relay";
import { connect, pause, type TestClient } from "./helpers/ws-client";
import { handshake, rawRequest } from "./helpers/raw-http";

let relay: Relay | undefined;
const clients: TestClient[] = [];

async function start(options: ConstructorParameters<typeof Relay>[0] = {}): Promise<number> {
  relay = new Relay(options);
  return relay.listen(0);
}

/** Open a connection, do the handshake, and hang up as soon as the answer comes. Resolves with the answer. */
function handshakeThenDrop(port: number, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ port, host: "127.0.0.1" }, () => socket.write(handshake(path)));
    socket.once("data", (chunk) => {
      socket.destroy();
      resolve(chunk.toString("utf8"));
    });
    socket.on("error", reject);
  });
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.socket.close();
  await relay?.close();
  relay = undefined;
});

describe("Relay refusing a handshake", () => {
  it("answers 404 to a path that is not /room/<name>", async () => {
    const port = await start();
    for (const path of ["/", "/room", "/room/", "/other/home", "/room/a/b", "/room/a b".replace(" ", "%20"), "/room/.."]) {
      const answer = await rawRequest(port, handshake(path));
      expect(answer.status, path).toBe(404);
    }
  });

  it("answers 426 with the version it speaks to another version", async () => {
    const port = await start();
    const answer = await rawRequest(port, handshake("/room/home", { "Sec-WebSocket-Version": "8" }));
    expect(answer.status).toBe(426);
    expect(answer.headers["sec-websocket-version"]).toBe("13");
  });

  it("answers 400 to a key that is not 16 bytes of base64, and to a missing one", async () => {
    const port = await start();
    expect((await rawRequest(port, handshake("/room/home", { "Sec-WebSocket-Key": "nope" }))).status).toBe(400);
    expect((await rawRequest(port, handshake("/room/home", { "Sec-WebSocket-Key": undefined }))).status).toBe(400);
  });

  it("answers 400 when Connection does not name Upgrade", async () => {
    const port = await start();
    const answer = await rawRequest(port, handshake("/room/home", { Connection: "keep-alive, close" }));
    // Node does not offer such a request as an upgrade at all, so it is answered as plain HTTP
    expect([400, 404]).toContain(answer.status);
  });

  it("says why in the body, and hangs up", async () => {
    const port = await start();
    const answer = await rawRequest(port, handshake("/room/home", { "Sec-WebSocket-Version": "8" }));
    expect(answer.body).toMatch(/version 13/);
    expect(answer.headers["connection"]).toBe("close");
  });

  it("completes a handshake that is right, with the accept key of the RFC", async () => {
    const port = await start();
    const answer = await handshakeThenDrop(port, "/room/home");
    expect(answer.startsWith("HTTP/1.1 101 Switching Protocols\r\n")).toBe(true);
    expect(answer).toContain("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n");
  });

  it("counts out a client that drops the connection without saying goodbye", async () => {
    const port = await start();
    await handshakeThenDrop(port, "/room/home");
    for (let tries = 0; tries < 40 && relay!.stats.clients > 0; tries += 1) await pause(25);
    expect(relay!.stats).toEqual({ rooms: 0, clients: 0 });
  });
});

describe("Relay limits", () => {
  it("refuses a client over the limit of a room with 503, and takes one when a place is free", async () => {
    const port = await start({ rooms: { maxPerRoom: 2 } });
    const url = `ws://127.0.0.1:${port}/room/home`;
    const a = await connect(url);
    const b = await connect(url);
    clients.push(a, b);
    const answer = await rawRequest(port, handshake("/room/home"));
    expect(answer.status).toBe(503);
    expect(answer.headers["retry-after"]).toBe("10");
    await expect(connect(url)).rejects.toThrow();
    // another room is not affected
    clients.push(await connect(`ws://127.0.0.1:${port}/room/work`));
    a.socket.close();
    await a.closed;
    await pause(50);
    clients.push(await connect(url));
  });

  it("refuses a new room over the limit of rooms, but not a client for a room that is there", async () => {
    const port = await start({ rooms: { maxRooms: 1 } });
    clients.push(await connect(`ws://127.0.0.1:${port}/room/one`));
    const answer = await rawRequest(port, handshake("/room/two"));
    expect(answer.status).toBe(503);
    expect(answer.headers["retry-after"]).toBe("10");
    clients.push(await connect(`ws://127.0.0.1:${port}/room/one`));
  });
});

describe("Relay over plain HTTP", () => {
  it("answers /health with how many rooms and clients there are", async () => {
    const port = await start();
    const url = `http://127.0.0.1:${port}/health`;
    expect(await (await fetch(url)).json()).toEqual({ ok: true, rooms: 0, clients: 0 });
    clients.push(await connect(`ws://127.0.0.1:${port}/room/a`), await connect(`ws://127.0.0.1:${port}/room/a`));
    clients.push(await connect(`ws://127.0.0.1:${port}/room/b`));
    const answer = await fetch(url);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/json");
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(await answer.json()).toEqual({ ok: true, rooms: 2, clients: 3 });
  });

  it("answers /health when the address has a query", async () => {
    const port = await start();
    const answer = await fetch(`http://127.0.0.1:${port}/health?from=monitor`);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true, rooms: 0, clients: 0 });
  });

  it("counts a client out when it leaves", async () => {
    const port = await start();
    const client = await connect(`ws://127.0.0.1:${port}/room/a`);
    expect(relay!.stats).toEqual({ rooms: 1, clients: 1 });
    client.socket.close();
    await client.closed;
    await pause(50);
    expect(relay!.stats).toEqual({ rooms: 0, clients: 0 });
  });

  it("answers anything else with 404 and a note", async () => {
    const port = await start();
    for (const path of ["/", "/healthz", "/room/home"]) {
      const answer = await fetch(`http://127.0.0.1:${port}${path}`);
      expect(answer.status, path).toBe(404);
    }
  });
});
