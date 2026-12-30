import { describe, expect, it } from "vitest";
import { Cluster, MemoryStore, type ClusterOptions, type Store } from "../src/index";
import { mulberry32 } from "./helpers/prng";

function cluster(ids: readonly string[], seed: number, options: ClusterOptions = {}): Cluster {
  return new Cluster(ids, mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, ...options });
}

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

/** Let time pass until the device has been told that it is on the roster, which it has to be before it can admit anyone. */
function untilMember(c: Cluster, id: string, limitMs = 20_000): void {
  for (let elapsed = 0; elapsed < limitMs && !c.peer(id).isMember(); elapsed += 20) c.run(20);
  expect(c.peer(id).isMember(), `${id} was told it is on the roster`).toBe(true);
}

describe("Cluster.found and Cluster.join", () => {
  it("make a roster of one, and then a roster that every device that joined holds", () => {
    const c = cluster(["a"], 1);
    c.found("a");
    c.join("b", "a");
    untilMember(c, "b");
    c.join("c", "b");
    c.run(2_000);
    for (const id of ["a", "b", "c"]) expect(c.peer(id).members()).toEqual(["a", "b", "c"]);
    expect(new Set(c.peers.map((peer) => peer.rosterDigest())).size).toBe(1);
  });

  it("give the device that joined the list the others hold, and carry what it adds to them", () => {
    const c = cluster(["a", "b"], 2);
    c.found("a");
    c.peer("a").admit("b");
    c.peer("a").add("milk");
    c.run(1_000);
    c.join("c", "a");
    c.run(2_000);
    expect(texts(c, "c")).toEqual(["milk"]);
    c.peer("c").add("eggs");
    c.run(2_000);
    expect(texts(c, "a").sort()).toEqual(["eggs", "milk"]);
    expect(c.converged()).toBe(true);
  });

  it("leave a device that was added and not admitted with nothing, and the others with nothing of it", () => {
    const c = cluster(["a", "b"], 3);
    c.found("a");
    c.peer("a").admit("b");
    c.peer("a").add("milk");
    c.addDevice("x");
    c.peer("x").hello("a");
    c.run(3_000);
    expect(texts(c, "x")).toEqual([]);
    // What it writes is its own, and is not taken in by the devices that count.
    c.peer("x").receive("a", { kind: "roster", roster: new Set(["a", "b"]), reply: false });
    c.peer("x").add("tea");
    c.run(3_000);
    expect(texts(c, "a")).toEqual(["milk"]);
    expect(texts(c, "x")).toEqual(["tea"]);
    // Once admitted it is given the list, and what it wrote spreads.
    c.peer("a").admit("x");
    c.run(3_000);
    expect(texts(c, "x").sort()).toEqual(["milk", "tea"]);
    expect(texts(c, "a").sort()).toEqual(["milk", "tea"]);
  });

  it("will not add a device with a name that is in use, or have a device that is not there admit one", () => {
    const c = cluster(["a"], 4);
    c.found("a");
    expect(() => c.addDevice("a")).toThrow(/already exists/);
    expect(() => c.join("b", "nobody")).toThrow(/unknown node/);
    expect(c.peers.map((peer) => peer.id)).toEqual(["a"]);
  });

  it("settle to nothing but greetings, once the devices agree on who counts and on the list", () => {
    const c = cluster(["a", "b"], 5);
    c.found("a");
    c.peer("a").admit("b");
    c.join("c", "a");
    c.peer("a").add("milk");
    c.run(3_000);
    const before = { ...c.sentByKind };
    c.run(2_000);
    expect(c.sentByKind.hello).toBeGreaterThan(before.hello);
    for (const kind of ["state", "summary", "slice", "roster", "cleared", "refused"] as const) {
      expect(c.sentByKind[kind], kind).toBe(before[kind]);
    }
  });

  it("work on a network that loses, repeats and reorders messages", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const c = cluster(["a", "b"], seed, { dropRate: 0.4, duplicateRate: 0.3, minDelay: 1, maxDelay: 200 });
      c.found("a");
      c.peer("a").admit("b");
      c.peer("a").add("milk");
      untilMember(c, "b");
      c.join("c", "b");
      c.peer("b").add("eggs");
      c.run(15_000);
      for (const id of ["a", "b", "c"]) {
        expect(c.peer(id).members(), `seed ${seed} ${id}`).toEqual(["a", "b", "c"]);
        expect(texts(c, id).sort(), `seed ${seed} ${id}`).toEqual(["eggs", "milk"]);
      }
    }
  });

  it("count the roster message in what was sent, and it is the only one that is new", () => {
    const c = cluster(["a"], 6);
    c.found("a");
    expect(c.sentByKind.roster).toBe(0);
    c.join("b", "a");
    expect(c.sentByKind.roster).toBe(1);
  });
});

