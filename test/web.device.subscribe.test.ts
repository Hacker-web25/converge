import { describe, expect, it, vi } from "vitest";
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

describe("hearing about changes to a device", () => {
  it("is told once after each kind of edit made on the device", () => {
    const { a } = pair();
    const listener = vi.fn();
    a.subscribe(listener);
    const id = a.add("milk");
    expect(listener).toHaveBeenCalledTimes(1);
    a.setText(id, "oat milk");
    expect(listener).toHaveBeenCalledTimes(2);
    a.setDone(id, true);
    expect(listener).toHaveBeenCalledTimes(3);
    a.remove(id);
    expect(listener).toHaveBeenCalledTimes(4);
    a.restore(id);
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it("is told when a change from another device arrives, and not before", () => {
    const { hub, a, b } = pair();
    const listener = vi.fn();
    b.subscribe(listener);
    a.add("milk");
    expect(listener).not.toHaveBeenCalled();
    hub.flush();
    expect(listener).toHaveBeenCalled();
    expect(b.items().map((item) => item.text)).toEqual(["milk"]); // and by then it holds the change
  });

  it("is not told by a message that changes nothing", () => {
    const { hub, a, b } = pair();
    a.add("milk");
    hub.flush();
    // Each says once that it has the list, so that each knows the other has: that is news to a page.
    a.greet();
    b.greet();
    hub.flush();
    const listener = vi.fn();
    a.subscribe(listener);
    b.subscribe(listener);
    a.greet(); // they agree, so this is a short greeting and a short answer, or none
    b.greet();
    hub.flush();
    expect(listener).not.toHaveBeenCalled();
  });

  it("is told once for a change that arrives twice", () => {
    const hub = new MemoryHub({ duplicate: 1 });
    const a = new Device({ id: "a", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    const b = new Device({ id: "b", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    a.add("milk");
    hub.flush();
    const listener = vi.fn();
    b.subscribe(listener);
    a.add("bread");
    hub.flush();
    expect(b.items()).toHaveLength(2);
    expect(listener.mock.calls.length).toBeGreaterThan(0);
    expect(listener.mock.calls.length).toBeLessThanOrEqual(2); // one for the new state, at most one more for the exchange that follows
  });

  it("calls every listener, and stops calling one that has unsubscribed", () => {
    const { a } = pair();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = a.subscribe(first);
    a.subscribe(second);
    a.add("milk");
    stopFirst();
    a.add("bread");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("can unsubscribe twice, and can subscribe from inside a listener without being called for it at once", () => {
    const { a } = pair();
    const late = vi.fn();
    const stop = a.subscribe(() => {
      a.subscribe(late);
    });
    stop();
    stop();
    a.add("milk");
    expect(late).not.toHaveBeenCalled();
    a.subscribe(() => {
      a.subscribe(late);
    });
    a.add("bread");
    expect(late).not.toHaveBeenCalled(); // added during the round, so not called in it
    a.add("eggs");
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("is not told about an edit that was refused", () => {
    const { a, storages } = pair();
    const listener = vi.fn();
    a.subscribe(listener);
    storages.a.quota = 0;
    expect(() => a.add("milk")).toThrow(SaveFailure);
    expect(listener).not.toHaveBeenCalled();
  });

  it("is told when a change from another device could not be saved, and again when it is put right", () => {
    const { hub, a, b, storages } = pair();
    const listener = vi.fn();
    b.subscribe(listener);
    storages.b.quota = 0;
    a.add("milk");
    hub.flush();
    expect(b.failure).toBeDefined();
    expect(listener).toHaveBeenCalled(); // so a page can show that it could not save
    listener.mockClear();
    storages.b.quota = Number.POSITIVE_INFINITY;
    a.greet();
    hub.flush();
    expect(b.failure).toBeUndefined();
    expect(listener).toHaveBeenCalled();
  });

  it("is told, once, when another device with the same name is found", () => {
    const hub = new MemoryHub();
    const first = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    const second = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    const listener = vi.fn();
    second.subscribe(listener);
    first.add("milk");
    first.add("bread");
    hub.flush();
    expect(second.clashed).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("hears nothing from a closed device, and does not keep its listeners", () => {
    const { a } = pair();
    const listener = vi.fn();
    a.subscribe(listener);
    a.close();
    a.add("milk");
    expect(listener).not.toHaveBeenCalled();
  });
});
