import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  mergeChecklists,
  removeItem,
  restoreItem,
  setDone,
  setText,
  type ChecklistState,
} from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { parseTag, tagOf } from "../src/orset";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const SLOW_TEST_MS = 60_000;

/** A checklist with a bit of everything: edits, removals, a restore, two devices, odd text. */
function busyState(): ChecklistState {
  const phone = new HybridClock("phone", () => 10_000);
  const laptop = new HybridClock("laptop", () => 9_000);
  const milk = addItem(emptyChecklist(), phone, "milk");
  const eggs = addItem(milk.state, phone, 'eggs "free range"');
  const bread = addItem(eggs.state, phone, "bread 🍞");
  let onPhone = removeItem(setDone(bread.state, phone, milk.id, true), eggs.id);
  onPhone = restoreItem(onPhone, phone, eggs.id);
  onPhone = removeItem(onPhone, bread.id);
  const onLaptop = setText(mergeChecklists(emptyChecklist(), bread.state), laptop, bread.id, "rye bread");
  return mergeChecklists(onPhone, onLaptop);
}

/** The rules every state made by real edits obeys. A state that got through the decoder must too. */
function expectSane(state: ChecklistState, label: string): void {
  for (const tag of state.items.adds.keys()) {
    const stamp = parseTag(tag);
    expect(stamp && tagOf(stamp), label).toBe(tag);
  }
  for (const tag of state.items.removed) expect(state.items.adds.has(tag), label).toBe(true);
  for (const id of state.items.adds.values()) expect(state.fields.has(id), label).toBe(true);
}

const original = busyState();
const text = encodeChecklist(original);
const originalForm = canonicalForm(original);

/** Run the decoder on damaged text. Whatever it accepts must be exactly the original checklist. */
function acceptedOnlyIfUnchanged(damagedText: string, label: string): boolean {
  const result = decodeChecklist(damagedText);
  if (!result.ok) return false;
  expectSane(result.state, label);
  expect(canonicalForm(result.state), label).toBe(originalForm);
  return true;
}

describe("a stored copy that was cut short", () => {
  it("is refused at every possible length", () => {
    expect(text.length).toBeGreaterThan(500);
    for (let length = 0; length < text.length; length++) {
      expect(decodeChecklist(text.slice(0, length)).ok, `cut at ${length} of ${text.length}`).toBe(false);
    }
  });

  it("is refused when the missing part was filled in with zeros or other junk", () => {
    for (let length = 0; length < text.length; length += 3) {
      for (const filler of ["\u0000".repeat(8), " ".repeat(8) + "?", "}", "]}"]) {
        const label = `cut at ${length}, filled with ${JSON.stringify(filler)}`;
        const candidate = text.slice(0, length) + filler;
        if (candidate === text) continue; // cutting only the last "}" and adding it back
        expect(decodeChecklist(candidate).ok, label).toBe(false);
      }
    }
  });

  it("is accepted when only the closing line break or spaces are missing or extra", () => {
    expect(decodeChecklist(text + "\n").ok).toBe(true);
    expect(decodeChecklist("  " + text + "  \r\n").ok).toBe(true);
  });

  it("is refused when something is left after the document", () => {
    expect(decodeChecklist(text + text).ok).toBe(false);
    expect(decodeChecklist(text + "x").ok).toBe(false);
    expect(decodeChecklist(text + "\u0000").ok).toBe(false);
  });
});

