import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  listItems,
  mergeChecklists,
  removeItem,
  setText,
  type ChecklistState,
} from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { emptyOrSet } from "../src/orset";

// Hand-edited copies of a real document: plain untyped JSON on purpose.
type Doc = any;

function sample() {
  const clock = new HybridClock("phone", () => 5_000);
  const milk = addItem(emptyChecklist(), clock, "milk");
  const eggs = addItem(milk.state, clock, "eggs");
  return { state: removeItem(eggs.state, eggs.id), milkId: milk.id, eggsId: eggs.id };
}

function damaged(change: (doc: Doc) => void): string {
  const doc: Doc = JSON.parse(encodeChecklist(sample().state));
  change(doc);
  return JSON.stringify(doc);
}

function errorOf(text: string): string {
  const result = decodeChecklist(text);
  if (result.ok) throw new Error("expected the text to be refused");
  return result.error;
}

describe("decodeChecklist: tags", () => {
  it.each([
    ["not a tag at all", "milk"],
    ["missing its node", "1000:3"],
    ["with a leading zero", "01000:3:phone"],
    ["with a sign", "+1000:3:phone"],
    ["in exponent form", "1e3:3:phone"],
    ["too big to hold exactly", "9007199254740993:0:phone"],
    ["with a fraction", "1000.5:3:phone"],
    ["with spaces", " 1000:3:phone"],
  ])("refuses an add tag that is %s", (_name, tag) => {
    expect(errorOf(damaged((doc) => (doc.adds[0][0] = tag)))).toBe(
      "$.adds[0][0]: is not a tag as this program writes them",
    );
  });

  it.each([
    ["a wall time of 2^53, which is written exactly but is not a safe integer", "9007199254740992:0:phone"],
    ["a counter of 2^53", "1000:9007199254740992:phone"],
  ])("refuses an add tag with %s", (_name, tag) => {
    expect(errorOf(damaged((doc) => (doc.adds[0][0] = tag)))).toBe(
      "$.adds[0][0]: is not a tag as this program writes them",
    );
  });

  it("accepts the biggest safe wall time and counter in a tag", () => {
    const biggest = `${Number.MAX_SAFE_INTEGER}:${Number.MAX_SAFE_INTEGER}:phone`;
    const text = damaged((doc) => (doc.adds[0][0] = biggest));
    // The digest no longer matches, but the tag itself must pass every check before that.
    expect(errorOf(text)).toBe("$.digest: does not match the content, so the copy is damaged");
  });

  it("accepts a node id with colons, spaces or nothing at all", () => {
    for (const node of ["a:b:c", "my phone", ""]) {
      const clock = new HybridClock(node, () => 5_000);
      const { state } = addItem(emptyChecklist(), clock, "milk");
      const result = decodeChecklist(encodeChecklist(state));
      expect(result.ok, `node "${node}"`).toBe(true);
    }
  });
});

describe("decodeChecklist: duplicates", () => {
  it("refuses a tag added twice", () => {
    expect(errorOf(damaged((doc) => doc.adds.push([...doc.adds[0]])))).toBe("$.adds[2][0]: appears twice");
  });

  it("refuses a removal listed twice", () => {
    const text = damaged((doc) => {
      expect(doc.removed).toHaveLength(1);
      doc.removed.push(doc.removed[0]);
    });
    expect(errorOf(text)).toBe("$.removed[1]: appears twice");
  });

  it("refuses an item listed twice", () => {
    expect(errorOf(damaged((doc) => doc.fields.push(doc.fields[0])))).toBe("$.fields[2][0]: appears twice");
  });
});

describe("decodeChecklist: things no sequence of edits can produce", () => {
  it("refuses a removal of a tag that was never added", () => {
    expect(errorOf(damaged((doc) => doc.removed.push("1:0:ghost")))).toBe(
      "$.removed[1]: removes a tag that was never added",
    );
  });

  it("refuses an add of an item that has no registers", () => {
    const { milkId } = sample();
    const text = damaged((doc) => {
      doc.fields = doc.fields.filter(([id]: [string]) => id !== milkId);
    });
    expect(errorOf(text)).toMatch(/^\$\.adds\[\d\]\[1\]: adds an item that has no registers$/);
  });

  it("accepts registers whose item nothing adds any more", () => {
    // Registers outlive adds (they are kept so a removed item can come back), so
    // this is a state a later cleanup of old removals could legitimately leave.
    const outlived: ChecklistState = { items: emptyOrSet(), fields: sample().state.fields };
    const result = decodeChecklist(encodeChecklist(outlived));
    expect(result.ok).toBe(true);
    if (result.ok) expect(listItems(result.state)).toEqual([]);
  });
});

describe("decodeChecklist: states made by real edits are always accepted", () => {
  it("accepts removed items, restored items and merged histories", () => {
    const phone = new HybridClock("phone", () => 1_000);
    const laptop = new HybridClock("laptop", () => 900);
    let a: ChecklistState = emptyChecklist();
    const milk = addItem(a, phone, "milk");
    a = milk.state;
    const b = mergeChecklists(emptyChecklist(), a);
    const edited = setText(b, laptop, milk.id, "oat milk");
    const merged = mergeChecklists(removeItem(a, milk.id), edited);
    for (const state of [a, b, edited, merged]) {
      const result = decodeChecklist(encodeChecklist(state));
      expect(result.ok).toBe(true);
      if (result.ok) expect(canonicalForm(result.state)).toBe(canonicalForm(state));
    }
  });
});
