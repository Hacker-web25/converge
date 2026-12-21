import { afterEach, describe, expect, it, vi } from "vitest";
import { Peer } from "../src/peer";
import { Device, SaveFailure } from "../src/web/device";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;

function pair() {
  const hub = new MemoryHub();
  const storages = { a: new FakeStorage(), b: new FakeStorage() };
  const a = new Device({ id: "a", storage: storages.a, link: hub.link(), now: () => T0 });
  const b = new Device({ id: "b", storage: storages.b, link: hub.link(), now: () => T0 });
  return { hub, a, b, storages };
}

const texts = (d: Device) => d.items().map((item) => item.text);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a device whose storage is full", () => {
  it("does not throw into the link when a change from another device cannot be saved", () => {
    const { hub, a, b, storages } = pair();
    storages.b.quota = 0;
    a.add("milk");
    expect(() => hub.flush()).not.toThrow();
    expect(texts(b)).toEqual([]); // not shown, because it could not be kept
    expect(b.failure).toMatch(/^could not save: .*full/);
    expect(b.stats.notSaved).toBeGreaterThan(0);
  });

  it("is put right by the next greeting once there is room", () => {
    const { hub, a, b, storages } = pair();
    storages.b.quota = 0;
    a.add("milk");
    hub.flush();
    expect(texts(b)).toEqual([]);

    storages.b.quota = Number.POSITIVE_INFINITY;
    a.greet();
    hub.flush();
    expect(texts(b)).toEqual(["milk"]);
    expect(b.failure).toBeUndefined();
    // and it was kept, not only shown
    const again = new Device({ id: "b", storage: storages.b, link: new MemoryHub().link() });
    expect(texts(again)).toEqual(["milk"]);
  });

  it("is also put right by its own greeting", () => {
    const { hub, a, b, storages } = pair();
    storages.b.quota = 0;
    a.add("milk");
    hub.flush();
    storages.b.quota = Number.POSITIVE_INFINITY;
    b.greet();
    hub.flush();
    expect(texts(b)).toEqual(["milk"]);
  });

  it("refuses its own edits, and says nothing about them to the others", () => {
    const { hub, a, b, storages } = pair();
    storages.b.quota = 0;
    const sent = hub.stats.sent;
    expect(() => b.add("bread")).toThrow(SaveFailure);
    expect(texts(b)).toEqual([]);
    hub.flush();
    expect(hub.stats.sent).toBe(sent);
    expect(texts(a)).toEqual([]);
  });

  it("does not hold the others back", () => {
    const hub = new MemoryHub();
    const full = new FakeStorage();
    full.quota = 0;
    const a = new Device({ id: "a", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    const b = new Device({ id: "b", storage: full, link: hub.link(), now: () => T0 });
    const c = new Device({ id: "c", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    a.add("milk");
    hub.flush();
    expect(texts(b)).toEqual([]);
    expect(texts(c)).toEqual(["milk"]);
  });

  it("does not hide a failure that is not a save failure", () => {
    const { hub, a } = pair();
    vi.spyOn(Peer.prototype, "receive").mockImplementation(() => {
      throw new Error("a bug somewhere else");
    });
    a.add("milk");
    expect(() => hub.flush()).toThrow("a bug somewhere else");
  });
});
