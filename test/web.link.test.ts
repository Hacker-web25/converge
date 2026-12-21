import { describe, expect, it } from "vitest";
import { MemoryHub, type Link } from "../src/web/link";
import { mulberry32 } from "./helpers/prng";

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

describe("a memory hub that is not reliable", () => {
  /** Two links on a hub; whatever the second one is handed. */
  function pair(options = {}) {
    const hub = new MemoryHub({ random: mulberry32(7), ...options });
    const [a, b] = [hub.link(), hub.link()] as const;
    return { hub, a, atB: inbox(b) };
  }

  it("is reliable unless it is told otherwise", () => {
    const { hub, a, atB } = pair();
    for (let i = 0; i < 50; i++) a.send(String(i));
    hub.flush();
    expect(atB).toEqual(Array.from({ length: 50 }, (_, i) => String(i)));
    expect(hub.stats).toEqual({ sent: 50, delivered: 50, lost: 0, duplicated: 0 });
  });

  it("loses everything when the chance of loss is 1", () => {
    const { hub, a, atB } = pair({ loss: 1 });
    for (let i = 0; i < 10; i++) a.send(String(i));
    hub.flush();
    expect(atB).toEqual([]);
    expect(hub.stats.lost).toBe(10);
  });

  it("loses some, and only some, when the chance is in between", () => {
    const { hub, a, atB } = pair({ loss: 0.5 });
    for (let i = 0; i < 200; i++) a.send(String(i));
    hub.flush();
    expect(atB.length).toBeGreaterThan(60);
    expect(atB.length).toBeLessThan(140);
    expect(atB.length + hub.stats.lost).toBe(200);
  });

  it("hands over everything twice when the chance of a repeat is 1", () => {
    const { hub, a, atB } = pair({ duplicate: 1 });
    a.send("x");
    a.send("y");
    hub.flush();
    expect(atB).toEqual(["x", "x", "y", "y"]);
    expect(hub.stats.duplicated).toBe(2);
  });

  it("hands over the same texts in another order when it reorders", () => {
    const { hub, a, atB } = pair({ reorder: true });
    const sent = Array.from({ length: 30 }, (_, i) => String(i));
    for (const text of sent) a.send(text);
    hub.flush();
    expect(atB).not.toEqual(sent);
    expect([...atB].sort()).toEqual([...sent].sort());
  });

  it("gives the same result for the same seed, and another for another", () => {
    const run = (seed: number) => {
      const hub = new MemoryHub({ random: mulberry32(seed), loss: 0.3, duplicate: 0.3, reorder: true });
      const [a, b] = [hub.link(), hub.link()] as const;
      const got = inbox(b);
      for (let i = 0; i < 40; i++) a.send(String(i));
      hub.flush();
      return got.join(",");
    };
    expect(run(1)).toBe(run(1));
    expect(run(1)).not.toBe(run(2));
  });

  it("hands over one text at a time with step", () => {
    const { hub, a, atB } = pair();
    a.send("one");
    a.send("two");
    expect(hub.step()).toBe(1);
    expect(atB).toEqual(["one"]);
    expect(hub.step()).toBe(1);
    expect(hub.step()).toBe(0);
    expect(atB).toEqual(["one", "two"]);
  });

  it("forgets a waiting text with drop", () => {
    const { hub, a, atB } = pair();
    for (const text of ["one", "two", "three"]) a.send(text);
    hub.drop(1);
    hub.flush();
    expect(atB).toEqual(["one", "three"]);
    expect(hub.stats.lost).toBe(1);
  });

  it("refuses to drop a text that is not waiting", () => {
    const { hub, a } = pair();
    a.send("one");
    for (const index of [-1, 1, 0.5, Number.NaN]) {
      expect(() => hub.drop(index), String(index)).toThrow(/no waiting text/);
    }
  });

  it("refuses a chance outside 0 to 1", () => {
    for (const loss of [-0.1, 1.1, Number.NaN]) {
      expect(() => new MemoryHub({ loss }), String(loss)).toThrow(/loss must be between 0 and 1/);
    }
    expect(() => new MemoryHub({ duplicate: 2 })).toThrow(/duplicate must be between 0 and 1/);
  });

  it("does not use up its random numbers when it is reliable", () => {
    let used = 0;
    const hub = new MemoryHub({ random: () => (used++, 0.5) });
    const [a, b] = [hub.link(), hub.link()] as const;
    inbox(b);
    a.send("x");
    hub.flush();
    expect(used).toBe(0);
  });
});

describe("a memory hub and a link that has closed", () => {
  it("does not count a text as lost for a link that has closed", () => {
    const hub = new MemoryHub({ loss: 1 });
    const sender = hub.link();
    hub.link();
    const leaves = hub.link();
    sender.send("x");
    leaves.close();
    hub.flush();
    expect(hub.stats.lost).toBe(1); // only the link that was still there
  });

  it("does not draw its chances for a link that has closed", () => {
    let draws = 0;
    const hub = new MemoryHub({
      loss: 0.5,
      duplicate: 0.5,
      random: () => {
        draws++;
        return 0.99;
      },
    });
    const sender = hub.link();
    hub.link();
    const leaves = hub.link();
    sender.send("x");
    leaves.close();
    hub.flush();
    expect(draws).toBe(2); // one for loss and one for a repeat, for the one link still there
  });
});

describe("a memory hub that reorders", () => {
  it("hands over the waiting text that its random number points at", () => {
    const hub = new MemoryHub({ reorder: true, random: () => 0.5 });
    const sender = hub.link();
    const got: string[] = [];
    hub.link().listen((text) => got.push(text));
    for (const text of ["w", "x", "y", "z"]) sender.send(text);
    hub.step(); // floor(0.5 * 4) = 2
    hub.step(); // w x z waiting: floor(0.5 * 3) = 1
    hub.step(); // w z waiting: floor(0.5 * 2) = 1
    expect(got).toEqual(["y", "x", "z"]);
  });
});
