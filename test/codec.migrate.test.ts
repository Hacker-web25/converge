import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist } from "../src/codec";
import { canonicalForm, digestOf } from "../src/digest";
import { frontierOf, sameFrontier } from "../src/frontier";
import { simulateChecklist } from "./helpers/checklist-sim";
import { V1_EMPTY, V1_MILK, V1_TWO_DEVICES } from "./helpers/v1-documents";

function decoded(text: string) {
  const result = decodeChecklist(text);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe("reading a version 1 document", () => {
  it("still reads what version 1 wrote, and says it was version 1", () => {
    for (const text of [V1_EMPTY, V1_MILK, V1_TWO_DEVICES]) {
      expect(decoded(text).version).toBe(1);
    }
  });

  it("gives an empty frontier for an empty checklist", () => {
    expect(decoded(V1_EMPTY).frontier.size).toBe(0);
  });

  it("works the frontier out from the stamps in the checklist", () => {
    expect([...decoded(V1_MILK).frontier]).toEqual([["phone", { wall: 1_000, counter: 3, node: "phone" }]]);
    const two = decoded(V1_TWO_DEVICES).frontier;
    expect(two.get("phone")).toEqual({ wall: 2_000, counter: 5, node: "phone" });
    expect(two.get("laptop")).toEqual({ wall: 2_000, counter: 3, node: "laptop" });
    expect(two.size).toBe(2);
  });

  it("gives the checklist it always gave: the same items, and the same digest the document carried", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const { state } = addItem(emptyChecklist(), clock, "milk");
    const read = decoded(V1_MILK).state;
    expect(canonicalForm(read)).toBe(canonicalForm(state));
    expect(digestOf(read)).toBe("16f4080e67d2a0");
    expect(digestOf(decoded(V1_TWO_DEVICES).state)).toBe("0d98c6095ad8cf");
    expect(listItems(decoded(V1_TWO_DEVICES).state).map((item) => item.text)).toEqual(["eggs 🥚"]);
  });

  it("reads what the version 1 writer writes today as it read the literal documents", () => {
    // The writer is still used for sync messages, so the literal documents above are what it writes.
    expect(encodeChecklist(decoded(V1_MILK).state)).toBe(V1_MILK);
    expect(encodeChecklist(decoded(V1_TWO_DEVICES).state)).toBe(V1_TWO_DEVICES);
    expect(encodeChecklist(decoded(V1_EMPTY).state)).toBe(V1_EMPTY);
  });

  it("gives the frontier of the checklist for every snapshot of 100 random histories", () => {
    for (let seed = 0; seed < 100; seed++) {
      for (const state of simulateChecklist(seed, 30).snapshots) {
        const result = decoded(encodeChecklist(state));
        expect(result.version, `seed ${seed}`).toBe(1);
        expect(sameFrontier(result.frontier, frontierOf(state)), `seed ${seed}`).toBe(true);
      }
    }
  });

  it("is still refused when it is damaged, with the reason it always gave", () => {
    const flipped = V1_MILK.replace('"value":"milk"', '"value":"mild"');
    expect(decodeChecklist(flipped)).toEqual({ ok: false, error: "$.digest: does not match the content, so the copy is damaged" });
  });
});
