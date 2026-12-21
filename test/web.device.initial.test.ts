import { describe, expect, it } from "vitest";
import { Device, SaveFailure } from "../src/web/device";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;

const texts = (d: Device) => d.items().map((item) => item.text);
const solo = (id: string, storage = new FakeStorage(), extra: Partial<ConstructorParameters<typeof Device>[0]> = {}) =>
  new Device({ id, storage, link: new MemoryHub().link(), now: () => T0, ...extra });

describe("a device that starts from a checklist it was handed", () => {
  it("has the checklist, and saves it before it is made", () => {
    const old = solo("old");
    old.add("milk");
    old.add("bread");
    const storage = new FakeStorage();
    const fresh = solo("new", storage, { initial: old.state });
    expect(texts(fresh)).toEqual(["milk", "bread"]);
    expect(texts(solo("new", storage))).toEqual(["milk", "bread"]); // found again on the next start
  });

  it("merges it into what the device had saved, and keeps both", () => {
    const storage = new FakeStorage();
    const before = solo("new", storage);
    before.add("eggs");
    before.close();
    const old = solo("old");
    old.add("milk");
    const fresh = solo("new", storage, { initial: old.state });
    expect(texts(fresh).sort()).toEqual(["eggs", "milk"]);
  });

  it("does not write when it brings nothing new", () => {
    const storage = new FakeStorage();
    const first = solo("tab", storage);
    first.add("milk");
    first.close();
    const writes = storage.writes;
    const again = solo("tab", storage, { initial: first.state });
    expect(storage.writes).toBe(writes);
    expect(texts(again)).toEqual(["milk"]);
  });

  it("does nothing for an empty checklist", () => {
    const storage = new FakeStorage();
    const device = solo("tab", storage, { initial: solo("other").state });
    expect(device.items()).toEqual([]);
    expect(storage.writes).toBe(0);
  });

  it("throws, and keeps nothing, when the checklist cannot be saved", () => {
    const old = solo("old");
    old.add("milk");
    const storage = new FakeStorage();
    storage.quota = 0;
    expect(() => solo("new", storage, { initial: old.state })).toThrow(SaveFailure);
    expect(storage.items.size).toBe(0);
  });

  it("goes on from the newest stamp in it, so its own edits come after", () => {
    let clock = T0;
    const old = new Device({ id: "old", storage: new FakeStorage(), link: new MemoryHub().link(), now: () => clock });
    clock = T0 + 60_000;
    const milk = old.add("milk");
    // The new device's wall clock is a minute behind the one that made the item.
    clock = T0;
    const fresh = new Device({ id: "new", storage: new FakeStorage(), link: new MemoryHub().link(), now: () => clock, initial: old.state });
    fresh.setText(milk, "oat milk");
    expect(texts(fresh)).toEqual(["oat milk"]);
  });

  it("is how two tabs that were given one name each keep their list when they change it", () => {
    const hub = new MemoryHub();
    const open: Device[] = [];
    // A tab that, on finding its name taken, closes itself and starts again under a name of its own.
    // (Their clocks differ by a few milliseconds: two devices with one name that add at the very
    // same millisecond would make two items with one id, which no merge can tell apart.)
    const tab = (name: string, newName: string, skew: number): Device => {
      const storage = new FakeStorage();
      const now = () => T0 + skew;
      const device: Device = new Device({
        id: name,
        storage,
        link: hub.link(),
        now,
        onClash: () => {
          const carried = device.state;
          device.close();
          open.push(new Device({ id: newName, storage, link: hub.link(), now, initial: carried }));
        },
      });
      open.push(device);
      return device;
    };
    const first = tab("tab", "tab-a", 0);
    const second = tab("tab", "tab-b", 7);
    first.add("milk");
    second.add("bread");
    hub.flush();

    const renamed = open.filter((device) => device.id !== "tab");
    expect(renamed.map((device) => device.id).sort()).toEqual(["tab-a", "tab-b"]);
    expect(texts(renamed.find((d) => d.id === "tab-a")!)).toEqual(["milk"]); // each kept its own
    expect(texts(renamed.find((d) => d.id === "tab-b")!)).toEqual(["bread"]);

    for (const device of renamed) device.greet();
    hub.flush();
    for (const device of renamed) expect(texts(device).sort()).toEqual(["bread", "milk"]);
  });
});
