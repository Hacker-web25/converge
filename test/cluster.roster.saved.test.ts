import { describe, expect, it } from "vitest";
import { Cluster, decodeChecklist, emptyChecklist, emptyFrontier, encodeSaved, loadChecklist, membersOf, type ClusterOptions, type Store } from "../src/index";
import { mulberry32 } from "./helpers/prng";
import { TearingStore } from "./helpers/tearing-store";

function setup(seed: number, ids: readonly string[] = ["a"]) {
  const copies = new Map<string, TearingStore[]>();
  const storage: ClusterOptions["storage"] = (id) => {
    if (!copies.has(id)) copies.set(id, [new TearingStore(), new TearingStore()]);
    return copies.get(id) as Store[];
  };
  const cluster = new Cluster(ids, mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, storage });
  const stored = (id: string) => loadChecklist(copies.get(id) as Store[]);
  return { cluster, copies, stored };
}

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

describe("a cluster that saves, and the roster", () => {
  it("keeps a device that is not managed in version 2 and holds no roster for it", () => {
    const { cluster, copies } = setup(1, ["a", "b"]);
    cluster.peer("a").add("milk");
    cluster.run(1_000);
    for (const id of ["a", "b"]) {
      for (const copy of copies.get(id) as Store[]) {
        const read = decodeChecklist(copy.read() as string);
        expect(read.ok && read.version, id).toBe(2);
      }
    }
  });

  it("writes the roster to the copies of the device that founds it, at once", () => {
    const { cluster, stored } = setup(2);
    expect(stored("a").outcome).toBe("fresh");
    cluster.found("a");
    expect(membersOf(stored("a").membership.roster)).toEqual(["a"]);
    expect(stored("a").versions).toEqual([3, 3]);
  });

  it("writes a device's roster to its copies as it is told it, and the device was joining until then", () => {
    const { cluster, stored } = setup(3);
    cluster.found("a");
    cluster.addDevice("b");
    expect(stored("b").membership.joining).toBe(true);
    expect(stored("b").membership.roster.size).toBe(0);
    cluster.peer("a").admit("b");
    for (let waited = 0; waited < 5_000 && !cluster.peer("b").isMember(); waited += 20) cluster.run(20);
    expect(cluster.peer("b").isMember()).toBe(true);
    expect(membersOf(stored("b").membership.roster)).toEqual(["a", "b"]);
    expect(stored("b").membership.joining).toBe(false);
  });

  it("saves the roster with the list it holds, so one document says both", () => {
    const { cluster, stored } = setup(4, ["a", "b"]);
    cluster.found("a");
    cluster.peer("a").add("milk");
    cluster.peer("a").admit("b");
    const loaded = stored("a");
    expect(loaded.state.items.adds.size).toBe(1);
    expect(membersOf(loaded.membership.roster)).toEqual(["a", "b"]);
  });

  it("keeps saving the roster with every change to the list that follows", () => {
    const { cluster, stored } = setup(5, ["a", "b"]);
    cluster.found("a");
    cluster.peer("a").admit("b");
    cluster.peer("a").add("milk");
    cluster.peer("a").add("eggs");
    const loaded = stored("a");
    expect(loaded.state.items.adds.size).toBe(2);
    expect(membersOf(loaded.membership.roster)).toEqual(["a", "b"]);
  });
});

