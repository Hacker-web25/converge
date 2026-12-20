import { describe, expect, it } from "vitest";
import { DEVICES, LOG_LIMIT, MAX_TEXT_LENGTH } from "../src/web/playground";
import { playground, texts } from "./helpers/playground";

describe("Playground", () => {
  it("starts with a phone and a laptop, both empty", () => {
    const { app } = playground();
    expect(DEVICES).toEqual(["phone", "laptop"]);
    expect(app.view().devices.map((d) => d.name)).toEqual(["phone", "laptop"]);
    expect(app.view().devices.every((d) => d.items.length === 0)).toBe(true);
  });

  it("shows an added item on the device it was added on at once", () => {
    const { app } = playground();
    const id = app.add("phone", "milk");
    expect(id).toBeDefined();
    expect(app.view().devices[0]!.items).toEqual([{ id, text: "milk", done: false }]);
    expect(texts(app, "laptop")).toEqual([]);
  });

  it("shows it on the other device once time has passed", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.advance(5_000);
    expect(texts(app, "laptop")).toEqual(["milk"]);
  });

  it("does not show it on the other device before the network could have carried it", () => {
    const { app } = playground(2, { network: { minDelay: 400, maxDelay: 400 } });
    app.add("phone", "milk");
    app.advance(100);
    expect(texts(app, "laptop")).toEqual([]);
  });

  it("trims the text, and ignores text that is empty or only spaces", () => {
    const { app } = playground();
    expect(app.add("phone", "   ")).toBeUndefined();
    expect(app.add("phone", "")).toBeUndefined();
    app.add("phone", "  eggs  ");
    expect(texts(app, "phone")).toEqual(["eggs"]);
  });

  it("lists items oldest first, whichever device they were added on", () => {
    const { app } = playground();
    app.add("phone", "one");
    app.advance(3_000);
    app.add("laptop", "two");
    app.advance(3_000);
    app.add("phone", "three");
    app.advance(3_000);
    expect(texts(app, "phone")).toEqual(["one", "two", "three"]);
    expect(texts(app, "laptop")).toEqual(["one", "two", "three"]);
  });

  it("keeps what each device saved in the storage it was given, under the namespace", () => {
    const { app, storage } = playground(3, { namespace: "lists" });
    app.add("phone", "milk");
    expect([...storage.items.keys()].sort()).toEqual(["lists:phone:0", "lists:phone:1"]);
  });

  it("treats a negative or fractional amount of time sensibly", () => {
    const { app } = playground();
    expect(() => app.advance(-5)).not.toThrow();
    expect(() => app.advance(12.7)).not.toThrow();
  });
});

describe("Playground: editing", () => {
  it("changes an item's text on the device, then on the other one", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.advance(3_000);
    expect(app.setText("laptop", id, "oat milk")).toBe(true);
    expect(texts(app, "laptop")).toEqual(["oat milk"]);
    app.advance(3_000);
    expect(texts(app, "phone")).toEqual(["oat milk"]);
  });

  it("ticks an item and unticks it again", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    expect(app.setDone("phone", id, true)).toBe(true);
    expect(app.view().devices[0]!.items[0]!.done).toBe(true);
    expect(app.setDone("phone", id, false)).toBe(true);
    expect(app.view().devices[0]!.items[0]!.done).toBe(false);
  });

  it("flips an item with toggle", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.toggle("phone", id);
    expect(app.view().devices[0]!.items[0]!.done).toBe(true);
    app.toggle("phone", id);
    expect(app.view().devices[0]!.items[0]!.done).toBe(false);
  });

  it("removes an item from one device, and then from the other", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.advance(3_000);
    expect(app.remove("laptop", id)).toBe(true);
    expect(texts(app, "laptop")).toEqual([]);
    app.advance(3_000);
    expect(texts(app, "phone")).toEqual([]);
  });

  it("reports no change, and makes none, for text that is empty or already there", () => {
    const { app, storage } = playground();
    const id = app.add("phone", "milk")!;
    const writes = storage.writes;
    expect(app.setText("phone", id, "milk")).toBe(false);
    expect(app.setText("phone", id, "  milk ")).toBe(false);
    expect(app.setText("phone", id, "   ")).toBe(false);
    expect(app.setDone("phone", id, false)).toBe(false);
    expect(storage.writes).toBe(writes); // nothing was saved, so nothing was stamped
    expect(texts(app, "phone")).toEqual(["milk"]);
  });

  it("ignores an edit to an item the device does not show", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.advance(3_000);
    app.remove("phone", id);
    expect(app.setText("phone", id, "oat milk")).toBe(false);
    expect(app.setDone("phone", id, true)).toBe(false);
    expect(app.toggle("phone", id)).toBe(false);
    expect(app.remove("phone", id)).toBe(false);
    expect(app.setText("laptop", "no such item", "x")).toBe(false);
  });

  it("trims edited text", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.setText("phone", id, "  oat milk  ");
    expect(texts(app, "phone")).toEqual(["oat milk"]);
  });
});

