import { afterEach, describe, expect, it } from "vitest";
import { dominates, frontierOf } from "../src/frontier";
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

/** A device on a real socket to the relay, with a clock `offset` ms from the real time. */
function onRelay(port: number, id: string, offset = 0) {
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

async function until(check: () => boolean, what: string, timeoutMs = 8000, every = 15): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting until ${what}`);
    await pause(every);
  }
}

const texts = (device: Device): string[] => device.items().map((item) => item.text).sort();

describe("what devices know of each other, over a real relay", () => {
  it("three devices come to know each other's names and that each holds the whole list", async () => {
    const port = await startRelay();
    const devices = ["phone", "laptop", "tablet"].map((id) => onRelay(port, id));
    await until(() => devices.every((one) => one.link.status === "open"), "all connected");
    devices[0]!.device.add("milk");
    devices[1]!.device.add("eggs");
    devices[2]!.device.add("bread");
    await until(() => devices.every((one) => texts(one.device).length === 3), "all three have all three");
    // Each says what it holds until every device knows that all the others hold it.
    await until(
      () => {
        for (const one of devices) one.device.greet();
        return devices.every((one) => one.device.behind().length === 0 && one.device.devices().length === 2);
      },
      "nobody is behind",
      8000,
      60,
    );
    for (const one of devices) {
      expect(one.device.devices()).toEqual(["laptop", "phone", "tablet"].filter((id) => id !== one.device.id));
      for (const other of one.device.devices()) {
        expect(dominates(one.device.seenBy(other), frontierOf(one.device.state)), `${one.device.id} of ${other}`).toBe(true);
      }
    }
  });

  it("never sees a device holding more than it holds, while all of them are editing and greeting", async () => {
    const port = await startRelay();
    const devices = ["phone", "laptop", "tablet"].map((id) => onRelay(port, id));
    await until(() => devices.every((one) => one.link.status === "open"), "all connected");
    const checks: string[] = [];
    const check = () => {
      for (const viewer of devices) {
        for (const subject of devices) {
          if (viewer === subject) continue;
          const seen = viewer.device.seenBy(subject.device.id);
          if (!dominates(subject.device.frontier, seen)) checks.push(`${viewer.device.id} of ${subject.device.id}`);
        }
      }
    };
    for (let round = 0; round < 25; round++) {
      const one = devices[round % 3]!;
      const items = one.device.items();
      if (items.length === 0 || round % 3 === 0) one.device.add(`item ${round}`);
      else one.device.setText(items[0]!.id, `edit ${round}`);
      if (round % 2 === 0) devices[(round + 1) % 3]!.device.greet();
      await pause(20);
      check();
    }
    await until(() => devices.every((one) => texts(one.device).length === texts(devices[0]!.device).length), "they agree");
    check();
    expect(checks).toEqual([]);
  });

  it("sees a device whose list it refused as holding what it sent, which its own list does not show", async () => {
    const port = await startRelay();
    const phone = onRelay(port, "phone");
    const laptop = onRelay(port, "laptop", HOUR);
    await until(() => phone.link.status === "open" && laptop.link.status === "open", "both connected");
    laptop.device.add("milk");
    await until(() => phone.device.clockTrouble.refused.length === 1, "the phone has refused the laptop");
    expect(texts(phone.device)).toEqual([]);
    expect(phone.device.devices()).toEqual(["laptop"]);
    const seen = phone.device.seenBy("laptop");
    expect(seen.get("laptop")?.wall).toBeGreaterThan(Date.now() + HOUR - 60_000);
    expect(frontierOf(phone.device.state).size).toBe(0);
  });
});