describe("a device that restarts from what it saved", () => {
  it("is on the roster it held, and goes on giving the list to the devices on it and no others", () => {
    const { cluster } = setup(6);
    cluster.found("a");
    cluster.join("b", "a");
    cluster.peer("a").add("milk");
    cluster.run(2_000);
    const restarted = cluster.restart("b", 0);
    expect(restarted.members()).toEqual(["a", "b"]);
    expect(restarted.membership().joining).toBe(false);
    expect(restarted.rosterDigest()).toBe(cluster.peer("a").rosterDigest());
    expect(texts(cluster, "b")).toEqual(["milk"]);
  });

  it("is still joining when it restarts before it hears anything, and takes no list from a device that does not count", () => {
    const { cluster } = setup(7, ["a", "z"]);
    cluster.found("a");
    cluster.addDevice("b");
    cluster.peer("z").add("zed");
    const restarted = cluster.restart("b", 0);
    expect(restarted.membership().joining).toBe(true);
    restarted.receive("z", { kind: "state", state: cluster.peer("z").state, reply: false });
    expect(restarted.items()).toEqual([]);
    expect(restarted.members()).toEqual([]);
  });

  it("is still joining after more than one restart, and is told the roster and given the list when it is admitted", () => {
    const { cluster } = setup(8);
    cluster.found("a");
    cluster.peer("a").add("milk");
    cluster.addDevice("b");
    cluster.restart("b", 0);
    cluster.restart("b", 5_000);
    expect(cluster.peer("b").membership().joining).toBe(true);
    cluster.peer("a").admit("b");
    cluster.run(3_000);
    expect(texts(cluster, "b")).toEqual(["milk"]);
    expect(cluster.peer("b").members()).toEqual(["a", "b"]);
  });

  it("is no longer joining after it was told the roster, however often it restarts", () => {
    const { cluster, stored } = setup(9);
    cluster.found("a");
    cluster.join("b", "a");
    cluster.run(2_000);
    expect(cluster.peer("b").isMember()).toBe(true);
    cluster.restart("b", 0);
    cluster.restart("b", 0);
    expect(cluster.peer("b").membership().joining).toBe(false);
    expect(stored("b").membership.joining).toBe(false);
  });

  it("holds a roster that was taken in from a device with none to start from, as a device with no roster does", () => {
    const { cluster } = setup(10, ["a", "b"]);
    cluster.found("a");
    cluster.peer("a").admit("b");
    cluster.run(2_000);
    expect(cluster.peer("b").members()).toEqual(["a", "b"]);
    expect(cluster.restart("b", 0).members()).toEqual(["a", "b"]);
  });

  it("finds its roster in the other copy when one copy is damaged", () => {
    const { cluster, copies } = setup(11);
    cluster.found("a");
    cluster.join("b", "a");
    cluster.run(2_000);
    (copies.get("b") as TearingStore[])[0]?.write("junk");
    const restarted = cluster.restart("b", 0);
    expect(restarted.members()).toEqual(["a", "b"]);
  });

  it("finds the whole roster when one copy holds a name that the other does not", () => {
    const { cluster, copies } = setup(12, ["a", "b", "c"]);
    cluster.found("a");
    cluster.peer("a").admit("b");
    cluster.peer("a").admit("c");
    // The first copy is made to hold an older roster, as a crash between the writes of a save leaves it.
    (copies.get("a") as TearingStore[])[0]?.write(encodeSaved(emptyChecklist(), emptyFrontier(), { roster: new Set(["a"]), joining: false }));
    expect(loadChecklist(copies.get("a") as Store[]).membership.roster.size).toBe(3);
    expect(cluster.restart("a", 0).members()).toEqual(["a", "b", "c"]);
  });

  it("keeps the roster through a restart of every device, and the lists go on agreeing", () => {
    const { cluster } = setup(13);
    cluster.found("a");
    cluster.join("b", "a");
    cluster.join("c", "a");
    cluster.peer("a").add("milk");
    cluster.run(3_000);
    for (const id of ["a", "b", "c"]) cluster.restart(id, 0);
    cluster.peer("c").add("eggs");
    cluster.run(3_000);
    for (const id of ["a", "b", "c"]) {
      expect(cluster.peer(id).members(), id).toEqual(["a", "b", "c"]);
      expect(texts(cluster, id).sort(), id).toEqual(["eggs", "milk"]);
    }
  });
});

describe("a device that writes while it is joining, and restarts", () => {
  it("comes back still joining, with what it wrote, instead of refusing to start", () => {
    const { cluster, stored } = setup(14);
    cluster.found("a");
    cluster.addDevice("b");
    cluster.peer("b").add("tea");
    expect(stored("b").membership.joining).toBe(true);
    expect(stored("b").state.items.adds.size).toBe(1);
    const restarted = cluster.restart("b", 0);
    expect(restarted.membership().joining).toBe(true);
    expect(texts(cluster, "b")).toEqual(["tea"]);
  });

  it("restarts again and again, and writes more in between", () => {
    const { cluster } = setup(15);
    cluster.found("a");
    cluster.addDevice("b");
    for (const word of ["tea", "jam", "rice"]) {
      cluster.peer("b").add(word);
      cluster.restart("b", 0);
    }
    expect(cluster.peer("b").membership().joining).toBe(true);
    expect(texts(cluster, "b")).toEqual(["tea", "jam", "rice"]);
  });

  it("takes nothing from a device that does not count after the restart", () => {
    const { cluster } = setup(16, ["a", "z"]);
    cluster.found("a");
    cluster.addDevice("b");
    cluster.peer("b").add("tea");
    cluster.peer("z").add("zed");
    const restarted = cluster.restart("b", 0);
    restarted.receive("z", { kind: "state", state: cluster.peer("z").state, reply: false });
    expect(texts(cluster, "b")).toEqual(["tea"]);
  });

  it("is admitted after the restart, and then every device holds what the others and it wrote", () => {
    const { cluster } = setup(17);
    cluster.found("a");
    cluster.peer("a").add("milk");
    cluster.addDevice("b");
    cluster.peer("b").add("tea");
    cluster.restart("b", 0);
    cluster.peer("a").admit("b");
    cluster.run(3_000);
    for (const id of ["a", "b"]) expect(texts(cluster, id).sort(), id).toEqual(["milk", "tea"]);
    expect(cluster.peer("b").membership().joining).toBe(false);
    expect(cluster.restart("b", 0).members()).toEqual(["a", "b"]);
  });

  it("still refuses a device that was never joining but holds a list under the name of one that is added", () => {
    const { cluster, copies } = setup(18);
    cluster.found("a");
    // The copies under the name "b" hold a list from before, written by a device that was not joining.
    const old = setup(19, ["b"]);
    old.cluster.peer("b").add("old milk");
    copies.set("b", old.copies.get("b") as TearingStore[]);
    expect(() => cluster.addDevice("b")).toThrow(/starts with no list/);
  });
});