describe("Playground: removed items", () => {
  function removedTexts(app: Parameters<typeof texts>[0], device: "phone" | "laptop"): string[] {
    return app
      .view()
      .devices.find((d) => d.name === device)!
      .removed.map((item) => item.text);
  }

  it("lists a removed item as removed, with its text and tick", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.setDone("phone", id, true);
    app.remove("phone", id);
    const phone = app.view().devices[0]!;
    expect(phone.items).toEqual([]);
    expect(phone.removed).toEqual([{ id, text: "milk", done: true }]);
  });

  it("lists it as removed on the other device too, once it has heard", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.advance(3_000);
    app.remove("phone", id);
    app.advance(3_000);
    expect(removedTexts(app, "laptop")).toEqual(["milk"]);
  });

  it("brings an item back with its latest text, and on the other device too", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.advance(3_000);
    app.setText("laptop", id, "oat milk");
    app.remove("laptop", id);
    app.advance(3_000);
    expect(app.restore("phone", id)).toBe(true);
    expect(texts(app, "phone")).toEqual(["oat milk"]);
    expect(removedTexts(app, "phone")).toEqual([]);
    app.advance(3_000);
    expect(texts(app, "laptop")).toEqual(["oat milk"]);
  });

  it("restores nothing for an item that is on the list, or that was never there", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    expect(app.restore("phone", id)).toBe(false);
    expect(app.restore("phone", "never heard of it")).toBe(false);
  });

  it("lists removed items oldest first", () => {
    const { app } = playground();
    const first = app.add("phone", "first")!;
    const second = app.add("phone", "second")!;
    app.remove("phone", second);
    app.remove("phone", first);
    expect(removedTexts(app, "phone")).toEqual(["first", "second"]);
  });
});

describe("Playground: going offline", () => {
  const laptopTexts = (app: Parameters<typeof texts>[0]) => texts(app, "laptop");

  it("starts with both devices online", () => {
    const { app } = playground();
    expect(app.view().devices.map((d) => d.online)).toEqual([true, true]);
  });

  it("keeps an offline device's edits to itself, and still takes them", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.add("phone", "milk");
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual(["milk"]);
    expect(laptopTexts(app)).toEqual([]);
  });

  it("catches up once the device is back", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.add("phone", "milk");
    app.advance(10_000);
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(laptopTexts(app)).toEqual(["milk"]);
  });

  it("holds the other device's edits back from an offline device", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.add("laptop", "eggs");
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual([]);
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual(["eggs"]);
  });

  it("reports whether the switch changed anything", () => {
    const { app } = playground();
    expect(app.setOnline("phone", true)).toBe(false);
    expect(app.setOnline("phone", false)).toBe(true);
    expect(app.setOnline("phone", false)).toBe(false);
    expect(app.setOnline("phone", true)).toBe(true);
  });

  it("shows which device is offline", () => {
    const { app } = playground();
    app.setOnline("laptop", false);
    expect(app.view().devices.map((d) => d.online)).toEqual([true, false]);
  });

  it("stays cut off while either device is offline, and reconnects only when both are back", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.setOnline("laptop", false);
    app.add("phone", "milk");
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(laptopTexts(app)).toEqual([]); // the laptop is still offline
    app.setOnline("laptop", true);
    app.advance(10_000);
    expect(laptopTexts(app)).toEqual(["milk"]);
  });

  it("loses a message that was on its way when the device went offline, then recovers", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.setOnline("laptop", false); // before anything could arrive
    app.advance(10_000);
    expect(laptopTexts(app)).toEqual([]);
    app.setOnline("laptop", true);
    app.advance(10_000);
    expect(laptopTexts(app)).toEqual(["milk"]);
  });
});

