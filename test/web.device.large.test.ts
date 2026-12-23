import { describe, expect, it } from "vitest";
import { Device } from "../src/web/device";
import { MemoryHub, type Link } from "../src/web/link";
import { decodeMessage, encodeMessage, MAX_MESSAGE_LENGTH } from "../src/web/wire";
import { FakeStorage } from "./helpers/fake-storage";
import { listOf } from "./helpers/lists";

const T0 = 1_700_000_000_000;

/** A link that keeps every text it sends. */
function recording(link: Link, texts: string[]): Link {
  return {
    send: (text) => {
      texts.push(text);
      link.send(text);
    },
    listen: (handler) => link.listen(handler),
    close: () => link.close(),
  };
}

function kindsOf(texts: readonly string[]): string[] {
  return texts.map((text) => {
    const read = decodeMessage(text);
    return read.ok ? read.envelope.message.kind : "refused";
  });
}

describe("a device's peer settings", () => {
  it("reach the peer: with a limit of 0 even a short list is compared group by group, by both devices", () => {
    const hub = new MemoryHub();
    const sent: string[] = [];
    const settings = { wholeStateUpTo: 0 };
    const phone = new Device({ id: "phone", storage: new FakeStorage(), link: recording(hub.link(), sent), now: () => T0, peer: settings });
    const laptop = new Device({ id: "laptop", storage: new FakeStorage(), link: recording(hub.link(), sent), now: () => T0, peer: settings });
    laptop.add("eggs");
    hub.flush();
    phone.add("milk");
    hub.flush();
    expect(kindsOf(sent)).toContain("summary");
    expect(phone.digest()).toBe(laptop.digest());
  });

  it("leave a short list to be sent whole when they are not given", () => {
    const hub = new MemoryHub();
    const sent: string[] = [];
    const phone = new Device({ id: "phone", storage: new FakeStorage(), link: recording(hub.link(), sent), now: () => T0 });
    const laptop = new Device({ id: "laptop", storage: new FakeStorage(), link: recording(hub.link(), sent), now: () => T0 });
    laptop.add("eggs");
    hub.flush();
    phone.add("milk");
    hub.flush();
    expect(kindsOf(sent)).not.toContain("summary");
    expect(phone.digest()).toBe(laptop.digest());
  });

  it("are checked when the device is made", () => {
    const make = (peer: { pieceSize: number }) => new Device({ id: "a", storage: new FakeStorage(), link: new MemoryHub().link(), peer });
    expect(() => make({ pieceSize: 0 })).toThrow(RangeError);
    expect(() => make({ pieceSize: 10 })).not.toThrow();
  });
});

describe("a device with a long list", () => {
  const count = 3_000;

  function pair() {
    const hub = new MemoryHub();
    const laptopSent: string[] = [];
    const phoneSent: string[] = [];
    const laptop = new Device({
      id: "laptop",
      storage: new FakeStorage(),
      link: recording(hub.link(), laptopSent),
      now: () => T0,
      initial: listOf(count, "old").state,
    });
    const phone = new Device({ id: "phone", storage: new FakeStorage(), link: recording(hub.link(), phoneSent), now: () => T0 });
    return { hub, laptop, phone, laptopSent, phoneSent };
  }

  it("is brought to a tab that opens with nothing, in messages that each fit the channel", () => {
    const { hub, laptop, phone, laptopSent, phoneSent } = pair();
    phone.greet();
    hub.flush();
    expect(phone.items()).toHaveLength(count);
    expect(phone.digest()).toBe(laptop.digest());
    expect(phone.stats.refused + laptop.stats.refused).toBe(0);
    const longest = Math.max(...[...laptopSent, ...phoneSent].map((text) => text.length));
    expect(longest).toBeLessThan(MAX_MESSAGE_LENGTH / 10);
  });

  it("costs a small part of the list to bring one new item to the other tab", () => {
    const { hub, laptop, phone, laptopSent, phoneSent } = pair();
    phone.greet();
    hub.flush();
    laptopSent.length = 0;
    phoneSent.length = 0;
    laptop.add("one more");
    hub.flush();
    expect(phone.items()).toHaveLength(count + 1);
    expect(phone.digest()).toBe(laptop.digest());
    const spent = [...laptopSent, ...phoneSent].reduce((sum, text) => sum + text.length, 0);
    const whole = encodeMessage({ from: "laptop", to: "phone", message: { kind: "state", state: laptop.state, reply: false } }).length;
    expect(spent * 20).toBeLessThan(whole);
  });

  it("sends only a greeting when nothing has changed", () => {
    const { hub, laptop, phone, laptopSent, phoneSent } = pair();
    phone.greet();
    hub.flush();
    laptopSent.length = 0;
    phoneSent.length = 0;
    laptop.greet();
    hub.flush();
    expect(kindsOf(laptopSent)).toEqual(["hello"]);
    expect(kindsOf(phoneSent)).toEqual([]);
  });
});
