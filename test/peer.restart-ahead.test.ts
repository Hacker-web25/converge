import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { Peer } from "../src/peer";

describe("a Peer started from a checklist it saved with a clock that was ahead", () => {
  it("opens it, and its clock is past every stamp in it", () => {
    // Written by a device whose clock was set a year ahead.
    const yearAhead = 1_000_000 + 365 * 24 * 3_600_000;
    const wrong = new HybridClock("a", () => yearAhead);
    const saved = addItem(emptyChecklist(), wrong, "milk").state;

    // The same device later, with the right time and a limit on drift.
    const clock = new HybridClock("a", () => 1_000_000, { maxDrift: 60_000 });
    const peer = new Peer("a", clock, () => undefined, { state: saved });
    expect(peer.items().map((item) => item.text)).toEqual(["milk"]);
    expect(clock.current().wall).toBe(yearAhead);

    const id = peer.add("eggs");
    expect(peer.items().map((item) => item.id)).toContain(id);
    expect(peer.items().map((item) => item.text)).toEqual(["milk", "eggs"]);
  });
});