describe("Playground: edits made while apart", () => {
  function apart() {
    const made = playground();
    const id = made.app.add("phone", "milk")!;
    made.app.advance(3_000);
    made.app.setOnline("phone", false);
    return { ...made, id };
  }

  function state(app: Parameters<typeof texts>[0], device: "phone" | "laptop") {
    return app.view().devices.find((d) => d.name === device)!.items;
  }

  it("keeps both a text edit and a tick made on different devices", () => {
    const { app, id } = apart();
    app.setText("phone", id, "oat milk");
    app.setDone("laptop", id, true);
    app.setOnline("phone", true);
    app.advance(10_000);
    for (const device of ["phone", "laptop"] as const) {
      expect(state(app, device)).toEqual([{ id, text: "oat milk", done: true }]);
    }
  });

  it("settles the same item edited on both devices the same way on both", () => {
    const { app, id } = apart();
    app.setText("phone", id, "oat milk");
    app.setText("laptop", id, "soy milk");
    app.setOnline("phone", true);
    app.advance(10_000);
    const phone = state(app, "phone")[0]!.text;
    expect(["oat milk", "soy milk"]).toContain(phone);
    expect(state(app, "laptop")[0]!.text).toBe(phone);
  });

  it("lets the edit made later win", () => {
    const { app, id } = apart();
    app.setText("phone", id, "oat milk");
    app.advance(1_000); // the laptop's edit is the later one
    app.setText("laptop", id, "soy milk");
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual(["soy milk"]);
  });

  it("removes an item on both devices if one removed it and the other did not touch it", () => {
    const { app, id } = apart();
    app.remove("phone", id);
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(texts(app, "laptop")).toEqual([]);
  });

  it("brings back the item when one device restored it while the other removed it", () => {
    const { app, id } = apart();
    app.remove("phone", id);
    app.remove("laptop", id);
    app.restore("laptop", id);
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual(["milk"]);
    expect(texts(app, "laptop")).toEqual(["milk"]);
  });

  it("keeps an item the phone removed when the laptop edits it, with the laptop's text", () => {
    // Removal only covers the adds the phone had seen, and an edit is not an add:
    // the item stays removed, but the new text is waiting for a restore.
    const { app, id } = apart();
    app.remove("phone", id);
    app.setText("laptop", id, "oat milk");
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual([]);
    expect(app.view().devices[0]!.removed.map((i) => i.text)).toEqual(["oat milk"]);
  });
});

describe("Playground: restart", () => {
  it("brings a device back with everything it had", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.setDone("phone", id, true);
    app.advance(3_000);
    expect(app.restart("phone")).toBe("ok");
    expect(app.view().devices[0]!.items).toEqual([{ id, text: "milk", done: true }]);
  });

  it("reports a first start as fresh", () => {
    const { app } = playground();
    expect(app.restart("phone")).toBe("fresh");
    expect(texts(app, "phone")).toEqual([]);
  });

  it("keeps an edit that was never sent, and sends it once the device is back", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.add("phone", "milk");
    app.restart("phone");
    expect(texts(app, "phone")).toEqual(["milk"]);
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(texts(app, "laptop")).toEqual(["milk"]);
  });

  it("leaves the device offline if it was offline", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.restart("phone");
    expect(app.view().devices[0]!.online).toBe(false);
    app.add("laptop", "eggs");
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual([]);
  });

  it("lets a message that was on its way reach the new device", () => {
    const { app } = playground();
    app.add("laptop", "eggs");
    app.restart("phone"); // before the message arrives
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual(["eggs"]);
  });

  it("makes an edit after a restart with the clock far behind win over the earlier one", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.setText("phone", id, "whole milk");
    app.advance(3_000);
    app.restart("phone", 3_600_000); // an hour behind
    app.setText("phone", id, "oat milk");
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual(["oat milk"]);
    expect(texts(app, "laptop")).toEqual(["oat milk"]);
  });

  it("gives an item added after a restart with the clock behind an id of its own", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.restart("phone", 3_600_000);
    app.add("phone", "eggs");
    app.advance(10_000);
    expect(texts(app, "laptop")).toEqual(["milk", "eggs"]);
  });

  it("refuses a negative or non-finite clock offset", () => {
    const { app } = playground();
    expect(() => app.restart("phone", -1)).toThrow(RangeError);
    expect(() => app.restart("phone", Number.NaN)).toThrow(RangeError);
  });
});

