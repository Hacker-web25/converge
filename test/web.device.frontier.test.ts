import { describe, expect, it } from "vitest";
import { decodeChecklist } from "../src/codec";
import { frontierOf, sameFrontier } from "../src/frontier";
import { compareHlc, type Hlc } from "../src/hlc";
import { Device } from "../src/web/device";
import { copyKeys } from "../src/web/keys";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";
import { V1_MILK, V1_TWO_DEVICES } from "./helpers/v1-documents";

const T0 = 1_700_000_000_000;

function open(id: string, storage: FakeStorage, hub = new MemoryHub(), now = () => T0): Device {
  return new Device({ id, storage, link: hub.link(), now });
}

/** What a device's copies hold, decoded: the version, and the frontier. */
function savedCopies(storage: FakeStorage, id: string) {
  return copyKeys("converge", id).map((key) => {
    const text = storage.getItem(key);
    if (text === null) throw new Error(`nothing saved under ${key}`);
    const result = decodeChecklist(text);
    if (!result.ok) throw new Error(result.error);
    return result;
  });
}

describe("a Device and its frontier", () => {
  it("has an empty frontier when nothing was saved, and none is written until something changes", () => {
    const storage = new FakeStorage();
    const device = open("phone", storage);
    expect(device.frontier.size).toBe(0);
    expect(storage.writes).toBe(0);
  });

  it("saves the checklist and its frontier together, in version 2, to both copies", () => {
    const storage = new FakeStorage();
    const device = open("phone", storage);
    device.add("milk");
    const copies = savedCopies(storage, "phone");
    expect(copies.map((copy) => copy.version)).toEqual([2, 2]);
    for (const copy of copies) expect(sameFrontier(copy.frontier, device.frontier)).toBe(true);
    expect(device.frontier.get("phone")).toEqual({ wall: T0, counter: 3, node: "phone" });
  });

  it("keeps the saved frontier equal to the one it holds after changes that arrive from another device", () => {
    const hub = new MemoryHub();
    const phone = open("phone", new FakeStorage(), hub);
    const laptopStorage = new FakeStorage();
    const laptop = open("laptop", laptopStorage, hub);
    phone.add("milk");
    hub.flush();
    laptop.add("eggs");
    hub.flush();
    for (const copy of savedCopies(laptopStorage, "laptop")) {
      expect(sameFrontier(copy.frontier, laptop.frontier)).toBe(true);
    }
    expect([...laptop.frontier.keys()].sort()).toEqual(["laptop", "phone"]);
  });

  it("starts again from the frontier it saved, which can be ahead of its checklist", () => {
    const hub = new MemoryHub();
    const storage = new FakeStorage();
    const phone = open("phone", storage, hub, () => T0);
    const laptop = open("laptop", new FakeStorage(), hub, () => T0 + 5_000);
    const milk = phone.add("milk");
    hub.flush();
    phone.setText(milk, "oat milk"); // the phone's newest stamp...
    const written = phone.frontier.get("phone") as Hlc;
    laptop.setText(milk, "soy milk"); // ...replaced by a write that comes later
    hub.flush();
    expect(phone.items()[0]?.text).toBe("soy milk");
    expect(compareHlc(frontierOf(phone.state).get("phone") as Hlc, written)).toBeLessThan(0);
    phone.close();

    const again = open("phone", storage);
    expect(again.frontier.get("phone")).toEqual(written);
    expect(again.loaded.frontier.get("phone")).toEqual(written);
  });

  it("opens copies that version 1 saved, with the frontier of the checklist, and writes version 2 from the next change", () => {
    const storage = new FakeStorage();
    for (const key of copyKeys("converge", "phone")) storage.setItem(key, V1_TWO_DEVICES);
    storage.writes = 0;
    const device = open("phone", storage);
    expect(device.loaded.versions).toEqual([1, 1]);
    expect(device.frontier.get("phone")).toEqual({ wall: 2_000, counter: 5, node: "phone" });
    expect(device.frontier.get("laptop")).toEqual({ wall: 2_000, counter: 3, node: "laptop" });
    expect(storage.writes).toBe(0); // opening only reads
    device.add("bread");
    expect(savedCopies(storage, "phone").map((copy) => copy.version)).toEqual([2, 2]);
  });

  it("opens one copy in version 1 and one in version 2, and brings both to version 2 on its next save", () => {
    const storage = new FakeStorage();
    const [first, second] = copyKeys("converge", "phone") as [string, string];
    // The second copy is a version 2 document, made by another device with a milk item of its own.
    const seedStorage = new FakeStorage();
    open("seed", seedStorage).add("milk");
    storage.setItem(first, V1_MILK);
    storage.setItem(second, seedStorage.getItem(copyKeys("converge", "seed")[0] as string) as string);
    const device = open("phone", storage);
    expect(device.loaded.versions).toEqual([1, 2]);
    expect(device.loaded.outcome).toBe("ok");
    expect([...device.frontier.keys()].sort()).toEqual(["phone", "seed"]);
    device.add("eggs");
    expect(savedCopies(storage, "phone").map((copy) => copy.version)).toEqual([2, 2]);
    expect(device.items().map((item) => item.text)).toEqual(["milk", "milk", "eggs"]);
  });

  it("does not let a clock that is behind reuse a stamp it used before, once restarted from its frontier", () => {
    const storage = new FakeStorage();
    const first = open("phone", storage, new MemoryHub(), () => T0);
    first.add("milk");
    first.add("eggs");
    const used = first.frontier.get("phone") as Hlc;
    first.close();
    const second = open("phone", storage, new MemoryHub(), () => T0 - 3_600_000); // an hour behind
    second.add("bread");
    expect(compareHlc(second.frontier.get("phone") as Hlc, used)).toBeGreaterThan(0);
  });
});
