import { describe, expect, it } from "vitest";
import { sameFrontier } from "../src/frontier";
import { Device } from "../src/web/device";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;
const HOUR = 3_600_000;

function open(id: string, hub: MemoryHub, storage = new FakeStorage(), extra: Partial<ConstructorParameters<typeof Device>[0]> = {}) {
  return new Device({ id, storage, link: hub.link(), now: () => T0, ...extra });
}

describe("what a Device knows of the others", () => {
  it("knows of nobody to begin with", () => {
    const device = open("phone", new MemoryHub());
    expect(device.devices()).toEqual([]);
    expect(device.behind()).toEqual([]);
    expect(device.seenBy("laptop").size).toBe(0);
  });

  it("learns of the other devices as they greet each other and sync", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub);
    const laptop = open("laptop", hub);
    const tablet = open("tablet", hub);
    phone.add("milk");
    for (const device of [phone, laptop, tablet]) device.greet();
    hub.flush();
    expect(phone.devices()).toEqual(["laptop", "tablet"]);
    expect(laptop.devices()).toEqual(["phone", "tablet"]);
    expect(tablet.devices()).toEqual(["laptop", "phone"]);
  });

  it("sees a device that has the same list as holding all of it, once that device has greeted", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub);
    const laptop = open("laptop", hub);
    phone.add("milk");
    phone.greet();
    hub.flush();
    expect(laptop.items().map((item) => item.text)).toEqual(["milk"]);
    // the laptop has it, but the phone has only heard its empty list so far
    expect(phone.behind()).toEqual(["laptop"]);
    laptop.greet();
    hub.flush();
    expect(phone.behind()).toEqual([]);
    expect(sameFrontier(phone.seenBy("laptop"), phone.frontier)).toBe(true);
  });

  it("is behind again for a device after an edit of its own, until that device speaks", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub);
    const laptop = open("laptop", hub);
    phone.add("milk");
    laptop.greet();
    phone.greet();
    hub.flush();
    laptop.greet();
    hub.flush();
    expect(phone.behind()).toEqual([]);
    phone.add("eggs");
    expect(phone.behind()).toEqual(["laptop"]);
    hub.flush(); // the greeting that goes with the edit brings the laptop's list, and the phone sends what it lacks
    laptop.greet();
    hub.flush();
    expect(phone.behind()).toEqual([]);
  });

  it("does not keep what it has seen across a restart, apart from the devices its frontier names", () => {
    const hub = new MemoryHub();
    const storage = new FakeStorage();
    const phone = open("phone", hub, storage);
    const laptop = open("laptop", hub);
    laptop.add("eggs");
    laptop.greet();
    hub.flush();
    expect(phone.seenBy("laptop").size).toBe(1);
    phone.close();
    const again = open("phone", new MemoryHub(), storage);
    expect(again.devices()).toEqual(["laptop"]); // its frontier still holds the laptop's stamp
    expect(again.seenBy("laptop").size).toBe(0); // but nothing says the laptop holds anything now
    expect(again.behind()).toEqual(["laptop"]);
  });
});

describe("telling a page that what a Device knows of the others changed", () => {
  it("calls the listener when another device shows it holds more, though the list did not change", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub);
    const laptop = open("laptop", hub);
    phone.add("milk");
    phone.greet();
    hub.flush();
    let calls = 0;
    phone.subscribe(() => calls++);
    laptop.greet(); // the same list as the phone's
    hub.flush();
    expect(calls).toBe(1);
    expect(phone.behind()).toEqual([]);
  });

  it("does not call it for a greeting that shows nothing new", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub);
    const laptop = open("laptop", hub);
    phone.add("milk");
    for (let round = 0; round < 2; round++) {
      phone.greet();
      laptop.greet();
      hub.flush();
    }
    expect(phone.behind()).toEqual([]);
    let calls = 0;
    phone.subscribe(() => calls++);
    laptop.greet();
    hub.flush();
    laptop.greet();
    hub.flush();
    expect(calls).toBe(0);
  });

  it("does not call it once the device is closed", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub);
    const laptop = open("laptop", hub);
    let calls = 0;
    phone.subscribe(() => calls++);
    phone.close();
    laptop.add("eggs");
    laptop.greet();
    hub.flush();
    expect(calls).toBe(0);
  });

  it("still tells the settings' own onView, which a page may have given", () => {
    const hub = new MemoryHub();
    const heard: string[] = [];
    const phone = open("phone", hub, new FakeStorage(), { peer: { onView: (device) => heard.push(device) } });
    const laptop = open("laptop", hub);
    laptop.add("eggs");
    laptop.greet();
    hub.flush();
    expect(heard).toEqual(["laptop"]);
    expect(phone.devices()).toEqual(["laptop"]);
  });

  it("calls the listener when it refuses a list for its clock and learns from it what the sender holds", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub);
    const laptop = new Device({ id: "laptop", storage: new FakeStorage(), link: hub.link(), now: () => T0 + HOUR });
    laptop.add("eggs");
    phone.greet();
    hub.flush();
    expect(phone.items()).toEqual([]); // refused
    expect(phone.clockTrouble.refused.map((gap) => gap.device)).toEqual(["laptop"]);
    expect(phone.devices()).toEqual(["laptop"]);
    const before = phone.seenBy("laptop");
    let calls = 0;
    phone.subscribe(() => calls++);
    laptop.add("tea");
    laptop.greet();
    hub.flush();
    expect(phone.seenBy("laptop")).not.toBe(before);
    expect(calls).toBeGreaterThan(0);
  });
});