describe("Playground: a damaged copy", () => {
  it("is recovered from the other copy on restart", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.damageCopy("phone", 0);
    expect(texts(app, "phone")).toEqual(["milk"]); // memory is untouched until it restarts
    expect(app.restart("phone")).toBe("recovered");
    expect(app.view().devices[0]!.items).toEqual([{ id, text: "milk", done: false }]);
  });

  it("works whichever copy is damaged", () => {
    for (const copy of [0, 1]) {
      const { app } = playground();
      app.add("phone", "milk");
      app.damageCopy("phone", copy);
      expect(app.restart("phone")).toBe("recovered");
      expect(texts(app, "phone")).toEqual(["milk"]);
    }
  });

  it("is repaired by the next change, so a second restart is clean", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.damageCopy("phone", 0);
    app.restart("phone");
    app.add("phone", "eggs");
    expect(app.restart("phone")).toBe("ok");
    expect(texts(app, "phone")).toEqual(["milk", "eggs"]);
  });

  it("starts the device empty if every copy is damaged, then fills it from the other device", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.advance(10_000);
    app.damageCopy("phone", 0);
    app.damageCopy("phone", 1);
    expect(app.restart("phone")).toBe("unreadable");
    expect(texts(app, "phone")).toEqual([]);
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual(["milk"]);
  });

  it("loses the changes that were not sent anywhere when every copy is damaged", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.add("phone", "milk");
    app.damageCopy("phone", 0);
    app.damageCopy("phone", 1);
    app.restart("phone");
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(texts(app, "phone")).toEqual([]);
    expect(texts(app, "laptop")).toEqual([]);
  });

  it("can damage a device that never saved anything, which reads back as unreadable", () => {
    const { app } = playground();
    app.damageCopy("phone", 0);
    expect(app.restart("phone")).toBe("unreadable");
    expect(texts(app, "phone")).toEqual([]);
  });

  it("refuses a copy number the device does not have", () => {
    const { app } = playground();
    expect(() => app.damageCopy("phone", 2)).toThrow(RangeError);
    expect(() => app.damageCopy("phone", -1)).toThrow(RangeError);
    expect(() => app.damageCopy("phone", 0.5)).toThrow(RangeError);
  });
});

describe("Playground: when storage fails", () => {
  const error = (app: Parameters<typeof texts>[0]) => app.view().error;

  it("starts without an error", () => {
    const { app } = playground();
    expect(error(app)).toBeUndefined();
  });

  it("does not add an item that could not be saved, and says why", () => {
    const { app, storage } = playground();
    storage.quota = 0;
    expect(app.add("phone", "milk")).toBeUndefined();
    expect(texts(app, "phone")).toEqual([]);
    expect(error(app)).toContain("phone");
    expect(error(app)).toContain("storage is full");
  });

  it("sends nothing that was not saved", () => {
    const { app, storage } = playground();
    storage.quota = 0;
    app.add("phone", "milk");
    app.advance(10_000);
    expect(texts(app, "laptop")).toEqual([]);
  });

  it("keeps an item as it was when an edit could not be saved", () => {
    const { app, storage } = playground();
    const id = app.add("phone", "milk")!;
    storage.quota = 1; // nothing more fits
    expect(app.setText("phone", id, "oat milk")).toBe(false);
    expect(app.setDone("phone", id, true)).toBe(false);
    expect(app.remove("phone", id)).toBe(false);
    expect(app.view().devices[0]!.items).toEqual([{ id, text: "milk", done: false }]);
    expect(error(app)).toContain("storage is full");
  });

  it("clears the error when a later change works", () => {
    const { app, storage } = playground();
    storage.quota = 0;
    app.add("phone", "milk");
    storage.quota = Number.POSITIVE_INFINITY;
    expect(app.add("phone", "milk")).toBeDefined();
    expect(error(app)).toBeUndefined();
  });

  it("keeps the error through changes that do nothing", () => {
    const { app, storage } = playground();
    const id = app.add("phone", "milk")!;
    storage.quota = 1;
    app.setText("phone", id, "oat milk");
    app.setText("phone", id, "milk"); // same text: nothing to do
    app.add("phone", "   "); // nothing to add
    expect(error(app)).toContain("storage is full");
  });

  it("reports storage that throws on every call", () => {
    const { app, storage } = playground();
    const id = app.add("phone", "milk")!;
    storage.broken = new Error("SecurityError: access denied");
    expect(app.add("phone", "eggs")).toBeUndefined();
    expect(app.setDone("phone", id, true)).toBe(false);
    expect(error(app)).toContain("access denied");
  });

  it("refuses text that is too long, without touching storage", () => {
    const { app, storage } = playground();
    const writes = storage.writes;
    expect(app.add("phone", "x".repeat(MAX_TEXT_LENGTH + 1))).toBeUndefined();
    expect(error(app)).toContain(String(MAX_TEXT_LENGTH));
    expect(storage.writes).toBe(writes);
    expect(app.add("phone", "x".repeat(MAX_TEXT_LENGTH))).toBeDefined();
    expect(error(app)).toBeUndefined();
  });

  it("counts characters, not code units, so emoji do not use up the limit twice", () => {
    const { app } = playground();
    expect(app.add("phone", "🥛".repeat(MAX_TEXT_LENGTH))).toBeDefined();
    expect(app.add("phone", "🥛".repeat(MAX_TEXT_LENGTH + 1))).toBeUndefined();
  });

  it("refuses an edit that makes the text too long", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    expect(app.setText("phone", id, "y".repeat(MAX_TEXT_LENGTH + 1))).toBe(false);
    expect(texts(app, "phone")).toEqual(["milk"]);
    expect(error(app)).toContain(String(MAX_TEXT_LENGTH));
  });

  it("does not take in a message it cannot save, and takes it later once there is room", () => {
    const longer = "a longer item that makes both of the phone's copies grow";
    const total = (storage: { items: Map<string, string> }) =>
      [...storage.items.values()].reduce((sum, v) => sum + v.length, 0);

    // How much room one device's next edit takes, measured on an identical run.
    const probe = playground();
    probe.app.add("phone", "milk");
    probe.app.advance(10_000);
    const before = total(probe.storage);
    probe.app.add("phone", longer);
    const growth = total(probe.storage) - before;

    const { app, storage } = playground();
    app.add("phone", "milk");
    app.advance(10_000); // both devices hold "milk" now
    storage.quota = total(storage) + growth + 10; // room for the phone's edit, not for the laptop to follow
    app.add("phone", longer);
    app.advance(10_000);
    expect(texts(app, "phone")).toHaveLength(2);
    expect(texts(app, "laptop")).toEqual(["milk"]);
    expect(error(app)).toContain("laptop");
    storage.quota = Number.POSITIVE_INFINITY;
    app.advance(10_000);
    expect(texts(app, "laptop")).toHaveLength(2);
    expect(error(app)).toBeUndefined(); // the laptop saved again, so the problem is over
  });

  it("lets time pass in full even when a save fails along the way", () => {
    const { app, storage } = playground();
    app.add("phone", "milk");
    storage.quota = 0;
    app.advance(10_000);
    storage.quota = Number.POSITIVE_INFINITY;
    app.advance(10_000);
    expect(texts(app, "laptop")).toEqual(["milk"]);
  });

  it("does not restart a device whose storage cannot be read, and says so", () => {
    const { app, storage } = playground();
    app.add("phone", "milk");
    storage.broken = new Error("SecurityError: access denied");
    expect(app.restart("phone")).toBeUndefined();
    expect(error(app)).toContain("access denied");
    storage.broken = undefined;
    expect(texts(app, "phone")).toEqual(["milk"]);
  });

  it("reports a refusal when damaging a copy, and changes nothing", () => {
    const { app, storage } = playground();
    app.add("phone", "milk");
    storage.broken = new Error("SecurityError: access denied");
    app.damageCopy("phone", 0);
    expect(error(app)).toContain("access denied");
    storage.broken = undefined;
    expect(app.restart("phone")).toBe("ok");
  });

  it("does not hide a failure that is not the storage's", () => {
    const { app } = playground();
    expect(() => app.restart("phone", -5)).toThrow(RangeError);
  });
});

