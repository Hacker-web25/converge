import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Relay } from "../src/server/relay";
import { handshake, rawRequest } from "./helpers/raw-http";
import { connect } from "./helpers/ws-client";

let folder: string;
let bundle: string;
const running: ChildProcess[] = [];

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "converge-relay-"));
  bundle = join(folder, "relay.mjs");
  await build({
    entryPoints: ["src/server/main.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: bundle,
    logLevel: "silent",
  });
}, 30_000);

afterEach(() => {
  for (const child of running.splice(0)) child.kill("SIGKILL");
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

interface Run {
  readonly child: ChildProcess;
  readonly out: () => string;
  readonly err: () => string;
  readonly exited: Promise<number | null>;
}

function run(args: string[]): Run {
  const child = spawn(process.execPath, [bundle, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  running.push(child);
  let out = "";
  let err = "";
  child.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
  child.stderr!.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, out: () => out, err: () => err, exited };
}

async function listening(started: Run): Promise<number> {
  for (let tries = 0; tries < 200; tries += 1) {
    const found = /listening on ws:\/\/[^:]+:(\d+)\/room/.exec(started.out());
    if (found) return Number(found[1]);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`the relay never said it was listening: ${started.out()} ${started.err()}`);
}

describe("the relay command", () => {
  it("starts on the port it is given, serves clients, and says goodbye when stopped", async () => {
    const started = run(["--port", "0"]);
    const port = await listening(started);
    const a = await connect(`ws://127.0.0.1:${port}/room/home`);
    const b = await connect(`ws://127.0.0.1:${port}/room/home`);
    a.socket.send("through the real process");
    expect(await b.until(1)).toEqual(["through the real process"]);
    started.child.kill("SIGTERM");
    expect((await a.closed).code).toBe(1001);
    expect((await b.closed).wasClean).toBe(true);
    expect(await started.exited).toBe(0);
    expect(started.out()).toContain("SIGTERM");
  }, 20_000);

  it("stops on an interrupt too", async () => {
    const started = run(["--port", "0"]);
    await listening(started);
    started.child.kill("SIGINT");
    expect(await started.exited).toBe(0);
  }, 20_000);

  it("says goodbye and exits 0 when it is signalled the moment it says it is listening, in every one of many started together", async () => {
    // The line that says it is listening is the cue for whoever reads it, so the signal can arrive before anything else the
    // process does. With many starting at once the child is often not running between two statements.
    const signals = ["SIGINT", "SIGTERM"] as const;
    const codes = await Promise.all(
      Array.from({ length: 24 }, async (_, n) => {
        const started = run(["--port", "0"]);
        await listening(started);
        started.child.kill(signals[n % 2]);
        return { code: await started.exited, out: started.out() };
      }),
    );
    for (const [n, result] of codes.entries()) {
      expect(result.code, `process ${n}`).toBe(0);
      expect(result.out, `process ${n}`).toContain(signals[n % 2]);
    }
  }, 60_000);

  it("prints the usage and exits 0 for --help", async () => {
    const started = run(["--help"]);
    expect(await started.exited).toBe(0);
    expect(started.out()).toContain("Usage: relay");
  });

  it("exits 2 and says what is wrong for an option it does not know", async () => {
    const started = run(["--prot", "9"]);
    expect(await started.exited).toBe(2);
    expect(started.err()).toContain("unknown option --prot");
    expect(started.err()).toContain("Usage: relay");
  });

  it("exits 1 and says why when the port is taken", async () => {
    const taken = new Relay({ pingInterval: 0 });
    const port = await taken.listen(0);
    try {
      const started = run(["--port", String(port)]);
      expect(await started.exited).toBe(1);
      expect(started.err()).toMatch(/cannot listen on 127\.0\.0\.1:\d+/);
    } finally {
      await taken.close();
    }
  });

  it("applies the origins it is given", async () => {
    const started = run(["--port", "0", "--origin", "https://converge.example"]);
    const port = await listening(started);
    expect((await rawRequest(port, handshake("/room/home", { Origin: "https://evil.example" }))).status).toBe(403);
    expect(await (await fetch(`http://127.0.0.1:${port}/health`)).json()).toEqual({ ok: true, rooms: 0, clients: 0 });
    // a program that sends no origin gets in
    const client = await connect(`ws://127.0.0.1:${port}/room/home`);
    client.socket.close();
  }, 20_000);
});
