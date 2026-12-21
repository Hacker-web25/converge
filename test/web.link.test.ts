import { describe, expect, it } from "vitest";
import { MemoryHub, type Link } from "../src/web/link";

/** Everything a link has been handed. */
function inbox(link: Link): string[] {
  const got: string[] = [];
  link.listen((text) => got.push(text));
  return got;
}

describe("a memory hub", () => {
  it("hands a text to the other links and not to the sender", () => {
    const hub = new MemoryHub();
    const [a, b, c] = [hub.link(), hub.link(), hub.link()] as const;
    const [atA, atB, atC] = [inbox(a), inbox(b), inbox(c)];
    a.send("hello");
    hub.flush();
    expect(atA).toEqual([]);
    expect(atB).toEqual(["hello"]);
    expect(atC).toEqual(["hello"]);
  });

  it("holds a text until it is flushed", () => {
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    const atB = inbox(b);
    a.send("one");
    a.send("two");
    expect(atB).toEqual([]);
    expect(hub.pending).toBe(2);
    hub.flush();
    expect(atB).toEqual(["one", "two"]);
    expect(hub.pending).toBe(0);
  });

  it("keeps the order in which one link sent", () => {
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    const atB = inbox(b);
    for (const text of ["1", "2", "3", "4"]) a.send(text);
    hub.flush();
    expect(atB).toEqual(["1", "2", "3", "4"]);
  });

  it("hands over what a handler sends in answer, in the same flush", () => {
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    const atA = inbox(a);
    b.listen((text) => {
      if (text === "ping") b.send("pong");
    });
    a.send("ping");
    expect(hub.flush()).toBe(2);
    expect(atA).toEqual(["pong"]);
  });

  it("loses a text sent when nobody else is on the channel", () => {
    const hub = new MemoryHub();
    const a = hub.link();
    a.send("anyone?");
    const b = hub.link();
    const atB = inbox(b);
    hub.flush();
    expect(atB).toEqual([]);
  });

  it("does not hand a text to a link that joined after it was sent", () => {
    // Like a broadcast channel: who hears a message is settled when it is sent.
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    const atB = inbox(b);
    a.send("early");
    const atLate = inbox(hub.link());
    hub.flush();
    expect(atB).toEqual(["early"]);
    expect(atLate).toEqual([]);
  });

  it("calls every handler a link has", () => {
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    const first = inbox(b);
    const second = inbox(b);
    a.send("x");
    hub.flush();
    expect([first, second]).toEqual([["x"], ["x"]]);
  });

  it("stops calling a handler that was stopped", () => {
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    const got: string[] = [];
    const stop = b.listen((text) => got.push(text));
    a.send("one");
    hub.flush();
    stop();
    a.send("two");
    hub.flush();
    expect(got).toEqual(["one"]);
  });

  it("stops handing over to a link that closed", () => {
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    const atB = inbox(b);
    a.send("one");
    b.close();
    hub.flush();
    expect(atB).toEqual([]);
  });

  it("refuses a send from a link that closed", () => {
    const hub = new MemoryHub();
    const a = hub.link();
    a.close();
    expect(() => a.send("x")).toThrow(/closed/);
  });

  it("counts the handovers it makes", () => {
    const hub = new MemoryHub();
    const links = [hub.link(), hub.link(), hub.link(), hub.link()];
    for (const link of links) inbox(link);
    links[0]!.send("x");
    expect(hub.flush()).toBe(3);
    expect(hub.flush()).toBe(0);
  });

  it("gives up on devices that answer each other for ever", () => {
    const hub = new MemoryHub();
    const [a, b] = [hub.link(), hub.link()] as const;
    a.listen(() => a.send("again"));
    b.listen(() => b.send("again"));
    a.send("start");
    expect(() => hub.flush(50)).toThrow(/still delivering after 50/);
  });
});