describe("Playground: the log", () => {
  const lines = (app: Parameters<typeof texts>[0]) => app.view().log.map((entry) => entry.text);

  it("starts empty when nothing was saved", () => {
    const { app } = playground();
    expect(app.view().log).toEqual([]);
  });

  it("says what each kind of change was, newest first", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.setText("phone", id, "oat milk");
    app.setDone("phone", id, true);
    app.setDone("phone", id, false);
    app.remove("phone", id);
    app.restore("phone", id);
    expect(lines(app)).toEqual([
      "phone restored \u201coat milk\u201d",
      "phone removed \u201coat milk\u201d",
      "phone unticked \u201coat milk\u201d",
      "phone ticked \u201coat milk\u201d",
      "phone changed \u201cmilk\u201d to \u201coat milk\u201d",
      "phone added \u201cmilk\u201d",
    ]);
  });

  it("logs a toggle as a tick or an untick", () => {
    const { app } = playground();
    const id = app.add("laptop", "milk")!;
    app.toggle("laptop", id);
    app.toggle("laptop", id);
    expect(lines(app).slice(0, 2)).toEqual(["laptop unticked \u201cmilk\u201d", "laptop ticked \u201cmilk\u201d"]);
  });

  it("logs going offline and coming back, but not a switch that changes nothing", () => {
    const { app } = playground();
    app.setOnline("phone", true);
    app.setOnline("phone", false);
    app.setOnline("phone", false);
    app.setOnline("phone", true);
    expect(lines(app)).toEqual(["phone is back online", "phone went offline"]);
  });

  it("logs a restart, and how far behind its clock was set", () => {
    const { app } = playground();
    const restarts = (device: "phone" | "laptop", behind?: number) => {
      app.restart(device, behind);
      return lines(app).filter((line) => line.startsWith(`${device} restarted`))[0];
    };
    expect(restarts("phone")).toBe("phone restarted");
    expect(restarts("laptop", 3_600_000)).toBe("laptop restarted, its clock 1 h behind");
    expect(restarts("phone", 2_500)).toBe("phone restarted, its clock 2.5 s behind");
    expect(restarts("phone", 400)).toBe("phone restarted, its clock 400 ms behind");
    expect(restarts("phone", 90_000)).toBe("phone restarted, its clock 1.5 min behind");
  });

  it("logs a damaged copy as copy 1 or 2", () => {
    const { app } = playground();
    app.damageCopy("phone", 0);
    app.damageCopy("laptop", 1);
    expect(lines(app)).toEqual(["the laptop's saved copy 2 was damaged", "the phone's saved copy 1 was damaged"]);
  });

  it("logs nothing for a change that did not happen", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.setText("phone", id, "milk");
    app.setDone("phone", id, false);
    app.restore("phone", id);
    app.remove("phone", "nope");
    app.add("phone", "  ");
    expect(lines(app)).toEqual(["phone added \u201cmilk\u201d"]);
  });

  it("stamps each entry with the devices' time", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.advance(2_000);
    app.add("laptop", "eggs");
    const added = app.view().log.filter((entry) => entry.text.includes("added"));
    expect(added.map((entry) => entry.time)).toEqual([2_000, 0]);
  });

  it("cuts a long text short, in whole characters", () => {
    const { app } = playground();
    app.add("phone", "x".repeat(60));
    app.add("phone", "\u{1F95B}".repeat(41));
    const [emoji, plain] = lines(app) as [string, string];
    expect(plain).toBe(`phone added \u201c${"x".repeat(39)}\u2026\u201d`);
    expect(emoji).toBe(`phone added \u201c${"\u{1F95B}".repeat(39)}\u2026\u201d`);
  });

  it("keeps only the latest entries", () => {
    const { app } = playground();
    for (let i = 0; i < LOG_LIMIT + 10; i++) app.add("phone", `item ${i}`);
    const log = lines(app);
    expect(log).toHaveLength(LOG_LIMIT);
    expect(log[0]).toBe(`phone added \u201citem ${LOG_LIMIT + 9}\u201d`);
    expect(log.at(-1)).toBe("phone added \u201citem 10\u201d");
  });

  it("gives out a copy, so changing it does not change the log", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.view().log.length = 0;
    expect(app.view().log).toHaveLength(1);
  });
});

