import { describe, expect, it } from "vitest";
import { Cluster, MemoryStore, canonicalForm, loadChecklist, type Store } from "../src/index";
import { mulberry32 } from "./helpers/prng";

const MINUTE = 60_000;

/** Two in-memory copies for every device, kept so a test can look inside. */
function memoryStorage() {
  const byDevice = new Map<string, MemoryStore[]>();
  return {
    byDevice,
    storage: (id: string): Store[] => {
      const copies = [new MemoryStore(), new MemoryStore()];
      byDevice.set(id, copies);
      return copies;
    },
  };
}

function texts(cluster: Cluster, id: string): string[] {
  return cluster
    .peer(id)
    .items()
    .map((item) => item.text);
}

describe("Cluster storage", () => {
  it("asks for each device's stores once, by name", () => {
    const asked: string[] = [];
    new Cluster(["a", "b", "c"], mulberry32(1), {
      storage: (id) => {
        asked.push(id);
        return [new MemoryStore()];
      },
    });
    expect(asked).toEqual(["a", "b", "c"]);
  });

  it("keeps what each device saved equal to what it holds, through edits and sync", () => {
    const { byDevice, storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(2), { storage, gossipEvery: 20 });
    cluster.peer("a").add("milk");
    cluster.peer("b").add("eggs");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    for (const id of ["a", "b"]) {
      const saved = loadChecklist(byDevice.get(id)!);
      expect(saved.outcome).toBe("ok");
      expect(canonicalForm(saved.state)).toBe(canonicalForm(cluster.peer(id).state));
    }
  });

  it("starts a device from what its stores already hold", () => {
    const { byDevice, storage } = memoryStorage();
    const first = new Cluster(["a", "b"], mulberry32(3), { storage });
    first.peer("a").add("milk");

    // A new cluster over the same copies: the device wakes up with its list.
    const second = new Cluster(["a", "b"], mulberry32(3), { storage: (id) => byDevice.get(id)! });
    expect(texts(second, "a")).toEqual(["milk"]);
    expect(texts(second, "b")).toEqual([]);
  });

  it("works as before when no storage is given", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(4));
    cluster.peer("a").add("milk");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    expect(texts(cluster, "b")).toEqual(["milk"]);
  });

  it("refuses an edit its storage could not take, and the device stays as it was", () => {
    const broken: Store = {
      read: () => undefined,
      write: () => {
        throw new Error("disk full");
      },
    };
    const cluster = new Cluster(["a", "b"], mulberry32(5), { storage: () => [broken] });
    expect(() => cluster.peer("a").add("milk")).toThrow("disk full");
    expect(texts(cluster, "a")).toEqual([]);
  });
});

