import { describe, expect, it } from "vitest";
import { Device } from "../src/web/device";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;

/** A hub and the devices on it. Each device has storage of its own, as a tab would. */
function room(names: string[], now = () => T0) {
  const hub = new MemoryHub();
  const devices = new Map<string, Device>();
  const storages = new Map<string, FakeStorage>();
  const join = (name: string) => {
    const storage = storages.get(name) ?? new FakeStorage();
    storages.set(name, storage);
    const device = new Device({ id: name, storage, link: hub.link(), now });
    devices.set(name, device);
    return device;
  };
  for (const name of names) join(name);
  const get = (name: string) => devices.get(name)!;
  return { hub, get, join, storages };
}

const texts = (d: Device) => d.items().map((item) => item.text);

describe("two devices on one channel", () => {
  it("show an item that was added on the other, once the messages arrive", () => {
    const { hub, get } = room(["phone", "laptop"]);
    get("phone").add("milk");
    expect(texts(get("laptop"))).toEqual([]);
    hub.flush();
    expect(texts(get("laptop"))).toEqual(["milk"]);
  });

  it("agree after both edited while the messages were held back", () => {
    const { hub, get } = room(["phone", "laptop"]);
    get("phone").add("milk");
    get("laptop").add("bread");
    expect(get("phone").digest()).not.toBe(get("laptop").digest());
    hub.flush();
    expect(get("phone").digest()).toBe(get("laptop").digest());
    expect(texts(get("phone")).sort()).toEqual(["bread", "milk"]);
  });

  it("carry every kind of edit across", () => {
    const { hub, get } = room(["phone", "laptop"]);
    const milk = get("phone").add("milk");
    const bread = get("phone").add("bread");
    hub.flush();
    get("laptop").setText(milk, "oat milk");
    get("laptop").setDone(bread, true);
    hub.flush();
    expect(get("phone").items().map((i) => [i.text, i.done])).toEqual([["oat milk", false], ["bread", true]]);
    get("phone").remove(bread);
    hub.flush();
    expect(texts(get("laptop"))).toEqual(["oat milk"]);
    get("laptop").restore(bread);
    hub.flush();
    expect(texts(get("phone"))).toEqual(["oat milk", "bread"]);
  });

  it("let the later edit of the same text win on both", () => {
    let clock = T0;
    const hub = new MemoryHub();
    const phone = new Device({ id: "phone", storage: new FakeStorage(), link: hub.link(), now: () => clock });
    const laptop = new Device({ id: "laptop", storage: new FakeStorage(), link: hub.link(), now: () => clock });
    const milk = phone.add("milk");
    hub.flush();
    clock += 1_000;
    phone.setText(milk, "soy milk");
    clock += 1_000;
    laptop.setText(milk, "oat milk");
    hub.flush();
    expect(texts(phone)).toEqual(["oat milk"]);
    expect(texts(laptop)).toEqual(["oat milk"]);
  });

  it("send only short greetings when they already agree", () => {
    const { hub, get } = room(["phone", "laptop"]);
    get("phone").add("milk");
    hub.flush();
    const before = hub.stats.sent;
    get("phone").greet();
    hub.flush();
    expect(hub.stats.sent - before).toBe(1);
  });
});

describe("a device that joins later", () => {
  it("gets the list when it greets", () => {
    const { hub, get, join } = room(["phone"]);
    get("phone").add("milk");
    get("phone").add("bread");
    hub.flush();
    const laptop = join("laptop");
    laptop.greet();
    hub.flush();
    expect(texts(laptop)).toEqual(["milk", "bread"]);
  });

  it("hands over what it had, as well as getting what the others have", () => {
    const { hub, get, join } = room(["phone"]);
    get("phone").add("milk");
    hub.flush();
    const laptop = join("laptop");
    laptop.add("bread"); // made before it has seen anything
    hub.flush();
    expect(texts(get("phone")).sort()).toEqual(["bread", "milk"]);
    expect(texts(laptop).sort()).toEqual(["bread", "milk"]);
  });
});

describe("three devices on one channel", () => {
  it("all end up with everything every one of them added", () => {
    const { hub, get } = room(["a", "b", "c"]);
    get("a").add("from a");
    get("b").add("from b");
    get("c").add("from c");
    hub.flush();
    for (const name of ["a", "b", "c"]) expect(texts(get(name)).sort(), name).toEqual(["from a", "from b", "from c"]);
    expect(new Set(["a", "b", "c"].map((name) => get(name).digest())).size).toBe(1);
  });
});

describe("a closed device", () => {
  it("neither sends nor hears", () => {
    const { hub, get } = room(["phone", "laptop"]);
    get("laptop").close();
    get("phone").add("milk");
    hub.flush();
    expect(texts(get("laptop"))).toEqual([]);
    get("laptop").add("bread");
    hub.flush();
    expect(texts(get("phone"))).toEqual(["milk"]);
  });

  it("can still be read, and edited, and saves", () => {
    const { get, storages } = room(["phone"]);
    const phone = get("phone");
    phone.close();
    phone.add("milk");
    expect(texts(phone)).toEqual(["milk"]);
    const again = new Device({ id: "phone", storage: storages.get("phone")!, link: new MemoryHub().link() });
    expect(texts(again)).toEqual(["milk"]);
  });

  it("can be closed twice", () => {
    const { get } = room(["phone"]);
    get("phone").close();
    expect(() => get("phone").close()).not.toThrow();
  });
});
