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
import { decodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { forgottenList, mergeForgotten, sameForgotten, emptyForgotten, type Forgotten } from "../src/forgotten";
import { frontierOf, observe, sameFrontier } from "../src/frontier";
import { tagOf } from "../src/orset";
import { sameMembership, type Membership } from "../src/roster";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const SLOW_TEST_MS = 60_000;

/** A checklist with a bit of everything, as in the damage tests of the versions before. */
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

const original = busyState();
const originalFrontier = observe(
  observe(frontierOf(original), { wall: 12_000, counter: 7, node: "laptop" }),
  { wall: 11_000, counter: 0, node: "tablet" },
);
const originalMembership: Membership = {
  roster: new Set(["laptop", "phone", "tablet"]),
  joining: false,
  retired: new Set(["tablet"]),
};
const originalForgotten: Forgotten = mergeForgotten(emptyForgotten(), [
  tagOf({ wall: 8_000, counter: 0, node: "phone" }),
  tagOf({ wall: 9_500, counter: 3, node: "laptop" }),
  tagOf({ wall: 9_500, counter: 4, node: "laptop" }),
  tagOf({ wall: 11_000, counter: 0, node: "tablet" }),
]);
const text = encodeSaved(original, originalFrontier, originalMembership, originalForgotten);
const originalForm = canonicalForm(original);

/**
 * Run the decoder on damaged text. Whatever it accepts must be exactly the original: the checklist, the
 * frontier, the roster, who was retired, and the tags that were forgotten, so a device never comes back
 * without the memory that turns a forgotten add away, or with a tag it never forgot.
 */
function acceptedOnlyIfUnchanged(damagedText: string, label: string): boolean {
  const result = decodeChecklist(damagedText);
  if (!result.ok) return false;
  expect(canonicalForm(result.state), label).toBe(originalForm);
  expect(sameFrontier(result.frontier, originalFrontier), label).toBe(true);
  expect(sameMembership(result.membership, originalMembership), label).toBe(true);
  expect(sameForgotten(result.forgotten, originalForgotten), label).toBe(true);
  return true;
}

describe("a stored version 5 copy that was cut short", () => {
  it("is refused at every possible length", () => {
    expect(text).toContain('"version":5');
    expect(text.length).toBeGreaterThan(700);
    for (let length = 0; length < text.length; length++) {
      expect(decodeChecklist(text.slice(0, length)).ok, `cut at ${length} of ${text.length}`).toBe(false);
    }
  });

  it("is refused when the missing part was filled in with zeros or other junk", () => {
    for (let length = 0; length < text.length; length += 3) {
      for (const filler of ["\u0000".repeat(8), " ".repeat(8) + "?", "}", "]}", '"cleared":[]}']) {
        const candidate = text.slice(0, length) + filler;
        if (candidate === text) continue;
        expect(decodeChecklist(candidate).ok, `cut at ${length}, filled with ${JSON.stringify(filler)}`).toBe(false);
      }
    }
  });
});

describe("a stored version 5 copy with damaged characters", () => {
  it(
    "is refused unless the change leaves the checklist, the frontier, the membership and the forgotten tags exactly as they were",
    () => {
      const replacements = ["0", "1", "9", "a", "z", " ", '"', "{", "}", "[", "]", ",", ":", "\\", "\u0000"];
      let tried = 0;
      let accepted = 0;
      for (let i = 0; i < text.length; i++) {
        const candidates = [
          ...replacements,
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
      expect(tried).toBeGreaterThan(18_000);
      expect(accepted / tried).toBeLessThan(0.01);
    },
    SLOW_TEST_MS,
  );

  it(
    "is refused when it is the forgotten tags that were damaged, character by character",
    () => {
      const from = text.indexOf('"cleared"');
      const to = text.indexOf('"digest"');
      expect(from).toBeGreaterThan(0);
      expect(to).toBeGreaterThan(from);
      let tried = 0;
      for (let i = from; i < to; i++) {
        for (const replacement of ["0", "1", "9", "a", "x", ":", "-", ".", ",", '"', "[", "]"]) {
          if (replacement === text.charAt(i)) continue;
          tried++;
          expect(acceptedOnlyIfUnchanged(text.slice(0, i) + replacement + text.slice(i + 1), `cleared char ${i}`), `char ${i} -> ${replacement}`).toBe(false);
        }
      }
      expect(tried).toBeGreaterThan(400);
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

describe("version 5 text that was never a checklist", () => {
  it("is refused when it is random JSON with the keys of a version 5 document", () => {
    const random = mulberry32(55);
    function randomJson(depth: number): unknown {
      const kind = randomInt(random, depth > 3 ? 5 : 7);
      switch (kind) {
        case 0: return null;
        case 1: return random() < 0.5;
        case 2: return pick(random, [0, 1, -1, 1.5, 2 ** 53, 1e308, Number.MAX_SAFE_INTEGER]);
        case 3: return pick(random, ["", "milk", "1:0:a", "8000:0:phone", "converge-checklist", "__proto__", "*"]);
        case 4: return pick(random, ["x", "y"]);
        case 5: return Array.from({ length: randomInt(random, 4) }, () => randomJson(depth + 1));
        default: {
          const object: Record<string, unknown> = {};
          for (let i = randomInt(random, 4); i > 0; i--) {
            object[pick(random, ["wall", "counter", "node", "roster", "retired", "cleared", "digest", "__proto__", "k"])] = randomJson(depth + 1);
          }
          return object;
        }
      }
    }
    for (let n = 0; n < 3_000; n++) {
      const doc = {
        format: "converge-checklist",
        version: 5,
        adds: [],
        removed: [],
        fields: [],
        frontier: [],
        roster: randomJson(0),
        joining: randomJson(0),
        retired: randomJson(0),
        cleared: randomJson(0),
        digest: randomJson(0),
      };
      expect(decodeChecklist(JSON.stringify(doc)).ok, `json ${n}`).toBe(false);
    }
  });

  it("is refused when it is a real document with random parts replaced by random values", () => {
    const random = mulberry32(5555);
    for (let n = 0; n < 3_000; n++) {
      const doc = JSON.parse(text) as unknown;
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
      node[key] = pick(random, [null, 0, -1, 1.5, "", "x", true, false, [], {}, [1, 2], ["a"], { a: 1 }]);
      acceptedOnlyIfUnchanged(JSON.stringify(doc), `replacement ${n}`);
    }
  });

  it("is refused when the forgotten tags are replaced by every list of them that could have been written wrongly", () => {
    const [a, b, c, d] = forgottenList(originalForgotten);
    const candidates: unknown[] = [
      [], [a], [a, b, c], [b, c, d], [a, b, c, d, a], [a, a, b, c, d], [d, c, b, a], [b, a, c, d], [a, b, d, c],
      [a, b, c, d, "1:0:x"], [a, b, c, "d"], [a, b, c, 4], [a, b, c, null], [a, b, c, d, ""], ["", a, b, c, d],
      [a, b, c, `${d} `], [a, b, c, " " + d], "", null, 0, {}, a,
    ];
    let accepted = 0;
    for (const cleared of candidates) {
      const doc = JSON.parse(text);
      doc.cleared = cleared;
      if (acceptedOnlyIfUnchanged(JSON.stringify(doc), `cleared ${JSON.stringify(cleared)}`)) accepted++;
    }
    expect(accepted).toBe(0);
    // And the list as it is written is the one way that is accepted.
    const same = JSON.parse(text);
    same.cleared = [a, b, c, d];
    expect(acceptedOnlyIfUnchanged(JSON.stringify(same), "the list itself")).toBe(true);
  });

  it("is refused when it is a version 4 text that was given the forgotten tags and the version of a version 5 one, or the other way round", () => {
    const four = JSON.parse(encodeSaved(original, originalFrontier, originalMembership));
    expect(four.version).toBe(4);
    four.version = 5;
    four.cleared = forgottenList(originalForgotten);
    expect(decodeChecklist(JSON.stringify(four)).ok).toBe(false);
    const five = JSON.parse(text);
    five.version = 4;
    delete five.cleared;
    expect(decodeChecklist(JSON.stringify(five)).ok).toBe(false);
    const fiveWithOldVersion = JSON.parse(text);
    fiveWithOldVersion.version = 4;
    expect(decodeChecklist(JSON.stringify(fiveWithOldVersion)).ok).toBe(false);
  });
});
