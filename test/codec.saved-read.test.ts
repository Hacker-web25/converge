import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, setDone, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { emptyFrontier, frontierOf, observe, sameFrontier, type Frontier } from "../src/frontier";
import type { Hlc } from "../src/hlc";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

/** Two devices' items, so the frontier has two entries. */
function sample(): ChecklistState {
  const phone = new HybridClock("phone", () => 5_000);
  const laptop = new HybridClock("laptop", () => 6_000);
  const milk = addItem(emptyChecklist(), phone, "milk");
  const eggs = addItem(emptyChecklist(), laptop, "eggs");
  return setDone(mergeChecklists(milk.state, eggs.state), phone, milk.id, true);
}

// Hand-edited copies of a real document, so plain untyped JSON, as in the tests of the version 1 reader.
type Doc = any;

function damaged(change: (doc: Doc) => void, frontier: Frontier = frontierOf(sample())): string {
  const doc: Doc = JSON.parse(encodeSaved(sample(), frontier));
  change(doc);
  return JSON.stringify(doc);
}

function errorOf(text: string): string {
  const result = decodeChecklist(text);
  if (result.ok) throw new Error("expected the text to be refused");
  return result.error;
}

function decoded(text: string) {
  const result = decodeChecklist(text);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe("decodeChecklist: reading version 2", () => {
  it("gives back the checklist, the frontier and the version", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const result = decoded(encodeSaved(state, frontier));
    expect(result.version).toBe(2);
    expect(canonicalForm(result.state)).toBe(canonicalForm(state));
    expect(sameFrontier(result.frontier, frontier)).toBe(true);
  });

  it("gives back a frontier that is ahead of the checklist, with a device it holds nothing from", () => {
    const state = sample();
    const ahead = observe(observe(frontierOf(state), stamp("phone", 9_000, 4)), stamp("tablet", 7_000));
    const result = decoded(encodeSaved(state, ahead));
    expect(sameFrontier(result.frontier, ahead)).toBe(true);
    expect(result.frontier.get("tablet")).toEqual(stamp("tablet", 7_000));
    expect(result.frontier.get("phone")).toEqual(stamp("phone", 9_000, 4));
  });

  it("reads an empty checklist with an empty frontier", () => {
    const result = decoded(encodeSaved(emptyChecklist(), emptyFrontier()));
    expect(result.frontier.size).toBe(0);
    expect(canonicalForm(result.state)).toBe(canonicalForm(emptyChecklist()));
  });

  it("reads back every snapshot of 100 random histories with a frontier that is ahead by a random amount", () => {
    for (let seed = 0; seed < 100; seed++) {
      const random = mulberry32(seed);
      for (const state of simulateChecklist(seed, 25).snapshots) {
        let frontier = frontierOf(state);
        if (random() < 0.5) frontier = observe(frontier, stamp(pick(random, ["a", "b", "z", "x:y"]), 2_000_000 + randomInt(random, 1_000), 1));
        const result = decoded(encodeSaved(state, frontier));
        expect(result.version, `seed ${seed}`).toBe(2);
        expect(canonicalForm(result.state), `seed ${seed}`).toBe(canonicalForm(state));
        expect(sameFrontier(result.frontier, frontier), `seed ${seed}`).toBe(true);
      }
    }
  });

  it("agrees with the version 1 reader about the checklist in the same document body", () => {
    const state = sample();
    const fromSaved = decoded(encodeSaved(state, frontierOf(state)));
    const fromPlain = decoded(encodeChecklist(state));
    expect(canonicalForm(fromSaved.state)).toBe(canonicalForm(fromPlain.state));
    expect(sameFrontier(fromSaved.frontier, fromPlain.frontier)).toBe(true);
  });
});

describe("decodeChecklist: the keys of each version", () => {
  it("refuses a version 2 document without a frontier", () => {
    expect(errorOf(damaged((doc) => delete doc.frontier))).toBe('$: missing key "frontier"');
  });

  it("refuses a frontier in a version 1 document", () => {
    const doc: Doc = JSON.parse(encodeChecklist(sample()));
    doc.frontier = [];
    expect(errorOf(JSON.stringify(doc))).toBe('$: unexpected key "frontier"');
  });

  it("refuses a version it does not know, whether or not it has a frontier, and says which versions it knows", () => {
    const doc: Doc = JSON.parse(encodeChecklist(sample()));
    doc.version = 6;
    expect(errorOf(JSON.stringify(doc))).toBe("$.version: unsupported version 6, this reader knows 1, 2, 3, 4 and 5");
    expect(errorOf(damaged((saved) => (saved.version = 6)))).toBe('$: unexpected key "frontier"');
  });
});

