import { describe, expect, it } from "vitest";
import { Cluster, loadChecklist, membersOf, type ClusterOptions, type Store } from "../src/index";
import { mulberry32 } from "./helpers/prng";
import { TearingStore } from "./helpers/tearing-store";

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

/**
 * Three devices that count each other and share one list, with the milk on it. The tablet is then cut off, and the
 * phone removes the milk, so the laptop and the phone hold a removal that the tablet has never seen, and the tablet
 * holds the add it covers.
 */
function tabletGone(seed: number, options: ClusterOptions = {}) {
  const copies = new Map<string, Store[]>();
  const storage: ClusterOptions["storage"] = (id) => {
    if (!copies.has(id)) copies.set(id, [new TearingStore(), new TearingStore()]);
    return copies.get(id) as Store[];
  };
  const c = new Cluster(["phone", "laptop", "tablet"], mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, storage, ...options });
  c.found("phone");
  c.peer("phone").admit("laptop");
  c.peer("phone").admit("tablet");
  const milk = c.peer("phone").add("milk");
  c.run(3_000);
  expect(c.converged()).toBe(true);
  c.network.partition([["phone", "laptop"], ["tablet"]]);
  c.peer("phone").remove(milk);
  c.run(3_000);
  return { c, milk, copies, stored: (id: string) => loadChecklist(copies.get(id) as Store[]) };
}

describe("retiring a device that does not come back", () => {
  it("holds every removal up until it is retired, and then lets the devices that count forget them", () => {
    const { c } = tabletGone(1);
    expect(c.clearOnRosters()).toBe(0);
    expect(c.peer("phone").state.items.removed.size).toBe(1);
    expect(c.retire("phone", "tablet")).toBe(true);
    c.run(3_000);
    expect(c.peer("laptop").members()).toEqual(["laptop", "phone"]);
    expect(c.clearOnRosters()).toBe(2);
    for (const id of ["phone", "laptop"]) {
      expect(c.peer(id).state.items.removed.size, id).toBe(0);
      expect(texts(c, id), id).toEqual([]);
    }
  });

  it("says so once: retiring a device that was retired already changes nothing and sends nothing", () => {
    const { c } = tabletGone(2);
    expect(c.retire("phone", "tablet")).toBe(true);
    c.run(2_000);
    const before = c.network.stats.sent;
    expect(c.retire("laptop", "tablet")).toBe(false);
    expect(c.network.stats.sent).toBe(before);
  });

  it("keeps the item gone when the retired device comes back holding it, though the others forgot the removal and remember nothing of it", () => {
    const { c } = tabletGone(3, { peer: { maxCleared: 0 } });
    c.retire("phone", "tablet");
    c.run(3_000);
    expect(c.clearOnRosters()).toBe(2);
    c.network.heal();
    c.run(10_000);
    expect(texts(c, "phone")).toEqual([]);
    expect(texts(c, "laptop")).toEqual([]);
    expect(c.peer("tablet").isRetired()).toBe(true);
    // It was only told why it hears nothing; it still holds what it held.
    expect(texts(c, "tablet")).toEqual(["milk"]);
  });

  it("does bring it back when the tablet is left off by hand instead, and the devices remember nothing of what they forgot", () => {
    const { c } = tabletGone(3, { peer: { maxCleared: 0 } });
    expect(c.clear(["phone", "laptop"])).toBe(2);
    c.network.heal();
    c.run(10_000);
    expect(texts(c, "phone")).toEqual(["milk"]);
    expect(texts(c, "laptop")).toEqual(["milk"]);
  });

  it("still keeps the item gone when the devices that retired it restart, and lose what they remembered of what they forgot", () => {
    const { c } = tabletGone(4, { peer: { maxCleared: 0 } });
    c.retire("phone", "tablet");
    c.run(3_000);
    expect(c.clearOnRosters()).toBe(2);
    c.restart("phone");
    c.restart("laptop");
    c.network.heal();
    c.run(10_000);
    expect(texts(c, "phone")).toEqual([]);
    expect(texts(c, "laptop")).toEqual([]);
    expect(c.peer("phone").retiredDevices()).toEqual(["tablet"]);
    expect(c.peer("laptop").retiredDevices()).toEqual(["tablet"]);
  });

  it("saves the retirement with the roster, in version 4, and starts from it after a restart", () => {
    const { c, stored } = tabletGone(5);
    c.retire("phone", "tablet");
    expect(stored("phone").versions).toEqual([4, 4]);
    expect(membersOf(stored("phone").membership.roster)).toEqual(["laptop", "phone", "tablet"]);
    expect(membersOf(stored("phone").membership.retired ?? new Set())).toEqual(["tablet"]);
    c.run(3_000);
    expect(membersOf(stored("laptop").membership.retired ?? new Set())).toEqual(["tablet"]);
    c.restart("laptop");
    expect(c.peer("laptop").retiredDevices()).toEqual(["tablet"]);
    expect(c.peer("laptop").members()).toEqual(["laptop", "phone"]);
  });

  it("will not admit the retired name again, from any device, and a new name starts over with an empty list", () => {
    const { c } = tabletGone(6);
    c.retire("phone", "tablet");
    c.run(3_000);
    expect(() => c.peer("phone").admit("tablet")).toThrow(/was retired/);
    expect(() => c.peer("laptop").admit("tablet")).toThrow(/was retired/);
    c.network.heal();
    const fresh = c.join("tablet2", "laptop");
    c.run(5_000);
    expect(fresh.isMember()).toBe(true);
    expect(c.peer("tablet2").members()).toEqual(["laptop", "phone", "tablet2"]);
  });

  it("gives a device that starts again under a new name the list the others hold, counts it, and forgets with it", () => {
    const { c } = tabletGone(8);
    c.retire("phone", "tablet");
    c.run(3_000);
    c.network.heal();
    c.peer("phone").add("eggs");
    const fresh = c.join("tablet2", "laptop");
    for (let rounds = 0; rounds < 20; rounds++) {
      c.run(500);
      c.clearOnRosters();
    }
    expect(fresh.isMember()).toBe(true);
    for (const id of ["phone", "laptop", "tablet2"]) {
      expect(c.peer(id).members(), id).toEqual(["laptop", "phone", "tablet2"]);
      expect(texts(c, id), id).toEqual(["eggs"]);
      expect(c.peer(id).state.items.removed.size, id).toBe(0);
    }
    expect(c.peer("phone").digest()).toBe(c.peer("tablet2").digest());
    // The old device is still on the roster, retired, and holds what it held: the milk that was removed is alive on it.
    expect(c.peer("phone").retiredDevices()).toEqual(["tablet"]);
    expect(texts(c, "tablet")).toEqual(["milk"]);
  });

  it("does not touch a cluster that retires no one: the copies stay in version 3 and the messages stay as they were", () => {
    const { c, stored } = tabletGone(7);
    c.run(2_000);
    expect(stored("phone").versions).toEqual([3, 3]);
    expect(stored("phone").membership.retired).toBeUndefined();
    expect(c.peer("phone").retiredDevices()).toEqual([]);
  });
});
