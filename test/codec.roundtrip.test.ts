import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems, mergeChecklists, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist } from "../src/codec";
import { canonicalForm, digestOf } from "../src/digest";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick } from "./helpers/prng";

const SEEDS = 100;
const SLOW_TEST_MS = 60_000;

function load(text: string): ChecklistState {
  const result = decodeChecklist(text);
  if (!result.ok) throw new Error(result.error);
  return result.state;
}

describe("writing a checklist and reading it back", () => {
  it(`gives back an identical checklist for every snapshot of ${SEEDS} random histories`, () => {
    let checked = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
      for (const [i, state] of simulateChecklist(seed, 60).snapshots.entries()) {
        const label = `seed ${seed}, snapshot ${i}`;
        const text = encodeChecklist(state);
        const back = load(text);
        // Compared against the digest module's own form, which was written
        // separately from the codec, as well as structurally.
        expect(canonicalForm(back), label).toBe(canonicalForm(state));
        expect(back, label).toEqual(state);
        expect(digestOf(back), label).toBe(digestOf(state));
        // Writing what was read gives the same text, so nothing drifts on repeated saves.
        expect(encodeChecklist(back), label).toBe(text);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(SEEDS * 20);
  }, SLOW_TEST_MS);

  it(`behaves the same as the original when merged, for ${SEEDS} random pairs`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { snapshots } = simulateChecklist(seed, 60);
      const random = mulberry32(seed + 77);
      const a = pick(random, snapshots);
      const b = pick(random, snapshots);
      const reloadedA = load(encodeChecklist(a));
      expect(canonicalForm(mergeChecklists(reloadedA, b)), `seed ${seed}`).toBe(
        canonicalForm(mergeChecklists(a, b)),
      );
      expect(listItems(mergeChecklists(b, reloadedA)), `seed ${seed}`).toEqual(
        listItems(mergeChecklists(b, a)),
      );
    }
  });

  it(`writes the same text for a merge in either order, for ${SEEDS} random pairs`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { snapshots } = simulateChecklist(seed, 60);
      const random = mulberry32(seed + 5);
      const a = pick(random, snapshots);
      const b = pick(random, snapshots);
      expect(encodeChecklist(mergeChecklists(a, b)), `seed ${seed}`).toBe(
        encodeChecklist(mergeChecklists(b, a)),
      );
    }
  });

  it("keeps any text a person could type", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const texts = [
      "",
      " ",
      "milk",
      'a "quoted" word and a \\ backslash',
      "line one\nline two\r\nline three",
      "tab\tseparated",
      "🥛 oat milk 🌾",
      "lone high surrogate \ud800 and lone low surrogate \udc00",
      "null byte \u0000 and bell \u0007",
      "RTL עברית and combining e\u0301",
      "__proto__",
      "constructor",
      "x".repeat(100_000),
    ];
    let state = emptyChecklist();
    for (const text of texts) state = addItem(state, clock, text).state;
    const back = load(encodeChecklist(state));
    expect(back).toEqual(state);
    expect(listItems(back).map((item) => item.text)).toEqual(texts);
  });

  it("keeps node names that look like trouble", () => {
    for (const node of ["", "a:b:c", "__proto__", "0", "🙂", "with space", "line\nbreak"]) {
      const { state } = addItem(emptyChecklist(), new HybridClock(node, () => 1_000), "milk");
      expect(load(encodeChecklist(state)), `node ${JSON.stringify(node)}`).toEqual(state);
    }
  });

  it("handles a large checklist without trouble", () => {
    const clock = new HybridClock("phone", () => 1_000);
    let state = emptyChecklist();
    for (let i = 0; i < 2_000; i++) state = addItem(state, clock, `item ${i}`).state;
    const text = encodeChecklist(state);
    expect(load(text)).toEqual(state);
    expect(text.length).toBeLessThan(1_000_000);
  }, SLOW_TEST_MS);
});