describe("Cluster restart", () => {
  it("needs storage, and a device that exists", () => {
    const plain = new Cluster(["a", "b"], mulberry32(1));
    expect(() => plain.restart("a")).toThrow("restart needs a cluster built with storage");
    const { storage } = memoryStorage();
    const stored = new Cluster(["a", "b"], mulberry32(1), { storage });
    expect(() => stored.restart("zzz")).toThrow("unknown node: zzz");
  });

  it("replaces the device with a new one that has the same name", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(6), { storage });
    const before = cluster.peer("a");
    const after = cluster.restart("a");
    expect(after).not.toBe(before);
    expect(cluster.peer("a")).toBe(after);
    expect(after.id).toBe("a");
    expect(cluster.peers.map((peer) => peer.id)).toEqual(["a", "b"]);
  });

  it("keeps an edit that was never sent", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(7), { storage, gossipEvery: 20 });
    cluster.network.partition([["a"], ["b"]]); // nothing can leave a
    const milk = cluster.peer("a").add("milk");
    cluster.peer("a").setDone(milk, true);
    cluster.run(500);
    expect(cluster.sentByKind.state).toBe(0);

    cluster.restart("a");
    expect(cluster.peer("a").items()).toEqual([expect.objectContaining({ text: "milk", done: true })]);

    cluster.network.heal();
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    expect(cluster.peer("b").items()).toEqual([expect.objectContaining({ text: "milk", done: true })]);
  });

  it("brings the device back exactly as it was", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b", "c"], mulberry32(8), { storage, gossipEvery: 20 });
    cluster.peer("a").add("milk");
    cluster.peer("b").add("eggs");
    cluster.peer("c").add("tea");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    const before = canonicalForm(cluster.peer("b").state);
    cluster.restart("b");
    expect(canonicalForm(cluster.peer("b").state)).toBe(before);
  });

  it("starts empty when nothing was ever saved", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(9), { storage });
    cluster.restart("a");
    expect(texts(cluster, "a")).toEqual([]);
  });

  it("gives the new device the messages that were already on their way", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(10), {
      storage,
      minDelay: 100,
      maxDelay: 100,
      gossipEvery: 1_000_000_000, // nobody greets, so only the message in flight can help
    });
    const sender = cluster.peer("a");
    sender.add("eggs");
    cluster.network.send("a", "b", { kind: "state", state: sender.state, reply: false });

    const oldB = cluster.peer("b");
    const newB = cluster.restart("b");
    cluster.run(150);

    expect(newB.items().map((item) => item.text)).toEqual(["eggs"]);
    expect(oldB.items()).toEqual([]); // the dead device hears nothing
  });

  it("gives the new device a clock that is off by the offset it was given", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(14), {
      storage,
      startWall: 1_000_000,
      skews: { a: 0, b: 0 },
    });
    cluster.run(500);
    // Nothing is saved yet, so nothing holds the clock up and it reads what it was set to.
    cluster.restart("a", -5 * MINUTE);
    expect(cluster.peer("a").clock.tick().wall).toBe(1_000_000 + 500 - 5 * MINUTE);
    cluster.restart("b", 5 * MINUTE);
    expect(cluster.peer("b").clock.tick().wall).toBe(1_000_000 + 500 + 5 * MINUTE);
    // And with no offset it keeps up with the cluster's time again.
    cluster.restart("a");
    expect(cluster.peer("a").clock.tick().wall).toBe(1_000_000 + 500);
  });

  it("keeps the device's own skew when it restarts", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(15), {
      storage,
      startWall: 1_000_000,
      skews: { a: 7_000, b: -3_000 },
    });
    cluster.restart("a", 1_000);
    expect(cluster.peer("a").clock.tick().wall).toBe(1_000_000 + 7_000 + 1_000);
    cluster.restart("b", 1_000);
    expect(cluster.peer("b").clock.tick().wall).toBe(1_000_000 - 3_000 + 1_000);
  });

  it("holds a clock that restarted behind at the newest stamp it saved, and no lower", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(16), {
      storage,
      startWall: 1_000_000,
      skews: { a: 0, b: 0 },
    });
    cluster.run(2_000);
    const milk = cluster.peer("a").add("milk");
    cluster.peer("a").setText(milk, "oat milk");
    const saved = cluster.peer("a").state.fields.get(milk)!.text.stamp;

    cluster.restart("a", -10 * MINUTE); // its own clock reads ten minutes before its saved stamps
    const next = cluster.peer("a").clock.tick();
    expect(next.wall).toBe(saved.wall); // held up at the saved time, not at the clock's own
    expect(next.counter).toBeGreaterThan(saved.counter);
  });

  it("lets a device whose clock restarted far behind still make edits that win", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(11), { storage, gossipEvery: 20 });
    const milk = cluster.peer("a").add("milk");
    cluster.run(1_000);
    cluster.peer("a").setText(milk, "oat milk");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();

    // a comes back with a clock ten minutes behind the stamps it already issued.
    cluster.restart("a", -10 * MINUTE);
    cluster.peer("a").setText(milk, "almond milk");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    expect(texts(cluster, "a")).toEqual(["almond milk"]);
    expect(texts(cluster, "b")).toEqual(["almond milk"]);
  });

  it("converges after several devices crash during a partition and come back with clocks that are wrong", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b", "c"], mulberry32(12), { storage, gossipEvery: 20 });
    cluster.network.partition([["a", "b"], ["c"]]);
    const milk = cluster.peer("a").add("milk");
    const eggs = cluster.peer("c").add("eggs");
    cluster.run(300);

    cluster.restart("a", -MINUTE);
    cluster.restart("c", 5 * MINUTE);
    cluster.peer("a").setDone(milk, true);
    cluster.peer("c").setText(eggs, "free-range eggs");
    cluster.run(300);

    cluster.network.heal();
    expect(cluster.runUntilConverged(20_000)).toBeDefined();
    for (const id of ["a", "b", "c"]) {
      expect(cluster.peer(id).items()).toEqual([
        expect.objectContaining({ id: milk, text: "milk", done: true }),
        expect.objectContaining({ id: eggs, text: "free-range eggs", done: false }),
      ]);
    }
  });

  it("can restart the same device again and again", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(13), { storage, gossipEvery: 20 });
    const id = cluster.peer("a").add("item 0");
    for (let round = 1; round <= 20; round++) {
      cluster.restart("a", -round * 1_000);
      cluster.peer("a").setText(id, `item ${round}`);
      cluster.run(30);
    }
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    expect(texts(cluster, "a")).toEqual(["item 20"]);
    expect(texts(cluster, "b")).toEqual(["item 20"]);
  });
});