describe("Playground: the log, on failures and loads", () => {
  const lines = (app: Parameters<typeof texts>[0]) => app.view().log.map((entry) => entry.text);

  it("says what a restart found, in order after the restart itself", () => {
    const { app } = playground();
    app.restart("phone");
    expect(lines(app)).toEqual(["phone found nothing saved, so it starts empty", "phone restarted"]);
    app.add("phone", "milk");
    app.add("phone", "eggs");
    app.restart("phone");
    expect(lines(app).slice(0, 2)).toEqual(["phone loaded 2 items from what it had saved", "phone restarted"]);
  });

  it("says 'item' for one", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.restart("phone");
    expect(lines(app)[0]).toBe("phone loaded 1 item from what it had saved");
  });

  it("says a copy was damaged but the other was enough", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.damageCopy("phone", 1);
    app.restart("phone");
    expect(lines(app)[0]).toBe("phone loaded 1 item; one saved copy was damaged and the other was enough");
  });

  it("says nothing could be read, and that the device will ask the other one", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.damageCopy("phone", 0);
    app.damageCopy("phone", 1);
    app.restart("phone");
    expect(lines(app)[0]).toBe("phone could not read anything it had saved, so it starts empty and will ask the other device");
  });

  it("says what a page found when it opened onto saved lists, and says nothing when it found none", () => {
    const first = playground(1);
    first.app.add("phone", "milk");
    first.app.add("laptop", "eggs");
    first.app.add("laptop", "bread");
    const reopened = playground(2, { storage: first.storage });
    expect(reopened.app.view().log.map((entry) => entry.text)).toEqual([
      "laptop loaded 2 items from what it had saved",
      "phone loaded 1 item from what it had saved",
    ]);
    expect(playground().app.view().log).toEqual([]);
  });

  it("logs a failed save once, not at every greeting", () => {
    const { app, storage } = playground();
    app.add("phone", "milk");
    storage.quota = 0;
    app.advance(5_000); // many greetings try to give the laptop "milk"
    const failures = app.view().log.filter((entry) => entry.text.includes("could not save"));
    expect(failures).toHaveLength(1);
  });

  it("logs a failed edit and a text that is too long", () => {
    const { app, storage } = playground();
    app.add("phone", "x".repeat(MAX_TEXT_LENGTH + 5));
    storage.quota = 0;
    app.add("phone", "milk");
    expect(lines(app)).toEqual([
      expect.stringContaining("phone could not save"),
      expect.stringContaining(`at most ${MAX_TEXT_LENGTH} characters`),
    ]);
  });

  it("logs a restart that could not happen, and not a restart", () => {
    const { app, storage } = playground();
    storage.broken = new Error("SecurityError: access denied");
    app.restart("phone");
    expect(lines(app)).toEqual([expect.stringContaining("access denied")]);
  });
});

