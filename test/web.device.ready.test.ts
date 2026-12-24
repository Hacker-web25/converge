import { describe, expect, it } from "vitest";
import { Device } from "../src/web/device";
import { CombinedLink, MemoryHub, type Link } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;

/** A link that can say it is ready when the test says so, on top of a link of a hub. */
function readyable(inner: Link): Link & { becomeReady(): void; readonly listeners: number } {
  const handlers = new Set<() => void>();
  return {
    send: (text) => inner.send(text),
    listen: (handler) => inner.listen(handler),
    close: () => inner.close(),
    listenReady: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    becomeReady: () => handlers.forEach((handler) => handler()),
    get listeners() {
      return handlers.size;
    },
  };
}

function open(id: string, link: Link): Device {
  return new Device({ id, storage: new FakeStorage(), link, now: () => T0 });
}

describe("a device and a link that says it is ready", () => {
  it("greets each time the link says so", () => {
    const hub = new MemoryHub();
    const link = readyable(hub.link());
    open("phone", link);
    open("laptop", hub.link());
    expect(hub.pending).toBe(0);
    link.becomeReady();
    expect(hub.pending).toBe(1);
    hub.flush();
    link.becomeReady();
    expect(hub.pending).toBe(1);
  });

  it("catches up after being cut off: what the other devices did meanwhile arrives with the greeting", () => {
    const hub = new MemoryHub();
    const phoneLink = readyable(hub.link());
    const phone = open("phone", phoneLink);
    const laptop = open("laptop", hub.link());
    laptop.add("milk");
    // the laptop's greeting is lost: the phone was cut off
    hub.drop(0);
    hub.flush();
    expect(phone.items()).toEqual([]);
    phoneLink.becomeReady();
    hub.flush();
    expect(phone.items().map((item) => item.text)).toEqual(["milk"]);
  });

  it("does not greet once closed, and stops listening for the link", () => {
    const hub = new MemoryHub();
    const link = readyable(hub.link());
    const device = open("phone", link);
    expect(link.listeners).toBe(1);
    device.close();
    expect(link.listeners).toBe(0);
    link.becomeReady();
    expect(hub.pending).toBe(0);
  });

  it("works with a link that never says it is ready", () => {
    const hub = new MemoryHub();
    const phone = open("phone", hub.link());
    const laptop = open("laptop", hub.link());
    phone.add("milk");
    hub.flush();
    expect(laptop.items().map((item) => item.text)).toEqual(["milk"]);
  });
});

describe("CombinedLink", () => {
  it("sends on every link and hears from every link", () => {
    const first = new MemoryHub();
    const second = new MemoryHub();
    const combined = new CombinedLink([first.link(), second.link()]);
    const onFirst = first.link();
    const onSecond = second.link();
    const heard: string[] = [];
    onFirst.listen((text) => heard.push(`first:${text}`));
    onSecond.listen((text) => heard.push(`second:${text}`));
    combined.send("out");
    first.flush();
    second.flush();
    expect(heard.sort()).toEqual(["first:out", "second:out"]);
    const received: string[] = [];
    combined.listen((text) => received.push(text));
    onFirst.send("a");
    onSecond.send("b");
    first.flush();
    second.flush();
    expect(received.sort()).toEqual(["a", "b"]);
  });

  it("stops hearing on all links when the handler is removed", () => {
    const first = new MemoryHub();
    const second = new MemoryHub();
    const combined = new CombinedLink([first.link(), second.link()]);
    const heard: string[] = [];
    const stop = combined.listen((text) => heard.push(text));
    stop();
    first.link().send("x");
    second.link().send("y");
    first.flush();
    second.flush();
    expect(heard).toEqual([]);
  });

  it("is ready when any of its links that can say so is ready, and only those", () => {
    const hub = new MemoryHub();
    const a = readyable(hub.link());
    const b = readyable(hub.link());
    const combined = new CombinedLink([a, hub.link(), b]);
    let ready = 0;
    const stop = combined.listenReady(() => (ready += 1));
    a.becomeReady();
    b.becomeReady();
    expect(ready).toBe(2);
    stop();
    a.becomeReady();
    expect(ready).toBe(2);
  });

  it("closes every link", () => {
    const hub = new MemoryHub();
    const a = hub.link();
    const b = hub.link();
    const combined = new CombinedLink([a, b]);
    combined.close();
    expect(() => a.send("x")).toThrow(/closed/);
    expect(() => b.send("x")).toThrow(/closed/);
  });

  it("still sends on the links that work when one is closed, and then reports the failure", () => {
    const hub = new MemoryHub();
    const broken = hub.link();
    const working = hub.link();
    const listener = hub.link();
    const heard: string[] = [];
    listener.listen((text) => heard.push(text));
    const combined = new CombinedLink([broken, working]);
    broken.close();
    expect(() => combined.send("still goes")).toThrow(/closed/);
    hub.flush();
    expect(heard).toEqual(["still goes"]);
  });

  it("throws the first failure when several links fail, after every link has had its turn", () => {
    const sent: string[] = [];
    const failing = (message: string): Link => ({
      send: () => {
        throw new Error(message);
      },
      listen: () => () => undefined,
      close: () => undefined,
    });
    const working: Link = { send: (text) => void sent.push(text), listen: () => () => undefined, close: () => undefined };
    const combined = new CombinedLink([failing("first"), working, failing("second")]);
    expect(() => combined.send("x")).toThrow("first");
    expect(sent).toEqual(["x"]);
  });

  it("lets two devices on two channels at once converge, each text reaching them twice", () => {
    const first = new MemoryHub();
    const second = new MemoryHub();
    const phone = open("phone", new CombinedLink([first.link(), second.link()]));
    const laptop = open("laptop", new CombinedLink([first.link(), second.link()]));
    phone.add("milk");
    laptop.add("bread");
    first.flush();
    second.flush();
    expect(phone.items().map((item) => item.text).sort()).toEqual(["bread", "milk"]);
    expect(laptop.digest()).toBe(phone.digest());
  });
});
