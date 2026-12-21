import { describe, expect, it, vi } from "vitest";
import { Device } from "../src/web/device";
import { MemoryHub } from "../src/web/link";
import { encodeMessage } from "../src/web/wire";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;

function twins(onClash?: () => void) {
  const hub = new MemoryHub();
  const first = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0, onClash });
  const second = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
  return { hub, first, second };
}

const texts = (d: Device) => d.items().map((item) => item.text);

describe("two devices with one name", () => {
  it("notice, because each hears a message with its own name on it", () => {
    const { hub, first, second } = twins();
    first.add("milk");
    hub.flush();
    expect(second.clashed).toBe(true);
    expect(second.stats.clashes).toBe(1);
    expect(first.clashed).toBe(false); // it has heard nothing from the other yet
  });

  it("do not take each other's changes for their own", () => {
    const { hub, first, second } = twins();
    first.add("milk");
    hub.flush();
    expect(texts(second)).toEqual([]);
  });

  it("call onClash once, however many messages follow", () => {
    const onClash = vi.fn();
    const { hub, first, second } = twins(onClash);
    second.add("bread");
    second.add("eggs");
    second.add("rice");
    hub.flush();
    expect(onClash).toHaveBeenCalledTimes(1);
    expect(first.stats.clashes).toBe(3);
  });

  it("stop sending once one has noticed", () => {
    const { hub, first, second } = twins();
    first.add("milk");
    hub.flush();
    const sent = hub.stats.sent;
    second.greet();
    second.add("bread");
    hub.flush();
    expect(hub.stats.sent).toBe(sent);
    expect(texts(second)).toEqual(["bread"]); // still edits and keeps its own
  });

  it("still agree with a device that has a name of its own", () => {
    const hub = new MemoryHub();
    const other = new Device({ id: "laptop", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    const mine = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    other.add("milk");
    hub.flush();
    expect(texts(mine)).toEqual(["milk"]);
    expect(mine.clashed).toBe(false);
  });

  it("see a clash even in a message meant for somebody else", () => {
    const hub = new MemoryHub();
    const tab = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    hub.link().send(encodeMessage({ from: "tab", to: "laptop", message: { kind: "hello", digest: "0123456789abcd" } }));
    hub.flush();
    expect(tab.clashed).toBe(true);
  });

  it("do not clash with a device that has closed", () => {
    const hub = new MemoryHub();
    const old = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    old.add("milk");
    hub.flush();
    old.close();
    const reopened = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    reopened.add("bread");
    hub.flush();
    expect(reopened.clashed).toBe(false);
  });

  it("ignore every other message after a clash", () => {
    const hub = new MemoryHub();
    const tab = new Device({ id: "tab", storage: new FakeStorage(), link: hub.link(), now: () => T0 });
    const stranger = hub.link();
    const hello = (from: string) => encodeMessage({ from, to: "*", message: { kind: "hello", digest: "0123456789abcd" } });
    stranger.send(hello("tab"));
    stranger.send(hello("laptop"));
    hub.flush();
    expect(tab.clashed).toBe(true);
    expect(tab.stats.handled).toBe(0);
    expect(tab.stats.clashes).toBe(1);
  });
});