describe("Playground: whether the devices agree", () => {
  const lines = (app: Parameters<typeof texts>[0]) => app.view().log.map((entry) => entry.text);

  it("agrees when both are empty", () => {
    const { app } = playground();
    expect(app.view().inSync).toBe(true);
    const [phone, laptop] = app.view().devices;
    expect(phone!.digest).toBe(laptop!.digest);
  });

  it("disagrees after an edit, until the other device has heard", () => {
    const { app } = playground();
    app.add("phone", "milk");
    const [phone, laptop] = app.view().devices;
    expect(app.view().inSync).toBe(false);
    expect(phone!.digest).not.toBe(laptop!.digest);
    app.advance(5_000);
    expect(app.view().inSync).toBe(true);
    const [phoneAfter, laptopAfter] = app.view().devices;
    expect(phoneAfter!.digest).toBe(laptopAfter!.digest);
  });

  it("gives an 8-digit hex digest", () => {
    const { app } = playground();
    app.add("phone", "milk");
    for (const device of app.view().devices) expect(device.digest).toMatch(/^[0-9a-f]{8}$/);
  });

  it("changes a device's digest when its list changes", () => {
    const { app } = playground();
    const before = app.view().devices[0]!.digest;
    const id = app.add("phone", "milk")!;
    const added = app.view().devices[0]!.digest;
    app.setDone("phone", id, true);
    const ticked = app.view().devices[0]!.digest;
    expect(new Set([before, added, ticked]).size).toBe(3);
  });

  it("logs the moment they agree again, to the 10 ms", () => {
    const { app } = playground();
    app.add("phone", "milk");
    let when: number | undefined;
    for (let t = 10; t <= 5_000 && when === undefined; t += 10) {
      app.advance(10);
      if (app.view().inSync) when = t;
    }
    expect(when).toBeDefined();
    const [agree, added] = app.view().log;
    expect(agree).toEqual({ time: when, text: "phone and laptop agree again" });
    expect(added!.text).toBe("phone added \u201cmilk\u201d");
  });

  it("logs the same moment however the time is advanced", () => {
    const stepwise = playground(7);
    stepwise.app.add("phone", "milk");
    for (let t = 0; t < 5_000; t += 10) stepwise.app.advance(10);
    const oneGo = playground(7);
    oneGo.app.add("phone", "milk");
    oneGo.app.advance(5_000);
    expect(stepwise.app.view().log).toEqual(oneGo.app.view().log);
  });

  it("logs agreement once, not at every greeting", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.advance(20_000);
    expect(lines(app).filter((line) => line.includes("agree again"))).toHaveLength(1);
  });

  it("does not log agreement for devices that never differed", () => {
    const { app } = playground();
    app.advance(5_000);
    expect(lines(app)).toEqual([]);
  });

  it("does not call two lists the same only because their text is, and settles once they meet", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.advance(5_000);
    app.setOnline("laptop", false);
    app.setText("phone", id, "oat milk");
    expect(app.view().inSync).toBe(false);
    app.setText("laptop", id, "oat milk"); // not the same stamp, so still not the same list
    expect(app.view().inSync).toBe(false);
    app.setOnline("laptop", true);
    app.advance(5_000);
    expect(app.view().inSync).toBe(true);
  });

  it("stays out of sync while a device is cut off, and logs agreement once it is back", () => {
    const { app } = playground();
    app.setOnline("phone", false);
    app.add("phone", "milk");
    app.advance(10_000);
    expect(app.view().inSync).toBe(false);
    expect(lines(app).some((line) => line.includes("agree again"))).toBe(false);
    app.setOnline("phone", true);
    app.advance(10_000);
    expect(app.view().inSync).toBe(true);
    expect(lines(app)[0]).toBe("phone and laptop agree again");
  });

  it("logs agreement after a device that lost everything is filled in again", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.advance(5_000);
    app.damageCopy("phone", 0);
    app.damageCopy("phone", 1);
    app.restart("phone");
    expect(app.view().inSync).toBe(false);
    app.advance(5_000);
    expect(app.view().inSync).toBe(true);
    expect(lines(app)[0]).toBe("phone and laptop agree again");
  });

  it("counts a removed item in the comparison", () => {
    const { app } = playground();
    const id = app.add("phone", "milk")!;
    app.advance(5_000);
    app.setOnline("phone", false);
    app.remove("phone", id);
    expect(app.view().inSync).toBe(false);
  });

  it("starts out of sync when the two saved lists differ", () => {
    const first = playground(1);
    first.app.setOnline("laptop", false);
    first.app.add("phone", "milk");
    first.app.advance(5_000);
    const reopened = playground(2, { storage: first.storage });
    expect(reopened.app.view().inSync).toBe(false);
    reopened.app.advance(5_000);
    expect(reopened.app.view().inSync).toBe(true);
    expect(reopened.app.view().log[0]!.text).toBe("phone and laptop agree again");
  });
});

