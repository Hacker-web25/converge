import { createConnection, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Opcode } from "../src/server/frames";
import { Relay } from "../src/server/relay";
import { handshake } from "./helpers/raw-http";
import { connect, pause, type TestClient } from "./helpers/ws-client";
import { clientFrame } from "./helpers/ws-frames";

let relay: Relay | undefined;
const clients: TestClient[] = [];
const sockets: Socket[] = [];

async function start(options: ConstructorParameters<typeof Relay>[0] = {}): Promise<number> {
  relay = new Relay({ pingInterval: 0, ...options });
  return relay.listen(0);
}

async function waitFor(check: () => boolean, tries = 80): Promise<void> {
  for (let attempt = 0; attempt < tries && !check(); attempt += 1) await pause(25);
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.socket.close();
  for (const socket of sockets.splice(0)) socket.destroy();
  await relay?.close();
  relay = undefined;
});

describe("Relay and the sockets of its clients", () => {
  it("counts out a client whose connection is reset, and goes on serving", async () => {
    const port = await start();
    const socket = createConnection({ port, host: "127.0.0.1" }, () => socket.write(handshake("/room/home")));
    sockets.push(socket);
    await new Promise<void>((resolve) => socket.once("data", () => resolve()));
    expect(relay!.stats.clients).toBe(1);
    socket.resetAndDestroy();
    await waitFor(() => relay!.stats.clients === 0);
    expect(relay!.stats).toEqual({ rooms: 0, clients: 0 });
    const next = await connect(`ws://127.0.0.1:${port}/room/home`);
    clients.push(next);
    expect(relay!.stats.clients).toBe(1);
  });

  it("reads a message that arrives in the same bytes as the handshake", async () => {
    const port = await start();
    const listener = await connect(`ws://127.0.0.1:${port}/room/home`);
    clients.push(listener);
    const socket = createConnection({ port, host: "127.0.0.1" });
    sockets.push(socket);
    socket.write(Buffer.concat([Buffer.from(handshake("/room/home")), clientFrame(Opcode.text, Buffer.from("early"))]));
    await listener.until(1);
    expect(listener.heard).toEqual(["early"]);
  });

  it("closes a client that sends a message over its limit with 1009, and passes on one at the limit", async () => {
    const port = await start({ maxMessage: 1000 });
    const url = `ws://127.0.0.1:${port}/room/home`;
    const listener = await connect(url);
    const sender = await connect(url);
    clients.push(listener, sender);
    sender.socket.send("a".repeat(1000));
    await listener.until(1);
    sender.socket.send("b".repeat(1001));
    const closed = await sender.closed;
    expect(closed.code).toBe(1009);
    await pause(60);
    expect(listener.heard).toEqual(["a".repeat(1000)]);
  });
});
