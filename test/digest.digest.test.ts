import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  HybridClock,
  mergeChecklists,
  setText,
} from "../src/index";
import { canonicalForm, digestOf } from "../src/digest";
import { settle, simulateChecklist } from "./helpers/checklist-sim";

const clock = (node: string, wall = 1_000) => new HybridClock(node, () => wall);

describe("digestOf", () => {
  it("is 14 hex digits", () => {
    expect(digestOf(emptyChecklist())).toMatch(/^[0-9a-f]{14}$/);
    const { state } = addItem(emptyChecklist(), clock("a"), "milk");
    expect(digestOf(state)).toMatch(/^[0-9a-f]{14}$/);
  });

  it("gives the same digest every time for the same state", () => {
    const { state } = addItem(emptyChecklist(), clock("a"), "milk");
    expect(digestOf(state)).toBe(digestOf(state));
    expect(digestOf(emptyChecklist())).toBe(digestOf(emptyChecklist()));
  });

  it("does not depend on the order things were inserted", () => {
    const left = addItem(emptyChecklist(), clock("a"), "milk").state;
    const right = addItem(emptyChecklist(), clock("b"), "eggs").state;
    expect(digestOf(mergeChecklists(left, right))).toBe(digestOf(mergeChecklists(right, left)));
  });

  it("changes when a single letter of the text changes", () => {
    const { state, id } = addItem(emptyChecklist(), clock("a"), "milk");
    const edited = setText(state, clock("a", 1_000), id, "milX");
    expect(digestOf(edited)).not.toBe(digestOf(state));
  });

  it("tells an empty checklist from one with an item", () => {
    const { state } = addItem(emptyChecklist(), clock("a"), "milk");
    expect(digestOf(state)).not.toBe(digestOf(emptyChecklist()));
  });

  it("agrees across replicas after they sync, and differs before", () => {
    let differedBefore = 0;
    for (let seed = 0; seed < 100; seed++) {
      const { replicas } = simulateChecklist(seed, 60);
      const digests = new Set(replicas.map((replica) => digestOf(replica.state)));
      if (digests.size > 1) differedBefore++;
      settle(replicas);
      expect(new Set(replicas.map((replica) => digestOf(replica.state))).size, `seed ${seed}`).toBe(1);
    }
    expect(differedBefore).toBeGreaterThan(50);
  });

  it("gives different states different digests across thousands of random states", () => {
    const byDigest = new Map<string, string>();
    let states = 0;
    for (let seed = 0; seed < 100; seed++) {
      for (const snapshot of simulateChecklist(seed, 60).snapshots) {
        const form = canonicalForm(snapshot);
        const digest = digestOf(snapshot);
        const known = byDigest.get(digest);
        if (known !== undefined) expect(known, `digest ${digest}`).toBe(form);
        byDigest.set(digest, form);
        states++;
      }
    }
    expect(states).toBe(6_000);
    expect(byDigest.size).toBeGreaterThan(4_000);
  });
});

describe("digestOf caching", () => {
  it("gives the same digest for the same state object every time", () => {
    const { state } = addItem(emptyChecklist(), clock("a"), "milk");
    const first = digestOf(state);
    for (let i = 0; i < 5; i++) expect(digestOf(state)).toBe(first);
  });

  it("still tells states apart when one was made from another", () => {
    const { state, id } = addItem(emptyChecklist(), clock("a"), "milk");
    const before = digestOf(state);
    const edited = setText(state, clock("a", 2_000), id, "oat milk");
    expect(digestOf(edited)).not.toBe(before);
    // The original state is untouched, and so is its digest.
    expect(digestOf(state)).toBe(before);
  });

  it("gives equal states that are different objects the same digest", () => {
    const one = addItem(emptyChecklist(), clock("a"), "milk").state;
    const two = addItem(emptyChecklist(), clock("a"), "milk").state;
    expect(one).not.toBe(two);
    expect(digestOf(one)).toBe(digestOf(two));
  });
});
