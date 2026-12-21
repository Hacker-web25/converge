import { describe, expect, it } from "vitest";
import { Device } from "../src/web/device";
import { MemoryHub, type Link } from "../src/web/link";
import { encodeMessage } from "../src/web/wire";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32, randomInt } from "./helpers/prng";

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

describe("a device and what reaches it", () => {
  const hello = (from: string, to: string, digest = "0123456789abcd") =>
    encodeMessage({ from, to, message: { kind: "hello", digest } });

  it("throws away text that is not a message, and says why", () => {
    const { hub, get } = room(["phone"]);
    const stranger = hub.link();
    for (const text of ["", "hello", "{", '{"format":"other"}', "[1,2]"]) stranger.send(text);
    hub.flush();
    expect(get("phone").stats.refused).toBe(5);
    expect(get("phone").stats.handled).toBe(0);
    expect(get("phone").stats.lastRefusal).toBe("not an object"); // the reason for the last one, "[1,2]"
  });

  it("leaves a message for another device alone", () => {
    const { hub, get } = room(["phone"]);
    const stranger = hub.link();
    stranger.send(hello("tablet", "laptop"));
    hub.flush();
    expect(get("phone").stats).toMatchObject({ handled: 0, addressedElsewhere: 1, refused: 0 });
  });

  it("handles a message for it, and one for everyone", () => {
    const { hub, get } = room(["phone"]);
    const stranger = hub.link();
    stranger.send(hello("tablet", "phone"));
    stranger.send(hello("tablet", "*"));
    hub.flush();
    expect(get("phone").stats).toMatchObject({ handled: 2, addressedElsewhere: 0 });
  });

  it("does not take a checklist meant for another device", () => {
    const { hub, get } = room(["a", "b", "c"]);
    get("a").add("from a");
    hub.flush();
    // b and c both heard a's greeting and answered it, but each answer was for a alone.
    const { stats } = get("c");
    expect(stats.handled).toBeGreaterThan(0);
    expect(stats.addressedElsewhere).toBeGreaterThan(0);
    expect(texts(get("c"))).toEqual(["from a"]);
  });

  it("survives damaged copies of real messages without a change to what it shows", () => {
    const random = mulberry32(11);
    const { hub, get } = room(["phone"]);
    get("phone").add("milk");
    get("phone").add("bread");
    hub.flush();
    const shown = texts(get("phone"));
    const digest = get("phone").digest();
    const real = [
      encodeMessage({ from: "tablet", to: "phone", message: { kind: "state", state: get("phone").state, reply: true } }),
      hello("tablet", "phone", digest),
    ];
    const stranger = hub.link();
    for (let round = 0; round < 400; round++) {
      const chars = [...real[round % real.length]!];
      for (let n = 1 + randomInt(random, 3); n > 0; n--) {
        const at = randomInt(random, chars.length);
        const how = randomInt(random, 3);
        if (how === 0) chars.splice(at, 1);
        else if (how === 1) chars[at] = String.fromCharCode(32 + randomInt(random, 95));
        else chars.splice(at, 0, String.fromCharCode(32 + randomInt(random, 95)));
      }
      stranger.send(chars.join(""));
    }
    expect(() => hub.flush()).not.toThrow();
    expect(texts(get("phone"))).toEqual(shown);
    expect(get("phone").digest()).toBe(digest);
    const { stats } = get("phone");
    expect(stats.refused).toBeGreaterThan(0);
    expect(stats.handled + stats.refused + stats.addressedElsewhere).toBe(400);
  });
});

describe("a device and the link it was given", () => {
  function spy() {
    const handlers = new Set<(text: string) => void>();
    const log = { closes: 0 };
    const link: Link = {
      send: () => undefined,
      listen: (handler) => {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
      close: () => {
        log.closes++;
      },
    };
    return { link, handlers, log };
  }

  it("listens as soon as it is made", () => {
    const { link, handlers } = spy();
    new Device({ id: "phone", storage: new FakeStorage(), link, now: () => T0 });
    expect(handlers.size).toBe(1);
  });

  it("stops listening and closes the link, once, however often it is closed", () => {
    const { link, handlers, log } = spy();
    const device = new Device({ id: "phone", storage: new FakeStorage(), link, now: () => T0 });
    device.close();
    device.close();
    expect(handlers.size).toBe(0);
    expect(log.closes).toBe(1);
  });

  it("says what it has once after each kind of edit, and not otherwise", () => {
    const hub = new MemoryHub();
    const device = new Device({ id: "phone", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    const sentAfter = (edit: () => void) => {
      const before = hub.stats.sent;
      edit();
      return hub.stats.sent - before;
    };
    let id = "";
    expect(sentAfter(() => (id = device.add("milk")))).toBe(1);
    expect(sentAfter(() => device.setText(id, "oat milk"))).toBe(1);
    expect(sentAfter(() => device.setDone(id, true))).toBe(1);
    expect(sentAfter(() => device.remove(id))).toBe(1);
    expect(sentAfter(() => device.restore(id))).toBe(1);
    expect(sentAfter(() => void device.items())).toBe(0);
    expect(sentAfter(() => device.greet())).toBe(1);
  });
});
