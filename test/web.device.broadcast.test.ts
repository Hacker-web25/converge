import { afterEach, describe, expect, it } from "vitest";
import { Device } from "../src/web/device";
import { BroadcastLink } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;
const texts = (d: Device) => d.items().map((item) => item.text);

/** Wait until `done` is true, looking again every few milliseconds. Fails after two seconds. */
async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("devices over a real BroadcastChannel", () => {
  const open: Device[] = [];
  let counter = 0;
  let channel = "";

  /** Start devices on a fresh channel name, so tests do not hear each other. */
  function tabs(names: string[]): Device[] {
    channel = `converge-device-test-${process.pid}-${counter++}`;
    const made = names.map((id) => join(id));
    return made;
  }

  function join(id: string, storage = new FakeStorage()): Device {
    const device = new Device({ id, storage, link: new BroadcastLink(new BroadcastChannel(channel)), now: () => T0 });
    open.push(device);
    return device;
  }

  afterEach(() => {
    for (const device of open.splice(0)) device.close();
  });

  it("shows a change made in one tab in the other", async () => {
    const [phone, laptop] = tabs(["phone", "laptop"]) as [Device, Device];
    phone.add("milk");
    await until(() => texts(laptop).length === 1, "the item to arrive");
    expect(texts(laptop)).toEqual(["milk"]);
  });

  it("brings a tab that opens later up to date when it greets", async () => {
    const [phone] = tabs(["phone"]) as [Device];
    phone.add("milk");
    phone.add("bread");
    const laptop = join("laptop");
    laptop.greet();
    await until(() => texts(laptop).length === 2, "the list to arrive");
    expect(texts(laptop)).toEqual(["milk", "bread"]);
  });

  it("brings three tabs to one list after each edited on its own", async () => {
    const all = tabs(["a", "b", "c"]) as [Device, Device, Device];
    all[0].add("from a");
    all[1].add("from b");
    all[2].add("from c");
    await until(() => new Set(all.map((d) => d.digest())).size === 1 && all[0].items().length === 3, "the tabs to agree");
    for (const device of all) expect(texts(device).sort()).toEqual(["from a", "from b", "from c"]);
  });

  it("carries a removal, and a restore, across", async () => {
    const [phone, laptop] = tabs(["phone", "laptop"]) as [Device, Device];
    const id = phone.add("milk");
    await until(() => texts(laptop).length === 1, "the item to arrive");
    laptop.remove(id);
    await until(() => texts(phone).length === 0, "the removal to arrive");
    phone.restore(id);
    await until(() => texts(laptop).length === 1, "the restore to arrive");
    expect(texts(laptop)).toEqual(["milk"]);
  });

  it("does not hear a tab that closed", async () => {
    const [phone, laptop] = tabs(["phone", "laptop"]) as [Device, Device];
    laptop.close();
    phone.add("milk");
    await new Promise((resolve) => setTimeout(resolve, 50)); // long enough for a message to have come, if one were coming
    expect(texts(laptop)).toEqual([]);
  });

  it("notices a second tab with the same name", async () => {
    let clashes = 0;
    channel = `converge-device-test-${process.pid}-${counter++}`;
    const first = new Device({
      id: "tab",
      storage: new FakeStorage(),
      link: new BroadcastLink(new BroadcastChannel(channel)),
      now: () => T0,
      onClash: () => clashes++,
    });
    open.push(first);
    const second = join("tab");
    second.add("milk");
    await until(() => first.clashed, "the clash to be noticed");
    expect(clashes).toBe(1);
    expect(texts(first)).toEqual([]);
  });

  it("is not thrown by what some other script puts on the channel", async () => {
    const [phone, laptop] = tabs(["phone", "laptop"]) as [Device, Device];
    const stranger = new BroadcastChannel(channel);
    try {
      stranger.postMessage({ not: "text" });
      stranger.postMessage(42);
      stranger.postMessage("not a sync message");
      phone.add("milk");
      await until(() => texts(laptop).length === 1 && laptop.stats.refused > 0, "the item and the stray text to arrive");
      expect(laptop.stats.refused).toBe(1); // the text, which is not a sync message; the rest was never text
    } finally {
      stranger.close();
    }
  });
});
