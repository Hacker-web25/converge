import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, setDone, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { emptyOrSet } from "../src/orset";

function sample() {
  const clock = new HybridClock("phone", () => 5_000);
  const milk = addItem(emptyChecklist(), clock, "milk");
  const eggs = addItem(milk.state, clock, "eggs");
  return setDone(eggs.state, clock, milk.id, true);
}

// The documents below are hand-edited copies of a real one, so they are plain
// untyped JSON. `any` is deliberate: the point is to put the wrong things in.
type Doc = any;

/** A copy of the sample document with one thing changed. */
function damaged(change: (doc: Doc) => void): string {
  const doc: Doc = JSON.parse(encodeChecklist(sample()));
  change(doc);
  return JSON.stringify(doc);
}

function errorOf(text: string): string {
  const result = decodeChecklist(text);
  if (result.ok) throw new Error("expected the text to be refused");
  return result.error;
}

describe("decodeChecklist: reading good text", () => {
  it("reads back what encodeChecklist wrote", () => {
    const state = sample();
    const result = decodeChecklist(encodeChecklist(state));
    expect(result.ok).toBe(true);
    if (result.ok) expect(canonicalForm(result.state)).toBe(canonicalForm(state));
  });

  it("reads an empty checklist", () => {
    const result = decodeChecklist(encodeChecklist(emptyChecklist()));
    expect(result.ok).toBe(true);
    if (result.ok) expect(canonicalForm(result.state)).toBe(canonicalForm(emptyChecklist()));
  });
});

describe("decodeChecklist: text that is not a checklist document", () => {
  it.each([
    ["nothing at all", ""],
    ["plain words", "milk, eggs, bread"],
    ["a document cut off in the middle", encodeChecklist(sample()).slice(0, 80)],
  ])("refuses %s as not JSON", (_name, text) => {
    expect(errorOf(text)).toMatch(/^\$: not valid JSON/);
  });

  it.each([
    ["null", "null"],
    ["a number", "42"],
    ["a string", '"converge-checklist"'],
    ["an array", "[]"],
  ])("refuses %s in place of the document", (_name, text) => {
    expect(errorOf(text)).toBe("$: must be an object");
  });

  it("refuses another kind of document", () => {
    expect(errorOf(damaged((doc) => (doc.format = "grocery-app")))).toMatch(/^\$\.format: must be/);
  });

  it("refuses a version it does not know, and says which", () => {
    const error = errorOf(damaged((doc) => (doc.version = 6)));
    expect(error).toBe("$.version: unsupported version 6, this reader knows 1, 2, 3, 4 and 5");
  });

  it.each([["the text \"1\"", "1"], ["1.5", 1.5], ["null", null]])("refuses version %s", (_name, version) => {
    expect(errorOf(damaged((doc) => (doc.version = version)))).toMatch(/^\$\.version:/);
  });

  it("refuses a missing key and names it", () => {
    expect(errorOf(damaged((doc) => delete doc.removed))).toBe('$: missing key "removed"');
  });

  it("refuses an extra key and names it", () => {
    expect(errorOf(damaged((doc) => (doc.extra = 1)))).toBe('$: unexpected key "extra"');
  });
});

