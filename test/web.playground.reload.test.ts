import { describe, expect, it } from "vitest";
import { playground, texts } from "./helpers/playground";

/** Open the page again over the same storage, as a reload does. */
function reopen(from: ReturnType<typeof playground>, seed = 99, extra = {}) {
  return playground(seed, { storage: from.storage, ...extra }).app;
}

describe("Playground: reloading the page", () => {
  it("brings back both devices' lists", () => {
    const before = playground();
    before.app.add("phone", "milk");
    before.app.add("laptop", "eggs");
    before.app.advance(5_000);
    const after = reopen(before);
    expect(texts(after, "phone")).toEqual(texts(before.app, "phone"));
    expect(texts(after, "laptop")).toEqual(texts(before.app, "laptop"));
    expect(after.view().devices.map((d) => d.digest)).toEqual(before.app.view().devices.map((d) => d.digest));
    expect(after.view().inSync).toBe(true);
  });

  it("brings back ticks, edits, removed items and their restore", () => {
    const before = playground();
    const milk = before.app.add("phone", "milk")!;
    const eggs = before.app.add("phone", "eggs")!;
    before.app.setDone("phone", milk, true);
    before.app.setText("phone", milk, "oat milk");
    before.app.remove("phone", eggs);
    before.app.advance(5_000);
    const after = reopen(before);
    expect(after.view().devices[0]!.items).toEqual([{ id: milk, text: "oat milk", done: true }]);
    expect(after.view().devices[0]!.removed).toEqual([{ id: eggs, text: "eggs", done: false }]);
    expect(after.restore("phone", eggs)).toBe(true);
    expect(texts(after, "phone")).toEqual(["oat milk", "eggs"]);
  });

  it("keeps a change that never left the device, and sends it once the page runs", () => {
    const before = playground();
    before.app.setOnline("phone", false);
    before.app.add("phone", "milk");
    before.app.advance(5_000);
    const after = reopen(before); // the page opens with both devices online
    expect(texts(after, "laptop")).toEqual([]);
    expect(after.view().inSync).toBe(false);
    after.advance(5_000);
    expect(texts(after, "laptop")).toEqual(["milk"]);
    expect(after.view().inSync).toBe(true);
  });

  it("lets an edit made after the reload beat an earlier one, even if the new clock reads earlier", () => {
    const hour = 3_600_000;
    const before = playground(1, { now: () => 1_700_000_000_000 });
    const id = before.app.add("phone", "milk")!;
    before.app.setText("phone", id, "whole milk");
    before.app.advance(5_000);
    const after = reopen(before, 5, { now: () => 1_700_000_000_000 - hour });
    after.setText("phone", id, "oat milk");
    after.advance(5_000);
    expect(texts(after, "phone")).toEqual(["oat milk"]);
    expect(texts(after, "laptop")).toEqual(["oat milk"]);
  });

  it("never gives a new item the id of an old one, even if the new clock reads earlier", () => {
    const before = playground(1, { now: () => 1_700_000_000_000 });
    const first = before.app.add("phone", "milk")!;
    before.app.advance(5_000);
    const after = reopen(before, 5, { now: () => 1_000 }); // a clock reset to 1970
    const second = after.add("phone", "eggs")!;
    expect(second).not.toBe(first);
    after.advance(5_000);
    expect(texts(after, "laptop")).toEqual(["milk", "eggs"]);
  });

  it("recovers a device whose saved copy was damaged, and says so", () => {
    const before = playground();
    before.app.add("phone", "milk");
    before.app.advance(5_000);
    before.app.damageCopy("phone", 0);
    const after = reopen(before);
    expect(texts(after, "phone")).toEqual(["milk"]);
    expect(after.view().log.map((e) => e.text)).toContain(
      "phone loaded 1 item; one saved copy was damaged and the other was enough",
    );
  });

  it("opens empty, and fills in from the other device, when one device's copies are all damaged", () => {
    const before = playground();
    before.app.add("phone", "milk");
    before.app.advance(5_000);
    before.app.damageCopy("phone", 0);
    before.app.damageCopy("phone", 1);
    const after = reopen(before);
    expect(texts(after, "phone")).toEqual([]);
    expect(texts(after, "laptop")).toEqual(["milk"]);
    after.advance(5_000);
    expect(texts(after, "phone")).toEqual(["milk"]);
  });

  it("does not mix up two playgrounds that share a storage under different names", () => {
    const shared = playground(1, { namespace: "one" });
    shared.app.add("phone", "milk");
    const other = playground(2, { namespace: "two", storage: shared.storage });
    expect(texts(other.app, "phone")).toEqual([]);
    other.app.add("phone", "eggs");
    const backToOne = playground(3, { namespace: "one", storage: shared.storage });
    expect(texts(backToOne.app, "phone")).toEqual(["milk"]);
  });

  it("starts from a clean page when the storage is empty", () => {
    const { app } = playground();
    expect(app.view().devices.map((d) => d.items.length)).toEqual([0, 0]);
    expect(app.view().log).toEqual([]);
  });

  it("refuses to open when the storage cannot be read", () => {
    const before = playground();
    before.app.add("phone", "milk");
    before.storage.broken = new Error("SecurityError: access denied");
    expect(() => reopen(before)).toThrow(/access denied/);
  });
});
