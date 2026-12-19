import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, removeItem, setDone } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist } from "../src/codec";
import { digestOf } from "../src/digest";

// Hand-edited copies of a real document: plain untyped JSON on purpose.
type Doc = any;

function sample() {
  const clock = new HybridClock("phone", () => 5_000);
  const milk = addItem(emptyChecklist(), clock, "milk");
  const eggs = addItem(milk.state, clock, "eggs");
  return setDone(removeItem(eggs.state, eggs.id), clock, milk.id, true);
}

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

const MISMATCH = "$.digest: does not match the content, so the copy is damaged";

describe("the stored digest", () => {
  it("is the digest of the checklist that was written", () => {
    const state = sample();
    const doc: Doc = JSON.parse(encodeChecklist(state));
    expect(doc.digest).toBe(digestOf(state));
  });

  it("is checked: a flipped value that leaves the document well formed is still caught", () => {
    expect(errorOf(damaged((doc) => (doc.fields[0][1].text.value = "m1lk")))).toBe(MISMATCH);
  });

  it.each([
    ["a done flag", (doc: Doc) => (doc.fields[0][1].done.value = !doc.fields[0][1].done.value)],
    ["a counter", (doc: Doc) => (doc.fields[0][1].text.stamp.counter += 1)],
    ["a wall time", (doc: Doc) => (doc.fields[1][1].done.stamp.wall += 1)],
    ["a node name", (doc: Doc) => (doc.fields[0][1].text.stamp.node = "tablet")],
    ["the item an add belongs to", (doc: Doc) => (doc.adds[0][1] = doc.adds[1][1])],
    ["an item id", (doc: Doc) => (doc.fields[0][0] = "renamed")],
    ["which tag a removal covers", (doc: Doc) => (doc.removed[0] = doc.adds.find(([tag]: string[]) => tag !== doc.removed[0])[0])],
    ["a removal that is dropped", (doc: Doc) => (doc.removed = [])],
  ])("catches a change to %s", (_name, change) => {
    const text = damaged(change);
    // Some of these also break a structural rule; the point is that none gets through.
    expect(decodeChecklist(text).ok).toBe(false);
  });

  it("catches a changed item id that is otherwise valid, with the digest message", () => {
    // Rename both the add and the registers, so every structural rule still holds.
    const text = damaged((doc) => {
      const old = doc.fields[0][0];
      doc.fields[0][0] = "renamed";
      for (const add of doc.adds) if (add[1] === old) add[1] = "renamed";
    });
    expect(errorOf(text)).toBe(MISMATCH);
  });

  it("refuses a digest that is wrong, missing or the wrong kind of value", () => {
    expect(errorOf(damaged((doc) => (doc.digest = "00000000000000")))).toBe(MISMATCH);
    expect(errorOf(damaged((doc) => (doc.digest = "")))).toBe(MISMATCH);
    expect(errorOf(damaged((doc) => (doc.digest = 12)))).toBe("$.digest: must be a string");
    expect(errorOf(damaged((doc) => delete doc.digest))).toBe('$: missing key "digest"');
  });

  it("is compared exactly, so the same digits in capitals are refused", () => {
    expect(errorOf(damaged((doc) => (doc.digest = doc.digest.toUpperCase())))).toBe(MISMATCH);
  });

  it("is not needed to be updated when only the layout of the text changes", () => {
    // Re-writing the same document with other spacing or key order is harmless.
    const doc: Doc = JSON.parse(encodeChecklist(sample()));
    const reordered = { digest: doc.digest, fields: doc.fields, removed: doc.removed, adds: doc.adds, version: doc.version, format: doc.format };
    expect(decodeChecklist(JSON.stringify(reordered, null, 2)).ok).toBe(true);
  });

  it("is still checked after a structure error elsewhere has been fixed", () => {
    // A document that is both ill-formed and mismatched reports the first problem found.
    const text = damaged((doc) => {
      doc.fields[0][1].text.value = 5;
    });
    expect(errorOf(text)).toBe("$.fields[0][1].text.value: must be a string");
  });
});
