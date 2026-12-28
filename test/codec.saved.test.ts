import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, removeItem, setText } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { SAVED_VERSION, encodeChecklist, encodeSaved } from "../src/codec";
import { digestOf } from "../src/digest";
import { emptyFrontier, frontierOf, mergeFrontiers, observe, type Frontier } from "../src/frontier";
import type { Hlc } from "../src/hlc";

function clock(node: string, wall = 1_000): HybridClock {
  return new HybridClock(node, () => wall);
}

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

function parsed(text: string): Record<string, unknown> & { frontier: Hlc[]; digest: string } {
  return JSON.parse(text);
}

describe("encodeSaved", () => {
  it("is version 2, and the version of a checklist on its own is still 1", () => {
    expect(SAVED_VERSION).toBe(2);
  });

  it("writes an empty checklist with an empty frontier", () => {
    expect(encodeSaved(emptyChecklist(), emptyFrontier())).toBe(
      '{"format":"converge-checklist","version":2,"adds":[],"removed":[],"fields":[],' +
        '"frontier":[],"digest":"08ceb1235d69fb"}',
    );
  });

  it("writes one item with its frontier, which has the device's newest stamp", () => {
    // Stored data has to stay readable, so the exact text is pinned here. The layout up to the
    // frontier is the one `encodeChecklist` pins for the same item.
    const { state } = addItem(emptyChecklist(), clock("phone"), "milk");
    expect(encodeSaved(state, frontierOf(state))).toBe(
      '{"format":"converge-checklist","version":2,' +
        '"adds":[["1000:3:phone","1000:0:phone"]],"removed":[],' +
        '"fields":[["1000:0:phone",{' +
        '"text":{"value":"milk","stamp":{"wall":1000,"counter":1,"node":"phone"}},' +
        '"done":{"value":false,"stamp":{"wall":1000,"counter":2,"node":"phone"}}}]],' +
        '"frontier":[{"wall":1000,"counter":3,"node":"phone"}],' +
        '"digest":"1559a4e3ca01b6"}',
    );
  });

  it("writes the checklist exactly as version 1 does, so only the version, the frontier and the digest differ", () => {
    const phone = clock("phone", 1_000);
    const milk = addItem(emptyChecklist(), phone, "milk");
    const state = removeItem(setText(milk.state, phone, milk.id, "oat milk"), milk.id);
    const saved = parsed(encodeSaved(state, frontierOf(state)));
    const plain = parsed(encodeChecklist(state));
    expect(saved.adds).toEqual(plain.adds);
    expect(saved.removed).toEqual(plain.removed);
    expect(saved.fields).toEqual(plain.fields);
    expect(saved.version).toBe(2);
    expect(plain.version).toBe(1);
  });

  it("writes a device the checklist does not mention, as a frontier that is ahead of the checklist may have", () => {
    const { state } = addItem(emptyChecklist(), clock("phone"), "milk");
    const ahead = observe(observe(frontierOf(state), stamp("laptop", 7_000, 2)), stamp("Zed", 9_000));
    // Sorted by code unit, as everything else is, so "Zed" comes before "laptop".
    expect(parsed(encodeSaved(state, ahead)).frontier).toEqual([
      stamp("Zed", 9_000),
      stamp("laptop", 7_000, 2),
      stamp("phone", 1_000, 3),
    ]);
  });

  it("writes a device's newest stamp when the frontier is ahead of what the checklist holds from it", () => {
    const { state } = addItem(emptyChecklist(), clock("phone"), "milk");
    const ahead = observe(frontierOf(state), stamp("phone", 5_000, 0));
    expect(parsed(encodeSaved(state, ahead)).frontier).toEqual([stamp("phone", 5_000, 0)]);
  });

  it("gives the same text for the same frontier however it was built", () => {
    const phone = addItem(emptyChecklist(), clock("phone", 1_000), "milk").state;
    const laptop = addItem(emptyChecklist(), clock("laptop", 2_000), "eggs").state;
    const state = mergeChecklists(phone, laptop);
    const oneWay = mergeFrontiers(frontierOf(phone), frontierOf(laptop));
    const otherWay = mergeFrontiers(frontierOf(laptop), frontierOf(phone));
    expect(encodeSaved(state, oneWay)).toBe(encodeSaved(state, otherWay));
    expect(encodeSaved(state, oneWay)).toBe(encodeSaved(state, frontierOf(state)));
  });

  it("changes the digest when only the frontier changes, and not the checklist's own digest", () => {
    const { state } = addItem(emptyChecklist(), clock("phone"), "milk");
    const base = frontierOf(state);
    const ahead = observe(base, stamp("laptop", 7_000));
    const aheadMore = observe(base, stamp("laptop", 7_001));
    const digests = [base, ahead, aheadMore].map((frontier) => parsed(encodeSaved(state, frontier)).digest);
    expect(new Set(digests).size).toBe(3);
    expect(digests).not.toContain(digestOf(state));
    for (const digest of digests) expect(digest).toMatch(/^[0-9a-f]{14}$/);
  });

  it("refuses a frontier that is behind a stamp in the checklist, because it could not be read back", () => {
    const { state } = addItem(emptyChecklist(), clock("phone"), "milk");
    expect(() => encodeSaved(state, emptyFrontier())).toThrow(RangeError);
    expect(() => encodeSaved(state, observe(emptyFrontier(), stamp("phone", 1_000, 2)))).toThrow(
      /frontier is behind a stamp in the checklist/,
    );
    // A frontier with the right devices but one stamp short is behind too.
    const twoDevices = mergeChecklists(state, addItem(emptyChecklist(), clock("laptop", 2_000), "eggs").state);
    const missingOne: Frontier = observe(emptyFrontier(), stamp("phone", 1_000, 3));
    expect(() => encodeSaved(twoDevices, missingOne)).toThrow(RangeError);
  });
});
