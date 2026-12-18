import { describe, expect, it } from "vitest";
import { SimNetwork } from "../src/network";
import { mulberry32 } from "./helpers/prng";

/** A network with nodes a, b and c that record what they receive. */
function setup() {
  const network = new SimNetwork<string>(mulberry32(1));
  const received: Record<string, string[]> = { a: [], b: [], c: [] };
  for (const id of ["a", "b", "c"]) {
    network.register(id, (from, message) => received[id]?.push(`${from}:${message}`));
  }
  return { network, received };
}

describe("SimNetwork basics", () => {
  it("starts at time 0 with nothing in flight", () => {
    const { network } = setup();
    expect(network.now).toBe(0);
    expect(network.pending).toBe(0);
  });

  it("delivers a message to its destination, tagged with the sender", () => {
    const { network, received } = setup();
    network.send("a", "b", "hello");
    network.advance(1);
    expect(received.b).toEqual(["a:hello"]);
    expect(received.a).toEqual([]);
    expect(received.c).toEqual([]);
  });

  it("does not deliver before the delay has passed", () => {
    const { network, received } = setup();
    network.send("a", "b", "hello");
    expect(network.advance(0)).toBe(0);
    expect(received.b).toEqual([]);
    expect(network.pending).toBe(1);
    expect(network.advance(1)).toBe(1);
    expect(network.pending).toBe(0);
  });

  it("moves the clock forward by exactly the amount asked", () => {
    const { network } = setup();
    network.advance(250);
    expect(network.now).toBe(250);
    network.advance(50);
    expect(network.now).toBe(300);
  });

  it("delivers messages sent together in the order they were sent", () => {
    const { network, received } = setup();
    for (const word of ["one", "two", "three", "four"]) network.send("a", "b", word);
    network.advance(1);
    expect(received.b).toEqual(["a:one", "a:two", "a:three", "a:four"]);
  });

  it("lets a handler reply, and delivers the reply later", () => {
    const network = new SimNetwork<string>(mulberry32(1));
    const log: string[] = [];
    network.register("a", (from, message) => log.push(`a got ${message} from ${from}`));
    network.register("b", (from, message) => {
      log.push(`b got ${message} from ${from}`);
      network.send("b", "a", "pong");
    });
    network.send("a", "b", "ping");
    network.advance(1);
    expect(log).toEqual(["b got ping from a"]);
    network.advance(1);
    expect(log).toEqual(["b got ping from a", "a got pong from b"]);
  });

  it("delivers a whole ping-pong exchange inside one long advance", () => {
    const network = new SimNetwork<number>(mulberry32(1));
    const seen: number[] = [];
    network.register("a", (_from, n) => {
      seen.push(n);
      if (n < 5) network.send("a", "b", n + 1);
    });
    network.register("b", (_from, n) => {
      seen.push(n);
      if (n < 5) network.send("b", "a", n + 1);
    });
    network.send("a", "b", 0);
    network.advance(100);
    expect(seen).toEqual([0, 1, 2, 3, 4, 5]);
    expect(network.now).toBe(100);
  });

  it("refuses to send to or from a node that is not registered", () => {
    const { network } = setup();
    expect(() => network.send("a", "ghost", "x")).toThrow("unknown node: ghost");
    expect(() => network.send("ghost", "a", "x")).toThrow("unknown node: ghost");
  });

  it("refuses to register the same node twice", () => {
    const { network } = setup();
    expect(() => network.register("a", () => {})).toThrow("node already registered: a");
  });

  it("refuses a negative or fractional advance", () => {
    const { network } = setup();
    expect(() => network.advance(-1)).toThrow(RangeError);
    expect(() => network.advance(1.5)).toThrow(RangeError);
  });
});
