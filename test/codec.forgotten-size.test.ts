import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeSaved } from "../src/codec";
import { forgottenList, sameForgotten, type Forgotten } from "../src/forgotten";
import { frontierOf } from "../src/frontier";
import { tagOf } from "../src/orset";
import { MAX_CLEARED, Peer } from "../src/peer";
import { loadChecklist, saveChecklist } from "../src/persist";
import { MemoryStore } from "../src/store";

/**
 * The cost of saving what a device forgot is stated in the README: the whole memory is written again with every save,
 * about 25 characters for each tag, and 10,000 tags at the most. These are those numbers, measured, so that a change
 * to the format that makes a tag cost more has to say so here.
 */

function manyTags(count: number, node = "laptop"): Forgotten {
  const tags = new Set<string>();
  for (let i = 0; i < count; i++) tags.add(tagOf({ wall: 1_767_000_000_000 + i * 17, counter: i % 4, node }));
  return tags;
}

const state = addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "milk").state;
const frontier = frontierOf(state);
const membership = { roster: new Set(["laptop", "phone"]), joining: false };

describe("what a device that forgot a lot costs to save", () => {
  it("is about 25 characters a tag, whatever the number of tags", () => {
    const base = encodeSaved(state, frontier, membership, manyTags(1)).length;
    for (const count of [10, 1_000, MAX_CLEARED]) {
      const text = encodeSaved(state, frontier, membership, manyTags(count));
      const perTag = (text.length - base) / (count - 1);
      expect(perTag, `${count} tags`).toBeGreaterThanOrEqual(24);
      expect(perTag, `${count} tags`).toBeLessThanOrEqual(26);
    }
  });

  it("is a few characters more for a tag whose device has a longer name, and nothing else changes", () => {
    const short = encodeSaved(state, frontier, membership, manyTags(1_000, "tab-1"));
    const long = encodeSaved(state, frontier, membership, manyTags(1_000, "tab-1".repeat(4)));
    expect(long.length - short.length).toBe(15 * 1_000);
  });

  it("is under 300,000 characters for each copy at the largest memory a device keeps, and every tag is in it", () => {
    const forgotten = manyTags(MAX_CLEARED);
    const text = encodeSaved(state, frontier, membership, forgotten);
    expect(text.length).toBeLessThan(300_000);
    const read = decodeChecklist(text);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.forgotten.size).toBe(MAX_CLEARED);
    expect(sameForgotten(read.forgotten, forgotten)).toBe(true);
    expect(forgottenList(read.forgotten)).toEqual(forgottenList(forgotten));
  });

  it("writes every tag again with each save, to each copy, and a save that changes nothing else still writes them all", () => {
    const copies = [new MemoryStore(), new MemoryStore()];
    const forgotten = manyTags(MAX_CLEARED);
    saveChecklist(copies, state, frontier, membership, forgotten);
    const first = copies.map((copy) => copy.read());
    expect(first[0]).toBe(first[1]);
    expect(first[0]!.length).toBeGreaterThan(MAX_CLEARED * 24);
    const more = new Set(forgotten);
    more.add(tagOf({ wall: 1_768_000_000_000, counter: 0, node: "laptop" }));
    saveChecklist(copies, state, frontier, membership, more);
    for (const copy of copies) {
      const read = decodeChecklist(copy.read()!);
      expect(read.ok).toBe(true);
      if (read.ok) expect(read.forgotten.size).toBe(MAX_CLEARED + 1);
    }
  });

  it("is loaded whole from the copies and gives a device that keeps all of it, when it may keep that many", () => {
    const copies = [new MemoryStore(), new MemoryStore()];
    saveChecklist(copies, state, frontier, membership, manyTags(MAX_CLEARED));
    const loaded = loadChecklist(copies);
    expect(loaded.forgotten.size).toBe(MAX_CLEARED);
    const device = new Peer("laptop", new HybridClock("laptop", () => 2_000), () => undefined, {
      state: loaded.state,
      frontier: loaded.frontier,
      forgotten: loaded.forgotten,
    });
    expect(device.forgotten().size).toBe(MAX_CLEARED);
    const small = new Peer("laptop", new HybridClock("laptop", () => 2_000), () => undefined, {
      state: loaded.state,
      frontier: loaded.frontier,
      forgotten: loaded.forgotten,
      maxCleared: 100,
    });
    expect(small.forgotten().size).toBe(100);
    expect(forgottenList(small.forgotten())).toEqual(forgottenList(loaded.forgotten).slice(-100));
  });
});
