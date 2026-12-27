import { afterEach, describe, expect, it } from "vitest";
import { Relay } from "../src/server/relay";
import { Device } from "../src/web/device";
import { RelayLink, type SocketLike } from "../src/web/relay-link";
import { FakeStorage } from "./helpers/fake-storage";
import { pause } from "./helpers/ws-client";

const HOUR = 3_600_000;
const FAST = { base: 20, max: 80 };
const cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function startRelay(): Promise<number> {
  const relay = new Relay({ pingInterval: 0, closeTimeout: 500 });
  const port = await relay.listen(0);
  cleanup.push(() => relay.close());
  return port;
}

/** A device on a real socket to the relay whose clock is `offset` ms from the real time. */
function onRelay(port: number, id: string, offset: number) {
  const link = new RelayLink({
    url: `ws://127.0.0.1:${port}/room/home`,
    open: (url) => new WebSocket(url) as unknown as SocketLike,
    after: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    backoff: FAST,
    stableAfter: 100,
  });
  const device = new Device({ id, storage: new FakeStorage(), link, now: () => Date.now() + offset });
  cleanup.push(() => device.close());
  return { device, link };
}

async function until(check: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting until ${what}`);
    await pause(15);
  }
}

const texts = (device: Device): string[] => device.items().map((item) => item.text).sort();

describe("a device whose clock is an hour ahead, through a real relay", () => {
  it("is refused by the other device, which says so, and the device that is ahead is told", async () => {
    const port = await startRelay();
    const phone = onRelay(port, "phone", 0);
    const laptop = onRelay(port, "laptop", HOUR);
    await until(() => phone.link.status === "open" && laptop.link.status === "open", "both are connected");
    laptop.device.add("milk");
    await until(() => phone.device.clockTrouble.refused.length === 1, "the phone has refused the laptop");
    await until(() => laptop.device.clockTrouble.refusedBy.length === 1, "the laptop has been told");

    const refused = phone.device.clockTrouble.refused[0]!;
    expect(refused.device).toBe("laptop");
    expect(refused.limit).toBe(5 * 60_000);
    expect(refused.aheadBy).toBeGreaterThan(HOUR - 5_000);
    expect(refused.aheadBy).toBeLessThanOrEqual(HOUR);
    expect(laptop.device.clockTrouble.refusedBy[0]!.device).toBe("phone");
    expect(texts(phone.device)).toEqual([]);
  });

  it("gets the other device's list, and keeps its own", async () => {
    const port = await startRelay();
    const phone = onRelay(port, "phone", 0);
    phone.device.add("eggs");
    const laptop = onRelay(port, "laptop", HOUR);
    laptop.device.add("milk");
    await until(() => texts(laptop.device).length === 2, "the laptop has both");
    expect(texts(laptop.device)).toEqual(["eggs", "milk"]);
    await pause(200);
    expect(texts(phone.device)).toEqual(["eggs"]);
  });

  it("does not hold up two devices that have the right time", async () => {
    const port = await startRelay();
    const phone = onRelay(port, "phone", 0);
    const tablet = onRelay(port, "tablet", 2_000);
    const laptop = onRelay(port, "laptop", HOUR);
    await until(() => [phone, tablet, laptop].every((one) => one.link.status === "open"), "all connected");
    laptop.device.add("from the laptop");
    phone.device.add("milk");
    await until(() => texts(tablet.device).includes("milk"), "the tablet has milk");
    await until(() => texts(laptop.device).includes("milk"), "the laptop has milk");
    await pause(200);
    expect(texts(tablet.device)).toEqual(["milk"]);
    expect(texts(phone.device)).toEqual(["milk"]);
    expect(phone.device.clockTrouble.refused.map((gap) => gap.device)).toEqual(["laptop"]);
    expect(tablet.device.clockTrouble.refused.map((gap) => gap.device)).toEqual(["laptop"]);
    expect(laptop.device.clockTrouble.refusedBy.map((gap) => gap.device).sort()).toEqual(["phone", "tablet"]);
  });

  it("is not refused by a device that was started with a limit big enough", async () => {
    const port = await startRelay();
    const phone = onRelay(port, "phone", 0);
    const link = new RelayLink({
      url: `ws://127.0.0.1:${port}/room/home`,
      open: (url) => new WebSocket(url) as unknown as SocketLike,
      after: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      backoff: FAST,
      stableAfter: 100,
    });
    const roomy = new Device({ id: "roomy", storage: new FakeStorage(), link, now: () => Date.now() - HOUR, maxDrift: 2 * HOUR });
    cleanup.push(() => roomy.close());
    phone.device.add("milk");
    await until(() => texts(roomy).length === 1, "the device with the big limit has milk");
    expect(roomy.clockTrouble).toEqual({ refused: [], refusedBy: [] });
  });
});
