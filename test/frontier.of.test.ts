import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  latestStamp,
  mergeChecklists,
  removeItem,
  setText,
  stampsOf,
  type ChecklistState,
} from "../src/checklist";
import { frontierOf } from "../src/frontier";
import { compareHlc, type Hlc } from "../src/hlc";
import { fixedClock } from "./helpers/lists";
import { simulateChecklist } from "./helpers/checklist-sim";

describe("frontierOf", () => {
  it("is empty for a checklist nothing has touched", () => {
    expect(frontierOf(emptyChecklist()).size).toBe(0);
  });

  it("holds the newest stamp from the one device that wrote", () => {
    // The clock stands still, so one add uses counters 0 (the id), 1 (text), 2 (done) and 3 (the add's tag).
    const { state } = addItem(emptyChecklist(), fixedClock("phone", 1_000), "milk");
    expect([...frontierOf(state)]).toEqual([["phone", { wall: 1_000, counter: 3, node: "phone" }]]);
  });

  it("holds one stamp for each device, and the newest of that device's", () => {
    const phone = fixedClock("phone", 1_000);
    const laptop = fixedClock("laptop", 2_000);
    const milk = addItem(emptyChecklist(), phone, "milk");
    const eggs = addItem(emptyChecklist(), laptop, "eggs");
    const edited = setText(milk.state, phone, milk.id, "oat milk");
    const both = mergeChecklists(edited, eggs.state);
    const frontier = frontierOf(both);
    expect([...frontier.keys()].sort()).toEqual(["laptop", "phone"]);
    // The edit came after the add, so the text register holds the phone's newest stamp.
    expect(frontier.get("phone")).toEqual({ wall: 1_000, counter: 4, node: "phone" });
    expect(frontier.get("laptop")).toEqual({ wall: 2_000, counter: 3, node: "laptop" });
  });

  it("counts a stamp that only an add or a removal marker holds", () => {
    // A hand-made checklist: the registers were written at 1000, but the add has a tag from 5000.
    const phone = fixedClock("phone", 1_000);
    const { state, id } = addItem(emptyChecklist(), phone, "milk");
    const later: ChecklistState = {
      items: { adds: new Map([["5000:0:phone", id]]), removed: new Set(["5000:0:phone"]) },
      fields: state.fields,
    };
    expect(frontierOf(later).get("phone")).toEqual({ wall: 5_000, counter: 0, node: "phone" });
    // Taking the removal marker out changes nothing: the add alone holds the stamp.
    expect(frontierOf({ ...later, items: { adds: later.items.adds, removed: new Set() } }).get("phone")).toEqual({
      wall: 5_000,
      counter: 0,
      node: "phone",
    });
  });

  it("does not forget a device because its item was removed", () => {
    const { state, id } = addItem(emptyChecklist(), fixedClock("phone", 1_000), "milk");
    expect(frontierOf(removeItem(state, id)).get("phone")).toEqual(frontierOf(state).get("phone"));
  });

  it("keys a device by its whole name, whatever characters it has", () => {
    const { state } = addItem(emptyChecklist(), fixedClock("my:phone 2", 1_000), "milk");
    expect([...frontierOf(state).keys()]).toEqual(["my:phone 2"]);
  });

  it("gives the same answer again for the same state, and an equal answer for an equal state", () => {
    const { state } = addItem(emptyChecklist(), fixedClock("phone", 1_000), "milk");
    expect(frontierOf(state)).toBe(frontierOf(state));
    const copy: ChecklistState = { items: state.items, fields: new Map(state.fields) };
    expect(frontierOf(copy)).not.toBe(frontierOf(state));
    expect([...frontierOf(copy)]).toEqual([...frontierOf(state)]);
  });

  it("is made of the newest stamp of each device that is in the checklist, over 100 random histories", () => {
    for (let seed = 0; seed < 100; seed++) {
      const { snapshots } = simulateChecklist(seed, 40);
      for (const state of snapshots) {
        const frontier = frontierOf(state);
        const stamps = [...stampsOf(state)];
        // Nothing is invented: each entry is a stamp from the checklist, filed under its own device.
        for (const [node, stamp] of frontier) {
          expect(stamp.node).toBe(node);
          expect(stamps.some((held) => compareHlc(held, stamp) === 0), `seed ${seed}`).toBe(true);
        }
        // Nothing is missed: no stamp in the checklist is newer than its device's entry.
        for (const stamp of stamps) {
          const entry = frontier.get(stamp.node);
          expect(entry, `seed ${seed}`).toBeDefined();
          expect(compareHlc(entry as Hlc, stamp), `seed ${seed}`).toBeGreaterThanOrEqual(0);
        }
        // The newest of the entries is the newest stamp the checklist has.
        const newest = [...frontier.values()].reduce<Hlc | undefined>(
          (best, stamp) => (best === undefined || compareHlc(stamp, best) > 0 ? stamp : best),
          undefined,
        );
        expect(newest).toEqual(latestStamp(state));
      }
    }
  });
});
