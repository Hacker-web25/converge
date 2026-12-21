import { describe, expect, it } from "vitest";
import { mergeChecklists } from "../src/checklist";
import { Device, SaveFailure } from "../src/web/device";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function device(storage: FakeStorage, id = "phone", now = () => T0, namespace?: string) {
  // Alone on a channel of its own: these tests are about the device and its storage.
  const link = new MemoryHub().link();
  return new Device({ id, storage, link, now, ...(namespace === undefined ? {} : { namespace }) });
}

const texts = (d: Device) => d.items().map((item) => item.text);

describe("a device that starts with nothing saved", () => {
  it("has an empty checklist and says nothing was saved", () => {
    const d = device(new FakeStorage());
    expect(d.items()).toEqual([]);
    expect(d.loaded.outcome).toBe("fresh");
    expect(d.failure).toBeUndefined();
  });

  it("shows what is added, oldest first", () => {
    const d = device(new FakeStorage());
    d.add("milk");
    d.add("bread");
    expect(texts(d)).toEqual(["milk", "bread"]);
  });

  it("applies every kind of edit", () => {
    const d = device(new FakeStorage());
    const milk = d.add("milk");
    const bread = d.add("bread");
    d.setText(milk, "oat milk");
    d.setDone(bread, true);
    expect(d.items().map((i) => [i.text, i.done])).toEqual([["oat milk", false], ["bread", true]]);
    d.remove(milk);
    expect(texts(d)).toEqual(["bread"]);
    d.restore(milk);
    expect(texts(d)).toEqual(["oat milk", "bread"]);
  });

  it("changes its fingerprint when it changes, and only then", () => {
    const d = device(new FakeStorage());
    const empty = d.digest();
    d.add("milk");
    expect(d.digest()).not.toBe(empty);
    expect(d.digest()).toBe(d.digest());
  });
});

describe("a device that was used before", () => {
  it("picks up what it saved", () => {
    const storage = new FakeStorage();
    const before = device(storage);
    const milk = before.add("milk");
    before.setDone(milk, true);
    before.add("bread");
    const after = device(storage);
    expect(after.items().map((i) => [i.text, i.done])).toEqual([["milk", true], ["bread", false]]);
    expect(after.digest()).toBe(before.digest());
    expect(after.loaded.outcome).toBe("ok");
  });

  it("keeps what was removed, so it can still be restored", () => {
    const storage = new FakeStorage();
    const before = device(storage);
    const milk = before.add("milk");
    before.remove(milk);
    const after = device(storage);
    expect(after.items()).toEqual([]);
    after.restore(milk);
    expect(texts(after)).toEqual(["milk"]);
  });

  it("does not see what another device saved", () => {
    const storage = new FakeStorage();
    device(storage, "phone").add("milk");
    expect(device(storage, "laptop").items()).toEqual([]);
  });

  it("does not see what another namespace saved", () => {
    const storage = new FakeStorage();
    device(storage, "phone", () => T0, "one").add("milk");
    expect(device(storage, "phone", () => T0, "two").items()).toEqual([]);
    expect(texts(device(storage, "phone", () => T0, "one"))).toEqual(["milk"]);
  });

  it("recovers from one damaged copy and says so", () => {
    const storage = new FakeStorage();
    device(storage).add("milk");
    storage.items.set("converge:phone:0", "{");
    const after = device(storage);
    expect(texts(after)).toEqual(["milk"]);
    expect(after.loaded.outcome).toBe("recovered");
  });

  it("starts empty, and says so, when nothing it saved can be read", () => {
    const storage = new FakeStorage();
    device(storage).add("milk");
    storage.items.set("converge:phone:0", "{");
    storage.items.set("converge:phone:1", "{");
    const after = device(storage);
    expect(after.items()).toEqual([]);
    expect(after.loaded.outcome).toBe("unreadable");
  });

  it("makes new edits win over what it did before, even if its clock is a day behind", () => {
    const storage = new FakeStorage();
    const before = device(storage);
    const milk = before.add("milk");
    const old = before.state;
    const after = device(storage, "phone", () => T0 - DAY);
    after.setText(milk, "oat milk");
    // The old and the new copy of the same device, joined: the later edit must win.
    const joined = mergeChecklists(old, after.state);
    expect(joined.fields.get(milk)?.text.value).toBe("oat milk");
  });
});

describe("a device that cannot save", () => {
  it("refuses the change and tells why", () => {
    const storage = new FakeStorage();
    const d = device(storage);
    d.add("milk");
    storage.quota = 10;
    expect(() => d.add("bread")).toThrow(SaveFailure);
    expect(texts(d)).toEqual(["milk"]);
    expect(d.failure).toMatch(/could not save: QuotaExceededError/);
  });

  it("keeps what it had saved", () => {
    const storage = new FakeStorage();
    const d = device(storage);
    d.add("milk");
    storage.quota = d.digest().length; // far too small for anything new
    expect(() => d.add("bread")).toThrow(SaveFailure);
    storage.quota = Number.POSITIVE_INFINITY;
    expect(texts(device(storage))).toEqual(["milk"]);
  });

  it("works again, and forgets the failure, once there is room", () => {
    const storage = new FakeStorage();
    const d = device(storage);
    storage.quota = 10;
    expect(() => d.add("milk")).toThrow(SaveFailure);
    storage.quota = Number.POSITIVE_INFINITY;
    d.add("milk");
    expect(texts(d)).toEqual(["milk"]);
    expect(d.failure).toBeUndefined();
  });

  it("is told apart from other errors", () => {
    const storage = new FakeStorage();
    const d = device(storage);
    storage.broken = new Error("storage is off");
    let caught: unknown;
    try {
      d.add("milk");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SaveFailure);
    expect((caught as Error).message).toBe("could not save: storage is off");
  });
});