describe("Playground: reset", () => {
  it("empties both devices, the saved copies and the log", () => {
    const { app, storage } = playground();
    app.add("phone", "milk");
    app.add("laptop", "eggs");
    app.advance(5_000);
    expect(app.reset()).toBe(true);
    expect(texts(app, "phone")).toEqual([]);
    expect(texts(app, "laptop")).toEqual([]);
    expect(app.view().devices.every((d) => d.removed.length === 0)).toBe(true);
    expect([...storage.items.keys()]).toEqual([]);
    expect(app.view().log.map((entry) => entry.text)).toEqual(["everything was cleared, and both devices start empty"]);
    expect(app.view().log[0]!.time).toBe(0);
  });

  it("brings both devices back online and clears the error", () => {
    const { app, storage } = playground();
    app.setOnline("phone", false);
    storage.quota = 0;
    app.add("laptop", "milk");
    expect(app.view().error).toBeDefined();
    storage.quota = Number.POSITIVE_INFINITY;
    app.reset();
    expect(app.view().devices.map((d) => d.online)).toEqual([true, true]);
    expect(app.view().error).toBeUndefined();
    app.add("phone", "milk");
    app.advance(5_000);
    expect(texts(app, "laptop")).toEqual(["milk"]); // the cut is gone
  });

  it("starts the devices' time over", () => {
    const { app } = playground();
    app.advance(5_000);
    app.reset();
    app.add("phone", "milk");
    expect(app.view().log[0]!.time).toBe(0);
  });

  it("leaves nothing for a page that opens afterwards to find", () => {
    const first = playground();
    first.app.add("phone", "milk");
    first.app.reset();
    const reopened = playground(2, { storage: first.storage });
    expect(texts(reopened.app, "phone")).toEqual([]);
    expect(reopened.app.view().log).toEqual([]);
  });

  it("does not let a message sent before the reset reach the new devices", () => {
    const { app } = playground();
    app.add("phone", "milk"); // its message is on its way
    app.reset();
    app.advance(10_000);
    expect(texts(app, "laptop")).toEqual([]);
    expect(texts(app, "phone")).toEqual([]);
  });

  it("works again afterwards", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.reset();
    app.add("laptop", "eggs");
    app.advance(5_000);
    expect(texts(app, "phone")).toEqual(["eggs"]);
    expect(app.view().inSync).toBe(true);
  });

  it("deletes only its own keys", () => {
    const shared = playground(1, { namespace: "one" });
    const other = playground(2, { namespace: "two", storage: shared.storage });
    shared.app.add("phone", "milk");
    other.app.add("phone", "eggs");
    shared.app.reset();
    expect([...shared.storage.items.keys()].every((key) => key.startsWith("two:"))).toBe(true);
    expect([...shared.storage.items.keys()].length).toBeGreaterThan(0);
    const reopened = playground(3, { namespace: "two", storage: shared.storage });
    expect(texts(reopened.app, "phone")).toEqual(["eggs"]);
  });

  it("changes nothing, and says why, if the storage refuses", () => {
    const { app, storage } = playground();
    app.add("phone", "milk");
    storage.broken = new Error("SecurityError: access denied");
    expect(app.reset()).toBe(false);
    expect(app.view().error).toContain("access denied");
    storage.broken = undefined;
    expect(texts(app, "phone")).toEqual(["milk"]);
    expect(storage.items.size).toBeGreaterThan(0);
    expect(app.view().log.some((entry) => entry.text.includes("access denied"))).toBe(true);
  });
});
