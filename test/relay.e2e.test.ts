import { afterEach, describe, expect, it } from "vitest";
import { Device } from "../src/web/device";
import { CombinedLink, MemoryHub } from "../src/web/link";
import { RelayLink, type SocketLike } from "../src/web/relay-link";
import { Relay } from "../src/server/relay";
import { FakeStorage } from "./helpers/fake-storage";
import { pause } from "./helpers/ws-client";

const FAST = { base: 20, max: 80 };
const cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function startRelay(port = 0): Promise<{ relay: Relay; port: number }> {
  const relay = new Relay({ pingInterval: 0, closeTimeout: 500 });
  const actual = await relay.listen(port);
  return { relay, port: actual };
}

/** A device on a real socket to the relay, with the short waits a test wants. */
function onRelay(port: number, id: string, room = "home", storage = new FakeStorage()) {
  const link = new RelayLink({
    url: `ws://127.0.0.1:${port}/room/${room}`,
    open: (url) => new WebSocket(url) as unknown as SocketLike,
    after: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    backoff: FAST,
    stableAfter: 100,
  });
  const device = new Device({ id, storage, link, now: () => Date.now() });
  cleanup.push(() => device.close());
  return { device, link, storage };
}

async function until(check: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting until ${what}`);
    await pause(15);
  }
}

const texts = (device: Device): string[] => device.items().map((item) => item.text);

describe("devices on a real relay", () => {
  it("share a list through real sockets", async () => {
    const { relay, port } = await startRelay();
    cleanup.push(() => relay.close());
    const phone = onRelay(port, "phone");
    const laptop = onRelay(port, "laptop");
    await until(() => phone.link.status === "open" && laptop.link.status === "open", "both are connected");
    phone.device.add("milk");
    await until(() => texts(laptop.device).length === 1, "the laptop has milk");
    laptop.device.add("bread");
    await until(() => texts(phone.device).length === 2, "the phone has bread");
    expect(phone.device.digest()).toBe(laptop.device.digest());
    expect(texts(phone.device).sort()).toEqual(["bread", "milk"]);
  });

  it("bring a device that joins later up to date at once, from the greeting", async () => {
    const { relay, port } = await startRelay();
    cleanup.push(() => relay.close());
    const phone = onRelay(port, "phone");
    phone.device.add("milk");
    phone.device.add("bread");
    const laptop = onRelay(port, "laptop");
    await until(() => texts(laptop.device).length === 2, "the laptop is brought up to date");
    expect(laptop.device.digest()).toBe(phone.device.digest());
  });

  it("keep rooms apart", async () => {
    const { relay, port } = await startRelay();
    cleanup.push(() => relay.close());
    const phone = onRelay(port, "phone", "family");
    const stranger = onRelay(port, "stranger", "strangers");
    const laptop = onRelay(port, "laptop", "family");
    await until(() => [phone, stranger, laptop].every((one) => one.link.status === "open"), "all connected");
    phone.device.add("private");
    await until(() => texts(laptop.device).length === 1, "the laptop has it");
    await pause(150);
    expect(texts(stranger.device)).toEqual([]);
  });

  it("converge after a relay restart, with edits made on both sides while it was down", async () => {
    const first = await startRelay();
    const phone = onRelay(first.port, "phone");
    const laptop = onRelay(first.port, "laptop");
    await until(() => phone.link.status === "open" && laptop.link.status === "open", "connected");
    phone.device.add("before");
    await until(() => texts(laptop.device).length === 1, "synced before");
    await first.relay.close();
    await until(() => phone.link.status === "waiting" && laptop.link.status === "waiting", "both notice");
    phone.device.add("phone while away");
    laptop.device.add("laptop while away");
    const second = await startRelay(first.port);
    cleanup.push(() => second.relay.close());
    await until(
      () => texts(phone.device).length === 3 && phone.device.digest() === laptop.device.digest(),
      "both lists are the same again",
    );
    expect(texts(phone.device).sort()).toEqual(["before", "laptop while away", "phone while away"]);
  });

  it("let three devices edit the same item at once and agree", async () => {
    const { relay, port } = await startRelay();
    cleanup.push(() => relay.close());
    const devices = ["a", "b", "c"].map((id) => onRelay(port, id));
    await until(() => devices.every((one) => one.link.status === "open"), "all connected");
    const id = devices[0]!.device.add("shared");
    await until(() => devices.every((one) => texts(one.device).length === 1), "all have the item");
    devices.forEach((one, index) => one.device.setText(id, `edit from ${index}`));
    await until(() => new Set(devices.map((one) => one.device.digest())).size === 1, "all agree");
    expect(new Set(devices.map((one) => texts(one.device)[0])).size).toBe(1);
  });

  it("send a long list in pieces, and only the difference when one item is added", async () => {
    const { relay, port } = await startRelay();
    cleanup.push(() => relay.close());
    const phone = onRelay(port, "phone");
    for (let item = 0; item < 400; item += 1) phone.device.add(`item ${item}`);
    const laptop = onRelay(port, "laptop");
    await until(() => texts(laptop.device).length === 400, "the laptop has all 400", 15_000);
    expect(laptop.device.digest()).toBe(phone.device.digest());
    phone.device.add("one more");
    await until(() => texts(laptop.device).length === 401, "the laptop has the 401st");
    expect(laptop.device.digest()).toBe(phone.device.digest());
  }, 30_000);

  it("keep the tabs of one browser linked when the relay is out of reach", async () => {
    const hub = new MemoryHub();
    const unreachable = (): SocketLike => {
      throw new Error("no route to host");
    };
    const make = (id: string) => {
      const link = new CombinedLink([
        hub.link(),
        new RelayLink({ url: "ws://127.0.0.1:1/room/home", open: unreachable, after: () => () => undefined }),
      ]);
      const device = new Device({ id, storage: new FakeStorage(), link, now: () => Date.now() });
      cleanup.push(() => device.close());
      return device;
    };
    const one = make("one");
    const two = make("two");
    one.add("milk");
    hub.flush();
    expect(texts(two)).toEqual(["milk"]);
  });
});