describe("decodeChecklist: a frontier of the wrong shape", () => {
  it.each([
    ["an object", {}],
    ["null", null],
    ["a string", "phone"],
  ])("refuses %s in place of the list of stamps", (_name, value) => {
    expect(errorOf(damaged((doc) => (doc.frontier = value)))).toBe("$.frontier: must be an array");
  });

  it("refuses an entry that is not a stamp, and says where", () => {
    expect(errorOf(damaged((doc) => (doc.frontier[1] = ["laptop", 6_000])))).toBe("$.frontier[1]: must be an object");
    expect(errorOf(damaged((doc) => delete doc.frontier[0].counter))).toBe('$.frontier[0]: missing key "counter"');
    expect(errorOf(damaged((doc) => (doc.frontier[0].extra = 1)))).toBe('$.frontier[0]: unexpected key "extra"');
  });

  it.each([
    ["a negative wall time", "wall", -1],
    ["a wall time that is not whole", "wall", 1.5],
    ["a wall time that is not a safe number", "wall", 2 ** 53],
    ["a counter that is a string", "counter", "3"],
    ["a counter that is negative", "counter", -2],
    ["a device name that is a number", "node", 7],
  ])("refuses a stamp with %s", (_name, key, value) => {
    expect(errorOf(damaged((doc) => (doc.frontier[0][key] = value)))).toMatch(new RegExp(`^\\$\\.frontier\\[0\\]\\.${key}: must be`));
  });

  it("refuses two stamps from one device", () => {
    expect(errorOf(damaged((doc) => doc.frontier.push({ ...doc.frontier[1] })))).toMatch(/^\$\.frontier\[2\]\.node: is not after the one before it/);
  });

  it("refuses stamps out of order of the devices' names", () => {
    expect(errorOf(damaged((doc) => doc.frontier.reverse()))).toMatch(/^\$\.frontier\[1\]\.node: is not after the one before it/);
  });
});

describe("decodeChecklist: a frontier that does not fit the checklist", () => {
  it("refuses a frontier that is empty when the checklist is not", () => {
    expect(errorOf(damaged((doc) => (doc.frontier = [])))).toMatch(
      /^\$\.frontier: is behind "(phone|laptop)" at \d+:\d+:(phone|laptop), which the checklist holds$/,
    );
  });

  it("refuses a frontier with no stamp from one of the devices in the checklist, and names that device", () => {
    // The stamps are in order of the devices' names, so the first is the laptop's.
    expect(errorOf(damaged((doc) => doc.frontier.splice(0, 1)))).toMatch(/^\$\.frontier: is behind "laptop" at 6000:/);
    expect(errorOf(damaged((doc) => doc.frontier.splice(1, 1)))).toMatch(/^\$\.frontier: is behind "phone" at 5000:/);
  });

  it("refuses a stamp that is one counter behind the checklist's newest from that device", () => {
    const newestOfLaptop = frontierOf(sample()).get("laptop") as Hlc;
    const error = errorOf(
      damaged((doc) => {
        const entry = doc.frontier.find((stamp: Hlc) => stamp.node === "laptop");
        entry.counter = newestOfLaptop.counter - 1;
      }),
    );
    expect(error).toMatch(/^\$\.frontier: is behind "laptop"/);
  });

  it("takes a stamp exactly as far on as the checklist's newest, and one that is further", () => {
    const state = sample();
    const exact = encodeSaved(state, frontierOf(state));
    expect(decodeChecklist(exact).ok).toBe(true);
    const further = damaged((doc) => (doc.frontier[0].wall += 1), observe(frontierOf(state), stamp("zzz", 1)));
    expect(errorOf(further)).toMatch(/^\$\.digest:/);
  });
});

describe("decodeChecklist: a digest that covers the frontier", () => {
  it("refuses a frontier that was changed to another one that fits, since only the digest can tell", () => {
    const state = sample();
    const text = encodeSaved(state, observe(frontierOf(state), stamp("tablet", 7_000)));
    const doc: Doc = JSON.parse(text);
    const tablet = doc.frontier.find((entry: Hlc) => entry.node === "tablet");
    tablet.wall = 7_001;
    expect(errorOf(JSON.stringify(doc))).toBe("$.digest: does not match the content, so the copy is damaged");
  });

  it("refuses a device that was left out of the frontier though the checklist has no stamps from it", () => {
    const state = sample();
    const text = encodeSaved(state, observe(frontierOf(state), stamp("tablet", 7_000)));
    const doc: Doc = JSON.parse(text);
    doc.frontier = doc.frontier.filter((entry: Hlc) => entry.node !== "tablet");
    expect(errorOf(JSON.stringify(doc))).toBe("$.digest: does not match the content, so the copy is damaged");
  });

  it("refuses a checklist value that was changed", () => {
    expect(errorOf(damaged((doc) => (doc.fields[0][1].text.value = "mild")))).toBe(
      "$.digest: does not match the content, so the copy is damaged",
    );
  });

  it("refuses a version 2 document whose digest is the checklist's own digest", () => {
    const state = sample();
    const doc: Doc = JSON.parse(encodeSaved(state, frontierOf(state)));
    doc.digest = JSON.parse(encodeChecklist(state)).digest;
    expect(errorOf(JSON.stringify(doc))).toBe("$.digest: does not match the content, so the copy is damaged");
  });
});