describe("a device that restarts", () => {
  function storage(): ClusterOptions {
    const copies = new Map<string, Store[]>();
    return { storage: (id) => copies.get(id) ?? (copies.set(id, [new MemoryStore(), new MemoryStore()]), copies.get(id) as Store[]) };
  }

  it("keeps its roster, and goes on dealing only with the devices on it", () => {
    const c = cluster(["a"], 7, storage());
    c.found("a");
    c.join("b", "a");
    c.peer("a").add("milk");
    c.run(2_000);
    const restarted = c.restart("b", 0);
    expect(restarted.members()).toEqual(["a", "b"]);
    expect(texts(c, "b")).toEqual(["milk"]);
    c.peer("a").add("eggs");
    c.run(2_000);
    expect(texts(c, "b").sort()).toEqual(["eggs", "milk"]);
  });

  it("is still joining when it restarts before it was told the roster, and takes nothing from a device that does not count", () => {
    const c = cluster(["a", "z"], 8, storage());
    c.found("a");
    c.addDevice("b");
    c.peer("z").add("zed");
    const restarted = c.restart("b", 0);
    restarted.receive("z", { kind: "state", state: c.peer("z").state, reply: false });
    expect(restarted.items()).toEqual([]);
  });
});

describe("Cluster.clearOnRosters", () => {
  it("makes every device forget what every device on its roster holds, and the lists go on agreeing", () => {
    const c = cluster(["a"], 9);
    c.found("a");
    c.join("b", "a");
    c.join("c", "a");
    const milk = c.peer("a").add("milk");
    c.peer("a").add("eggs");
    c.run(3_000);
    c.peer("b").remove(milk);
    let forgotten = 0;
    for (let elapsed = 0; elapsed < 20_000 && forgotten < 3; elapsed += 50) {
      c.run(50);
      forgotten += c.clearOnRosters();
    }
    expect(forgotten).toBe(3);
    expect(c.peers.map((peer) => peer.state.items.removed.size)).toEqual([0, 0, 0]);
    for (const id of ["a", "b", "c"]) expect(texts(c, id)).toEqual(["eggs"]);
    expect(c.converged()).toBe(true);
  });

  it("forgets nothing for devices that have no roster, however long they run", () => {
    const c = cluster(["a", "b"], 10);
    const milk = c.peer("a").add("milk");
    c.run(2_000);
    c.peer("b").remove(milk);
    c.run(3_000);
    expect(c.clearOnRosters()).toBe(0);
    expect(c.peers.map((peer) => peer.state.items.removed.size)).toEqual([1, 1]);
  });

  it("is held up by a device that was admitted and never speaks, and goes on when it has", () => {
    const c = cluster(["a"], 11);
    c.found("a");
    c.join("b", "a");
    c.join("c", "a");
    const milk = c.peer("a").add("milk");
    c.run(2_000);
    c.peer("b").remove(milk);
    // c is cut off from the others, and the others cannot forget while it has not shown that it holds the removal.
    c.network.partition([["a", "b"], ["c"]]);
    for (let elapsed = 0; elapsed < 6_000; elapsed += 50) {
      c.run(50);
      expect(c.clearOnRosters()).toBe(0);
    }
    expect(c.peer("a").state.items.removed.size).toBe(1);
    c.network.heal();
    let forgotten = 0;
    for (let elapsed = 0; elapsed < 20_000 && forgotten < 3; elapsed += 50) {
      c.run(50);
      forgotten += c.clearOnRosters();
    }
    expect(forgotten).toBe(3);
  });
});
