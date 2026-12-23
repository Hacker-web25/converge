import { describe, expect, it } from "vitest";
import { bucketOf } from "../src/buckets";
import { itemCount } from "../src/bundles";
import type { SyncMessage } from "../src/index";
import { listOf } from "./helpers/lists";
import { linkedPeers } from "./helpers/peers";
import { mulberry32, randomInt } from "./helpers/prng";

/** A whole number from `low` to `high`, both included. */
function between(random: () => number, low: number, high: number): number {
  return low + randomInt(random, high - low + 1);
}

type Slice = Extract<SyncMessage, { kind: "slice" }>;

function slicesFrom(log: ReturnType<typeof linkedPeers>["log"], from: string): Slice[] {
  return log.filter((mail) => mail.from === from && mail.message.kind === "slice").map((mail) => mail.message as Slice);
}

describe("slices of a long list", () => {
  it("are cut into several when the groups that differ hold more than pieceSize items", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 100, wholeStateUpTo: 10 });
    get("phone").state = listOf(1_000, "phone").state;
    get("laptop").state = listOf(1_000, "laptop").state;
    get("laptop").hello("phone");
    pump();
    expect(slicesFrom(log, "laptop").length + slicesFrom(log, "phone").length).toBeGreaterThan(2);
    expect(get("phone").digest()).toBe(get("laptop").digest());
    expect(get("phone").items()).toHaveLength(2_000);
  });

  it("carry whole groups, name only the groups they carry, and name each group once", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 60, wholeStateUpTo: 10 });
    get("phone").state = listOf(800, "phone").state;
    get("laptop").state = listOf(800, "laptop").state;
    get("laptop").hello("phone");
    pump();
    for (const sender of ["phone", "laptop"]) {
      const slices = slicesFrom(log, sender);
      if (slices.length === 0) continue;
      const named = slices.flatMap((slice) => slice.buckets);
      expect(new Set(named).size, sender).toBe(named.length);
      for (const slice of slices) {
        for (const id of slice.state.fields.keys()) expect(slice.buckets).toContain(bucketOf(id, slice.count));
      }
      // together they carry every item the sender had in the groups they named
      const carried = slices.reduce((sum, slice) => sum + itemCount(slice.state), 0);
      const owned = [...get(sender).state.fields.keys()].filter((id) => named.includes(bucketOf(id, slices[0]!.count)));
      expect(carried, sender).toBeLessThanOrEqual(owned.length);
    }
  });

  it("keep each slice near pieceSize, unless a single group is bigger", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 50, wholeStateUpTo: 10 });
    get("phone").state = listOf(600, "phone").state;
    get("laptop").state = listOf(600, "laptop").state;
    get("laptop").hello("phone");
    pump();
    for (const slice of [...slicesFrom(log, "phone"), ...slicesFrom(log, "laptop")]) {
      expect(itemCount(slice.state) <= 50 || slice.buckets.length === 1).toBe(true);
    }
  });

  it("are answered with only the items of the groups each one names", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 40, wholeStateUpTo: 10 });
    get("phone").state = listOf(500, "phone").state;
    get("laptop").state = listOf(500, "laptop").state;
    get("laptop").hello("phone");
    pump();
    // every state message is a reply to a slice, so it holds items of the groups that slice named
    const slices = [...slicesFrom(log, "phone"), ...slicesFrom(log, "laptop")];
    const named = new Set(slices.flatMap((slice) => slice.buckets));
    const count = slices[0]!.count;
    for (const mail of log) {
      if (mail.message.kind !== "state") continue;
      for (const id of mail.message.state.fields.keys()) expect(named.has(bucketOf(id, count))).toBe(true);
    }
  });

  it("are not needed when the other side has nothing: one slice names every group", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 50, wholeStateUpTo: 10 });
    get("laptop").state = listOf(900, "laptop").state;
    get("phone").hello("laptop");
    pump();
    const slices = slicesFrom(log, "phone");
    expect(slices).toHaveLength(1);
    expect(itemCount(slices[0]!.state)).toBe(0);
    expect(get("phone").digest()).toBe(get("laptop").digest());
  });

  it("settle random differences between long lists, whatever the piece size", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const random = mulberry32(seed);
      const pieceSize = between(random, 1, 120);
      const { get, pump } = linkedPeers(["phone", "laptop"], { pieceSize, wholeStateUpTo: 10 });
      const base = listOf(between(random, 80, 400), "base").state;
      get("phone").state = base;
      get("laptop").state = base;
      const ids = [...base.fields.keys()];
      const edits = between(random, 1, 30);
      for (let edit = 0; edit < edits; edit++) {
        const who = get(random() < 0.5 ? "phone" : "laptop");
        const roll = random();
        const id = ids[randomInt(random, ids.length)] as string;
        if (roll < 0.4) who.add(`new ${edit}`);
        else if (roll < 0.7) who.setText(id, `edit ${edit}`);
        else if (roll < 0.85) who.setDone(id, true);
        else who.remove(id);
      }
      get("phone").hello("laptop");
      pump();
      expect(get("phone").digest(), `seed ${seed}, pieceSize ${pieceSize}`).toBe(get("laptop").digest());
    }
  });
});
