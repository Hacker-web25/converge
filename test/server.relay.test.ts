import { afterEach, describe, expect, it } from "vitest";
import { Relay } from "../src/server/relay";
import { connect, pause, type TestClient } from "./helpers/ws-client";

let relay: Relay | undefined;
const clients: TestClient[] = [];

async function start(options: ConstructorParameters<typeof Relay>[0] = {}): Promise<string> {
  relay = new Relay(options);
  const port = await relay.listen(0);
  return `ws://127.0.0.1:${port}`;
}

async function join(base: string, room: string): Promise<TestClient> {
  const client = await connect(`${base}/room/${room}`);
  clients.push(client);
  return client;
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.socket.close();
  await relay?.close();
  relay = undefined;
});

describe("Relay", () => {
  it("passes what one client says to the other client in the room", async () => {
    const base = await start();
    const a = await join(base, "home");
    const b = await join(base, "home");
    a.socket.send("hello from a");
    expect(await b.until(1)).toEqual(["hello from a"]);
    b.socket.send("hello from b");
    expect(await a.until(1)).toEqual(["hello from b"]);
  });

  it("does not send a client its own message", async () => {
    const base = await start();
    const a = await join(base, "home");
    const b = await join(base, "home");
    a.socket.send("one");
    await b.until(1);
    await pause(50);
    expect(a.heard).toEqual([]);
  });

  it("sends to everyone else in the room, and to no one in another room", async () => {
    const base = await start();
    const a = await join(base, "home");
    const b = await join(base, "home");
    const c = await join(base, "home");
    const other = await join(base, "work");
    a.socket.send("to the room");
    await Promise.all([b.until(1), c.until(1)]);
    await pause(50);
    expect([b.heard, c.heard]).toEqual([["to the room"], ["to the room"]]);
    expect(other.heard).toEqual([]);
  });

  it("keeps the order of what one client sent, and passes the text on unchanged", async () => {
    const base = await start();
    const a = await join(base, "home");
    const b = await join(base, "home");
    const texts = ["", " ", "é€😀", '{"a":1}', "line\nbreak", "x".repeat(200_000)];
    for (const text of texts) a.socket.send(text);
    expect(await b.until(texts.length)).toEqual(texts);
  });

  it("stops sending to a client that left", async () => {
    const base = await start();
    const a = await join(base, "home");
    const b = await join(base, "home");
    const c = await join(base, "home");
    b.socket.close();
    await b.closed;
    a.socket.send("after b left");
    expect(await c.until(1)).toEqual(["after b left"]);
    expect(b.heard).toEqual([]);
  });

  it("answers a plain HTTP request with a note on how to connect", async () => {
    const base = await start();
    const answer = await fetch(base.replace("ws:", "http:") + "/");
    expect(answer.status).toBe(404);
    expect(await answer.text()).toMatch(/\/room\/<name>/);
  });
});
