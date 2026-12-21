import { afterEach, describe, expect, it } from "vitest";
import { BroadcastLink, type ChannelLike } from "../src/web/link";

type Listener = (event: { readonly data: unknown }) => void;

/** A channel that records what happens to it, and lets a test deliver by hand. */
class FakeChannel implements ChannelLike {
  readonly posted: unknown[] = [];
  readonly listeners = new Set<Listener>();
  closed = false;

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  addEventListener(_type: "message", listener: Listener): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "message", listener: Listener): void {
    this.listeners.delete(listener);
  }

  close(): void {
    this.closed = true;
  }

  deliver(data: unknown): void {
    for (const listener of [...this.listeners]) listener({ data });
  }
}

describe("a broadcast link", () => {
  it("posts the text it is given", () => {
    const channel = new FakeChannel();
    new BroadcastLink(channel).send("hello");
    expect(channel.posted).toEqual(["hello"]);
  });

  it("hands what arrives to its handlers", () => {
    const channel = new FakeChannel();
    const got: string[] = [];
    new BroadcastLink(channel).listen((text) => got.push(text));
    channel.deliver("one");
    channel.deliver("two");
    expect(got).toEqual(["one", "two"]);
  });

  it("ignores what is not text", () => {
    const channel = new FakeChannel();
    const got: string[] = [];
    new BroadcastLink(channel).listen((text) => got.push(text));
    for (const data of [{ kind: "hello" }, 7, null, undefined, ["x"], new Uint8Array(2)]) channel.deliver(data);
    channel.deliver("text");
    expect(got).toEqual(["text"]);
  });

  it("stops calling a handler that was stopped, and only that one", () => {
    const channel = new FakeChannel();
    const link = new BroadcastLink(channel);
    const first: string[] = [];
    const second: string[] = [];
    const stop = link.listen((text) => first.push(text));
    link.listen((text) => second.push(text));
    stop();
    channel.deliver("x");
    expect([first, second]).toEqual([[], ["x"]]);
  });

  it("closes the channel, once", () => {
    const channel = new FakeChannel();
    let closes = 0;
    channel.close = () => {
      closes++;
    };
    const link = new BroadcastLink(channel);
    link.close();
    link.close();
    expect(closes).toBe(1);
  });

  it("refuses to send once it is closed", () => {
    const channel = new FakeChannel();
    const link = new BroadcastLink(channel);
    link.close();
    expect(() => link.send("x")).toThrow(/closed/);
    expect(channel.posted).toEqual([]);
  });
});

describe("a broadcast link over a real BroadcastChannel", () => {
  const open: BroadcastLink[] = [];
  let counter = 0;

  /** Links on one fresh channel name, so tests do not hear each other. */
  function links(count: number): BroadcastLink[] {
    const name = `converge-test-${process.pid}-${counter++}`;
    const made = Array.from({ length: count }, () => new BroadcastLink(new BroadcastChannel(name)));
    open.push(...made);
    return made;
  }

  /** The next `count` texts a link is handed, as a promise: delivery is not immediate. */
  function next(link: BroadcastLink, count = 1): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const got: string[] = [];
      const timer = setTimeout(() => reject(new Error(`only ${got.length} of ${count} arrived`)), 2_000);
      const stop = link.listen((text) => {
        got.push(text);
        if (got.length === count) {
          clearTimeout(timer);
          stop();
          resolve(got);
        }
      });
    });
  }

  afterEach(() => {
    for (const link of open.splice(0)) link.close();
  });

  it("carries text to the other end", async () => {
    const [a, b] = links(2) as [BroadcastLink, BroadcastLink];
    const arriving = next(b);
    a.send("over the channel");
    expect(await arriving).toEqual(["over the channel"]);
  });

  it("carries it to every other end and not back to the sender", async () => {
    const [a, b, c] = links(3) as [BroadcastLink, BroadcastLink, BroadcastLink];
    const heardByA: string[] = [];
    a.listen((text) => heardByA.push(text));
    const [atB, atC] = [next(b), next(c)];
    a.send("to all");
    expect(await Promise.all([atB, atC])).toEqual([["to all"], ["to all"]]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(heardByA).toEqual([]);
  });

  it("keeps the order of what one end sends", async () => {
    const [a, b] = links(2) as [BroadcastLink, BroadcastLink];
    const arriving = next(b, 20);
    const sent = Array.from({ length: 20 }, (_, i) => `message ${i}`);
    for (const text of sent) a.send(text);
    expect(await arriving).toEqual(sent);
  });

  it("keeps text that is not plain ASCII intact", async () => {
    const [a, b] = links(2) as [BroadcastLink, BroadcastLink];
    const arriving = next(b);
    a.send("दूध, आटा and 🍞");
    expect(await arriving).toEqual(["दूध, आटा and 🍞"]);
  });

  it("does not carry text between channels with different names", async () => {
    const [a] = links(1) as [BroadcastLink];
    const [b] = links(1) as [BroadcastLink];
    const heard: string[] = [];
    b.listen((text) => heard.push(text));
    a.send("elsewhere");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(heard).toEqual([]);
  });
});
