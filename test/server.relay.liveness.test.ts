import { createConnection, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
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

/** A client that does the handshake and then says nothing and answers nothing, as a client that has hung does. */
function silentClient(port: number, room: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ port, host: "127.0.0.1" }, () => socket.write(handshake(`/room/${room}`)));
    sockets.push(socket);
    socket.once("data", () => resolve(socket));
    socket.on("error", reject);
  });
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

describe("Relay sweeping out clients that went silent", () => {
  it("keeps a client that answers pings, however many sweeps there are", async () => {
    const port = await start();
    clients.push(await connect(`ws://127.0.0.1:${port}/room/home`));
    for (let round = 0; round < 4; round += 1) {
      relay!.sweep();
      await pause(60);
    }
    expect(relay!.stats.clients).toBe(1);
  });

  it("drops a client that did not answer by the second sweep, not the first", async () => {
    const port = await start();
    await silentClient(port, "home");
    expect(relay!.stats.clients).toBe(1);
    relay!.sweep();
    await pause(50);
    expect(relay!.stats.clients).toBe(1);
    relay!.sweep();
    await waitFor(() => relay!.stats.clients === 0);
    expect(relay!.stats).toEqual({ rooms: 0, clients: 0 });
  });

  it("counts any message as being heard from", async () => {
    const port = await start();
    // Neither client answers pings, so the only way to be kept is to have said something.
    // (A client that answers pings is not used here: when its pong is read by the relay, compared
    // with when the test goes on, is not up to the test, and a test must not depend on that.)
    const listener = await silentClient(port, "home");
    const speaker = await silentClient(port, "home");
    relay!.sweep();
    expect(relay!.stats.clients).toBe(2);
    // The listener hears the speaker's text, which the relay forwards only after it has counted it.
    const heard = new Promise<void>((resolve) => {
      listener.on("data", (chunk: Buffer) => {
        if (chunk.includes("still here")) resolve();
      });
    });
    speaker.write(clientFrame(0x1, Buffer.from("still here")));
    await heard;
    relay!.sweep();
    await waitFor(() => listener.destroyed);
    expect(listener.destroyed).toBe(true);
    await pause(50);
    expect(speaker.destroyed).toBe(false);
    expect(relay!.stats).toEqual({ rooms: 1, clients: 1 });
  });

  it("sweeps on its own timer when given a ping interval", async () => {
    const port = await start({ pingInterval: 40 });
    await silentClient(port, "home");
    await waitFor(() => relay!.stats.clients === 0, 120);
    expect(relay!.stats.clients).toBe(0);
  });

  it("does not sweep on its own when the interval is zero", async () => {
    const port = await start({ pingInterval: 0 });
    await silentClient(port, "home");
    await pause(150);
    expect(relay!.stats.clients).toBe(1);
  });

  it("stops its timer when it closes", async () => {
    await start({ pingInterval: 20 });
    const sweeps = vi.spyOn(relay!, "sweep");
    await waitFor(() => sweeps.mock.calls.length >= 2);
    expect(sweeps.mock.calls.length).toBeGreaterThanOrEqual(2);
    await relay!.close();
    relay = undefined;
    const after = sweeps.mock.calls.length;
    await pause(120);
    expect(sweeps.mock.calls.length).toBe(after);
  });

  it("forgets a client when it leaves, so what it keeps does not grow with every client that came", async () => {
    const port = await start();
    const heard = (): number => (relay as unknown as { heard: Map<unknown, boolean> }).heard.size;
    const group = await Promise.all([1, 2, 3].map(() => connect(`ws://127.0.0.1:${port}/room/home`)));
    clients.push(...group);
    expect(heard()).toBe(3);
    for (const client of group) client.socket.close();
    await Promise.all(group.map((client) => client.closed));
    await waitFor(() => heard() === 0);
    expect(heard()).toBe(0);
    expect(relay!.stats).toEqual({ rooms: 0, clients: 0 });
  });
});

describe("Relay dropping a client that is too slow", () => {
  it("drops one that stops reading, so its backlog does not grow without end", async () => {
    const port = await start({ maxBuffered: 1_000_000, maxMessage: 600_000 });
    const sender = await connect(`ws://127.0.0.1:${port}/room/home`);
    clients.push(sender);
    const stalled = await silentClient(port, "home");
    stalled.pause();
    const chunk = "x".repeat(500_000);
    let sent = 0;
    while (relay!.stats.clients === 2 && sent < 200) {
      sender.socket.send(chunk);
      sent += 1;
      if (sent % 4 === 0) await pause(10);
    }
    await waitFor(() => relay!.stats.clients === 1);
    expect(relay!.stats.clients).toBe(1);
    // the client that keeps up is still served: someone who joins now hears what it says
    const watcher = await connect(`ws://127.0.0.1:${port}/room/home`);
    clients.push(watcher);
    sender.socket.send("still working");
    expect(await watcher.until(1)).toEqual(["still working"]);
  }, 30_000);

  it("keeps a client whose backlog is under the limit", async () => {
    const port = await start({ maxBuffered: 1_000_000 });
    const sender = await connect(`ws://127.0.0.1:${port}/room/home`);
    const reader = await connect(`ws://127.0.0.1:${port}/room/home`);
    clients.push(sender, reader);
    for (let count = 0; count < 20; count += 1) sender.socket.send("x".repeat(10_000));
    expect((await reader.until(20)).length).toBe(20);
    expect(relay!.stats.clients).toBe(2);
  });
});
