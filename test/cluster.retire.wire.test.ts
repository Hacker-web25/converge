import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { mulberry32 } from "./helpers/prng";
import { throughWire } from "./helpers/wire-cluster";

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

/** A cluster whose devices all count each other, sending as text that is read back with the checks a page makes. */
function counting(ids: readonly string[], seed: number, options = {}) {
  const c = new Cluster(ids, mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, ...options });
  const wire = throughWire(c);
  c.found(ids[0] as string);
  for (const id of ids.slice(1)) c.peer(ids[0] as string).admit(id);
  for (let waited = 0; waited < 20_000 && c.peers.some((peer) => !peer.isMember()); waited += 20) c.run(20);
  return { c, wire };
}

describe("retiring a device, through the wire format", () => {
  it("does the same as in memory: the item stays gone when the retired device comes back, and every message was read back", () => {
    const { c, wire } = counting(["phone", "laptop", "tablet"], 1, { peer: { maxCleared: 0 } });
    const milk = c.peer("phone").add("milk");
    c.run(3_000);
    c.network.partition([["phone", "laptop"], ["tablet"]]);
    c.peer("phone").remove(milk);
    c.run(3_000);
    expect(c.clearOnRosters()).toBe(0);
    c.retire("laptop", "tablet");
    c.run(3_000);
    expect(c.clearOnRosters()).toBe(2);
    c.network.heal();
    c.run(10_000);
    expect(texts(c, "phone")).toEqual([]);
    expect(texts(c, "laptop")).toEqual([]);
    expect(texts(c, "tablet")).toEqual(["milk"]);
    expect(c.peer("tablet").isRetired()).toBe(true);
    expect(wire.refused).toBe(0);
    expect(wire.sent).toBeGreaterThan(0);
  });

  it("sends the retired devices on the roster message, and only when there are some", () => {
    const { c } = counting(["a", "b", "c"], 2);
    const seen: string[] = [];
    const deliver = c.network.send.bind(c.network);
    c.network.send = (from, to, message) => {
      if (message.kind === "roster") seen.push(message.retired === undefined ? "none" : [...message.retired].sort().join(","));
      deliver(from, to, message);
    };
    c.run(2_000);
    expect(seen.every((entry) => entry === "none")).toBe(true);
    c.retire("a", "c");
    c.run(2_000);
    expect(seen.at(-1)).toBe("c");
    expect(seen.filter((entry) => entry === "c").length).toBeGreaterThan(0);
  });

  it("agrees on both retirements when two devices retire different devices at the same time, cut off from each other", () => {
    const { c, wire } = counting(["a", "b", "c", "d"], 3);
    c.network.partition([["a", "b"], ["c", "d"]]);
    c.retire("a", "d");
    c.retire("c", "b");
    c.run(1_000);
    expect(c.peer("a").retiredDevices()).toEqual(["d"]);
    expect(c.peer("c").retiredDevices()).toEqual(["b"]);
    c.network.heal();
    c.run(5_000);
    for (const id of ["a", "b", "c", "d"]) expect(c.peer(id).retiredDevices(), id).toEqual(["b", "d"]);
    for (const id of ["a", "c"]) expect(c.peer(id).members(), id).toEqual(["a", "c"]);
    expect(c.peer("b").isRetired() && c.peer("d").isRetired()).toBe(true);
    expect(c.peer("a").rosterDigest()).toBe(c.peer("c").rosterDigest());
    expect(wire.refused).toBe(0);
  });

  it("carries on with the two that count: what one writes reaches the other, and neither gets what a retired device writes", () => {
    const { c } = counting(["a", "b", "c", "d"], 4);
    c.retire("a", "d");
    c.retire("a", "c");
    c.run(3_000);
    c.peer("a").add("milk");
    c.peer("d").add("ghost");
    c.run(5_000);
    expect(texts(c, "b")).toEqual(["milk"]);
    expect(texts(c, "a")).toEqual(["milk"]);
    expect(texts(c, "d")).toEqual(["ghost"]);
    expect(texts(c, "c")).toEqual([]);
  });
});
