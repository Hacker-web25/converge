import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_DRIFT, Device } from "../src/web/device";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Devices on one channel, each with a clock of its own, as the tabs of two computers would have. */
function room(clocks: Record<string, number>, options: { maxDrift?: number } = {}) {
  const hub = new MemoryHub();
  const devices = new Map<string, Device>();
  const now = { ...clocks };
  for (const name of Object.keys(clocks)) {
    devices.set(
      name,
      new Device({
        id: name,
        storage: new FakeStorage(),
        link: hub.link(),
        now: () => now[name]!,
        ...options,
      }),
    );
  }
  return { hub, get: (name: string) => devices.get(name)!, now };
}

const texts = (device: Device) => device.items().map((item) => item.text).sort();

describe("Device with a limit on clock drift", () => {
  it("allows five minutes unless told otherwise", () => {
    expect(DEFAULT_MAX_DRIFT).toBe(5 * MINUTE);
  });

  it("takes in changes from a device whose clock is a minute ahead", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + MINUTE });
    get("laptop").add("milk");
    hub.flush();
    expect(texts(get("phone"))).toEqual(["milk"]);
    expect(get("phone").clockTrouble).toEqual({ refused: [], refusedBy: [] });
  });

  it("refuses changes from a device whose clock is an hour ahead", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR });
    get("laptop").add("milk");
    hub.flush();
    expect(texts(get("phone"))).toEqual([]);
    expect(get("phone").stats.driftRefused).toBeGreaterThan(0);
  });

  it("says which device it refused, by how much, and what it allows", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR });
    get("laptop").add("milk");
    hub.flush();
    expect(get("phone").clockTrouble.refused).toEqual([{ device: "laptop", aheadBy: HOUR, limit: DEFAULT_MAX_DRIFT }]);
    expect(get("phone").clockTrouble.refusedBy).toEqual([]);
  });

  it("tells the device with the clock ahead that it was refused, and by whom", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR });
    get("laptop").add("milk");
    hub.flush();
    expect(get("laptop").clockTrouble.refusedBy).toEqual([{ device: "phone", aheadBy: HOUR, limit: DEFAULT_MAX_DRIFT }]);
    expect(get("laptop").clockTrouble.refused).toEqual([]);
  });

  it("still gives the device that is ahead everything from the device that is behind", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR });
    get("phone").add("eggs");
    get("laptop").add("milk");
    hub.flush();
    expect(texts(get("laptop"))).toEqual(["eggs", "milk"]);
    expect(texts(get("phone"))).toEqual(["eggs"]);
  });

  it("keeps one entry for a device however many times it is refused", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR });
    get("laptop").add("milk");
    hub.flush();
    get("laptop").add("bread");
    hub.flush();
    get("laptop").greet();
    hub.flush();
    expect(get("phone").clockTrouble.refused).toHaveLength(1);
    expect(get("laptop").clockTrouble.refusedBy).toHaveLength(1);
  });

  it("tells its listeners when it finds a clock that is too far away, once", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR });
    let calls = 0;
    get("phone").subscribe(() => calls++);
    get("laptop").add("milk");
    hub.flush();
    expect(calls).toBe(1);
    get("laptop").add("bread");
    hub.flush();
    // The same cause again, and nothing else changed: no reason to draw the page again.
    expect(calls).toBe(1);
  });

  it("tells the device that was refused, once", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR });
    let calls = 0;
    get("laptop").subscribe(() => calls++);
    get("laptop").add("milk");
    const afterOwnEdit = calls;
    hub.flush();
    expect(calls).toBeGreaterThan(afterOwnEdit);
    const afterFirstRefusal = calls;
    get("laptop").greet();
    hub.flush();
    expect(calls).toBe(afterFirstRefusal);
  });

  it("forgets a device it refused once it takes in a change from it", () => {
    const { hub, get, now } = room({ phone: T0, laptop: T0 + 10 * MINUTE });
    get("laptop").add("milk");
    hub.flush();
    expect(get("phone").clockTrouble.refused).toHaveLength(1);
    // Time passes on the phone until the laptop's stamp is within five minutes of its clock.
    now.phone = T0 + 6 * MINUTE;
    get("laptop").greet();
    hub.flush();
    expect(get("phone").clockTrouble.refused).toEqual([]);
    expect(texts(get("phone"))).toEqual(["milk"]);
  });

  it("calls its listeners when it forgets a device it had refused", () => {
    const { hub, get, now } = room({ phone: T0, laptop: T0 + 10 * MINUTE });
    get("laptop").add("milk");
    hub.flush();
    let calls = 0;
    get("phone").subscribe(() => calls++);
    now.phone = T0 + 6 * MINUTE;
    get("laptop").greet();
    hub.flush();
    expect(calls).toBeGreaterThan(0);
  });

  it("takes everything in when it is given no limit", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + HOUR }, { maxDrift: Infinity });
    get("laptop").add("milk");
    hub.flush();
    expect(texts(get("phone"))).toEqual(["milk"]);
    expect(get("phone").clockTrouble).toEqual({ refused: [], refusedBy: [] });
  });

  it("can be given a tighter limit", () => {
    const { hub, get } = room({ phone: T0, laptop: T0 + 10_000 }, { maxDrift: 5_000 });
    get("laptop").add("milk");
    hub.flush();
    expect(texts(get("phone"))).toEqual([]);
    expect(get("phone").clockTrouble.refused).toEqual([{ device: "laptop", aheadBy: 10_000, limit: 5_000 }]);
  });

  it("refuses a limit that is not sensible", () => {
    expect(() => new Device({ id: "a", storage: new FakeStorage(), link: new MemoryHub().link(), maxDrift: -1 })).toThrow(RangeError);
  });

  it("opens its own saved list even when it was written with a clock that ran ahead", () => {
    const hub = new MemoryHub();
    const storage = new FakeStorage();
    const ahead = new Device({ id: "laptop", storage, link: hub.link(), now: () => T0 + HOUR });
    ahead.add("written an hour ahead");
    ahead.close();
    const later = new Device({ id: "laptop", storage, link: hub.link(), now: () => T0 });
    expect(texts(later)).toEqual(["written an hour ahead"]);
    later.add("and now");
    expect(texts(later)).toEqual(["and now", "written an hour ahead"]);
  });
});