describe("decodeChecklist: the wrong shape in the right place", () => {
  it("refuses adds that are not an array", () => {
    expect(errorOf(damaged((doc) => (doc.adds = {})))).toBe("$.adds: must be an array");
  });

  it("refuses an add that holds more than a tag and an item id", () => {
    expect(errorOf(damaged((doc) => doc.adds[0].push("extra")))).toBe(
      "$.adds[0]: must hold exactly two elements",
    );
  });

  it("refuses an item with a third element after its registers", () => {
    expect(errorOf(damaged((doc) => doc.fields[0].push("extra")))).toBe(
      "$.fields[0]: must hold exactly two elements",
    );
  });

  it("refuses an add that is not a pair", () => {
    expect(errorOf(damaged((doc) => (doc.adds[0] = ["only-a-tag"])))).toBe(
      "$.adds[0]: must hold exactly two elements",
    );
  });

  it("refuses an add whose tag or item id is not a string", () => {
    expect(errorOf(damaged((doc) => (doc.adds[1][0] = 7)))).toBe("$.adds[1][0]: must be a string");
    expect(errorOf(damaged((doc) => (doc.adds[0][1] = null)))).toBe("$.adds[0][1]: must be a string");
  });

  it("refuses a removal that is not a string", () => {
    expect(errorOf(damaged((doc) => (doc.removed = [doc.adds[0][0], 3])))).toBe(
      "$.removed[1]: must be a string",
    );
  });

  it("refuses an item that is not a pair", () => {
    expect(errorOf(damaged((doc) => (doc.fields[0] = "item")))).toBe("$.fields[0]: must be an array");
  });

  it("refuses an item with a missing or extra register", () => {
    expect(errorOf(damaged((doc) => delete doc.fields[1][1].done))).toBe(
      '$.fields[1][1]: missing key "done"',
    );
    expect(errorOf(damaged((doc) => (doc.fields[0][1].notes = {})))).toBe(
      '$.fields[0][1]: unexpected key "notes"',
    );
  });

  it("refuses text that is not a string and a done flag that is not a boolean", () => {
    expect(errorOf(damaged((doc) => (doc.fields[0][1].text.value = 5)))).toBe(
      "$.fields[0][1].text.value: must be a string",
    );
    expect(errorOf(damaged((doc) => (doc.fields[1][1].done.value = "yes")))).toBe(
      "$.fields[1][1].done.value: must be true or false",
    );
  });
});

describe("decodeChecklist: stamps", () => {
  const where = "$.fields[0][1].text.stamp";

  it.each([
    ["negative", -1],
    ["fractional", 1.5],
    ["too big to hold exactly", 2 ** 53],
    ["null", null],
    ["a string", "1000"],
    ["a boolean", true],
  ])("refuses a wall time that is %s", (_name, wall) => {
    expect(errorOf(damaged((doc) => (doc.fields[0][1].text.stamp.wall = wall)))).toBe(
      `${where}.wall: must be a whole number, 0 or more`,
    );
  });

  it("refuses a counter that is not a whole number from 0 up", () => {
    expect(errorOf(damaged((doc) => (doc.fields[0][1].text.stamp.counter = -3)))).toBe(
      `${where}.counter: must be a whole number, 0 or more`,
    );
  });

  it("refuses a node that is not a string", () => {
    expect(errorOf(damaged((doc) => (doc.fields[0][1].text.stamp.node = 4)))).toBe(
      `${where}.node: must be a string`,
    );
  });

  it("refuses a stamp with a missing or extra part", () => {
    expect(errorOf(damaged((doc) => delete doc.fields[0][1].text.stamp.counter))).toBe(
      `${where}: missing key "counter"`,
    );
    expect(errorOf(damaged((doc) => (doc.fields[0][1].text.stamp.zone = "UTC")))).toBe(
      `${where}: unexpected key "zone"`,
    );
  });

  it("accepts zero for the wall time and the counter", () => {
    const stamp = { wall: 0, counter: 0, node: "a" };
    const state: ChecklistState = {
      items: emptyOrSet(),
      fields: new Map([["x", { text: { value: "t", stamp }, done: { value: false, stamp } }]]),
    };
    expect(decodeChecklist(encodeChecklist(state)).ok).toBe(true);
  });
});

describe("decodeChecklist: it never throws", () => {
  it("copes with very deep nesting", () => {
    const deep = "[".repeat(200_000) + "]".repeat(200_000);
    expect(decodeChecklist(deep).ok).toBe(false);
  });

  it("does not let a __proto__ key through", () => {
    const text = '{"__proto__":{"polluted":true},"format":"converge-checklist"}';
    expect(errorOf(text)).toBe('$: unexpected key "__proto__"');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
