import { Agent, get } from "node:http";
import { createConnection } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Relay } from "../src/server/relay";
import { handshake, rawRequest } from "./helpers/raw-http";
import { connect, pause, type TestClient } from "./helpers/ws-client";

let relay: Relay | undefined;
const clients: TestClient[] = [];

async function start(options: ConstructorParameters<typeof Relay>[0] = {}): Promise<number> {
  relay = new Relay({ pingInterval: 0, ...options });
  return relay.listen(0);
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.socket.close();
  await relay?.close();
  relay = undefined;
});

/** Whether a handshake from the given origin is let through (101) or refused, and with what status. */
async function statusFor(port: number, origin: string | undefined): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ port, host: "127.0.0.1" }, () => socket.write(handshake("/room/home", { Origin: origin })));
    socket.once("data", (chunk) => {
      socket.destroy();
      resolve(Number(chunk.toString("utf8").split(" ")[1]));
    });
    socket.on("error", reject);
  });
}

describe("Relay allowing only some origins", () => {
  it("lets in a page from a listed origin and refuses one from another, with 403", async () => {
    const port = await start({ allowedOrigins: ["https://converge.example", "http://localhost:8080"] });
    expect(await statusFor(port, "https://converge.example")).toBe(101);
    expect(await statusFor(port, "http://localhost:8080")).toBe(101);
    expect(await statusFor(port, "https://evil.example")).toBe(403);
    expect(await statusFor(port, "http://localhost:8081")).toBe(403);
    expect(await statusFor(port, "null")).toBe(403);
  });

  it("compares the whole origin: scheme, host and port", async () => {
    const port = await start({ allowedOrigins: ["https://converge.example"] });
    for (const origin of ["http://converge.example", "https://converge.example:8443", "https://converge.example.evil.example", "https://sub.converge.example"]) {
      expect(await statusFor(port, origin), origin).toBe(403);
    }
  });

  it("lets in a client that sends no origin, as a program does", async () => {
    const port = await start({ allowedOrigins: ["https://converge.example"] });
    clients.push(await connect(`ws://127.0.0.1:${port}/room/home`));
    expect(relay!.stats.clients).toBe(1);
  });

  it("lets in every origin when none are listed or one of them is *", async () => {
    for (const allowedOrigins of [undefined, ["*"], ["https://a.example", "*"]]) {
      const port = await start(allowedOrigins === undefined ? {} : { allowedOrigins });
      expect(await statusFor(port, "https://anywhere.example")).toBe(101);
      await relay!.close();
    }
    relay = undefined;
  });

  it("says why it refused, and does not add the client to a room", async () => {
    const port = await start({ allowedOrigins: ["https://converge.example"] });
    const answer = await rawRequest(port, handshake("/room/home", { Origin: "https://evil.example" }));
    expect(answer.status).toBe(403);
    expect(answer.body).toMatch(/origin/);
    expect(relay!.stats.clients).toBe(0);
  });
});

describe("Relay shutting down", () => {
  it("says goodbye to every client with 1001, and they close cleanly", async () => {
    const port = await start();
    const a = await connect(`ws://127.0.0.1:${port}/room/home`);
    const b = await connect(`ws://127.0.0.1:${port}/room/work`);
    await relay!.close();
    relay = undefined;
    for (const client of [a, b]) {
      const closed = await client.closed;
      expect(closed).toEqual({ code: 1001, reason: "the relay is shutting down", wasClean: true });
    }
  });

  it("stops taking new clients at once", async () => {
    const port = await start();
    const closing = relay!.close();
    relay = undefined;
    await expect(connect(`ws://127.0.0.1:${port}/room/home`)).rejects.toThrow();
    await closing;
  });

  it("hangs up on a client that does not answer, after the close timeout", async () => {
    const port = await start({ closeTimeout: 100 });
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ port, host: "127.0.0.1" }, () => socket.write(handshake("/room/home")));
      socket.once("data", () => resolve());
      socket.on("error", reject);
      socket.on("close", () => undefined);
    });
    const started = Date.now();
    await relay!.close();
    relay = undefined;
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
  });

  it("does not wait for a plain HTTP client that is only keeping its connection open", async () => {
    const port = await start({ closeTimeout: 5000 });
    const agent = new Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      get({ port, host: "127.0.0.1", path: "/health", agent }, (response) => {
        response.resume();
        response.on("end", resolve);
      }).on("error", reject);
    });
    const started = Date.now();
    await relay!.close();
    relay = undefined;
    agent.destroy();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("takes its timer for hanging up on stragglers back once everyone has gone", async () => {
    const port = await start({ closeTimeout: 4321 });
    const client = await connect(`ws://127.0.0.1:${port}/room/home`);
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    try {
      await relay!.close();
      relay = undefined;
      await client.closed;
      const made = set.mock.calls.findIndex((call) => call[1] === 4321);
      expect(made).toBeGreaterThanOrEqual(0);
      const timer = set.mock.results[made]!.value;
      expect(clear.mock.calls.some((call) => call[0] === timer)).toBe(true);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });

  it("finishes at once when no one is connected", async () => {
    await start({ closeTimeout: 5000 });
    const started = Date.now();
    await relay!.close();
    relay = undefined;
    expect(Date.now() - started).toBeLessThan(1000);
    await pause(0);
  });
});