describe("a stored copy with damaged characters", () => {
  it(
    "is refused unless the change leaves the checklist exactly as it was",
    () => {
      const replacements = ["0", "1", "9", "a", "z", " ", '"', "{", "}", "[", "]", ",", ":", "\\", "\u0000"];
      let tried = 0;
      let accepted = 0;
      for (let i = 0; i < text.length; i++) {
        const candidates = [
          ...replacements,
          // Single flipped bits, the usual shape of disk and memory damage.
          ...[1, 2, 4, 8, 16, 32, 64].map((bit) => String.fromCharCode(text.charCodeAt(i) ^ bit)),
        ];
        for (const replacement of candidates) {
          if (replacement === text.charAt(i)) continue;
          tried++;
          if (acceptedOnlyIfUnchanged(text.slice(0, i) + replacement + text.slice(i + 1), `char ${i} -> ${JSON.stringify(replacement)}`)) {
            accepted++;
          }
        }
      }
      expect(tried).toBeGreaterThan(15_000);
      // A few changes are harmless to the checklist (a letter in an escape written another way).
      // Nearly all must be refused, and every one accepted was checked to be the same checklist.
      expect(accepted / tried).toBeLessThan(0.01);
    },
    SLOW_TEST_MS,
  );

  it(
    "is refused when two characters are swapped or a character is dropped or doubled",
    () => {
      for (let i = 0; i + 1 < text.length; i++) {
        const swapped = text.slice(0, i) + text.charAt(i + 1) + text.charAt(i) + text.slice(i + 2);
        const dropped = text.slice(0, i) + text.slice(i + 1);
        const doubled = text.slice(0, i) + text.charAt(i) + text.slice(i);
        for (const [name, damaged] of [["swap", swapped], ["drop", dropped], ["double", doubled]] as const) {
          acceptedOnlyIfUnchanged(damaged, `${name} at ${i}`);
        }
      }
    },
    SLOW_TEST_MS,
  );
});

describe("text that was never a checklist", () => {
  it("is refused when it is random characters", () => {
    const random = mulberry32(2024);
    for (let n = 0; n < 2_000; n++) {
      const length = randomInt(random, 300);
      let junk = "";
      for (let i = 0; i < length; i++) junk += String.fromCharCode(randomInt(random, 0xd800));
      expect(decodeChecklist(junk).ok, `junk ${n}`).toBe(false);
    }
  });

  it("is refused when it is random JSON of every shape", () => {
    const random = mulberry32(99);
    function randomJson(depth: number): unknown {
      const kind = randomInt(random, depth > 3 ? 5 : 7);
      switch (kind) {
        case 0: return null;
        case 1: return random() < 0.5;
        case 2: return pick(random, [0, 1, -1, 1.5, 2 ** 53, 1e308, Number.MAX_SAFE_INTEGER]);
        case 3: return pick(random, ["", "milk", "1:0:a", "converge-checklist", "__proto__"]);
        case 4: return pick(random, ["x", "y"]);
        case 5: return Array.from({ length: randomInt(random, 4) }, () => randomJson(depth + 1));
        default: {
          const object: Record<string, unknown> = {};
          for (let i = randomInt(random, 4); i > 0; i--) {
            object[pick(random, ["format", "version", "adds", "removed", "fields", "digest", "__proto__", "k"])] = randomJson(depth + 1);
          }
          return object;
        }
      }
    }
    for (let n = 0; n < 3_000; n++) {
      expect(decodeChecklist(JSON.stringify(randomJson(0))).ok, `json ${n}`).toBe(false);
    }
  });

  it("is refused when it is a real document with random parts replaced by random values", () => {
    const random = mulberry32(31337);
    for (let n = 0; n < 3_000; n++) {
      const doc = JSON.parse(text) as unknown;
      // Walk down a random path and replace what is there.
      let node: any = doc;
      for (let step = randomInt(random, 6); step > 0 && typeof node === "object" && node !== null; step--) {
        const keys = Object.keys(node);
        if (keys.length === 0) break;
        const key = pick(random, keys);
        if (typeof node[key] !== "object" || node[key] === null) break;
        node = node[key];
      }
      const keys = typeof node === "object" && node !== null ? Object.keys(node) : [];
      if (keys.length === 0) continue;
      const key = pick(random, keys);
      node[key] = pick(random, [null, 0, -1, 1.5, "", "x", true, [], {}, [1, 2], { a: 1 }]);
      acceptedOnlyIfUnchanged(JSON.stringify(doc), `replacement ${n}`);
    }
  });
});
