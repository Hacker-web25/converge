import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, setDone } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { encodeChecklist } from "../src/codec";

function clock(node: string, wall = 1_000): HybridClock {
  return new HybridClock(node, () => wall);
}

describe("encodeChecklist", () => {
  it("writes an empty checklist in the version 1 layout", () => {
    expect(encodeChecklist(emptyChecklist())).toBe(
      '{"format":"converge-checklist","version":1,"adds":[],"removed":[],"fields":[],' +
        '"digest":"11e3264a4cb97d"}',
    );
  });

  it("writes one item with its tag, its registers and their stamps", () => {
    // Stored data has to stay readable, so the exact text is pinned here. The
    // clock stands still at 1000, so the four stamps this add uses are counters
    // 0 (the id), 1 (the text), 2 (the done flag) and 3 (the add's tag).
    const { state } = addItem(emptyChecklist(), clock("phone"), "milk");
    expect(encodeChecklist(state)).toBe(
      '{"format":"converge-checklist","version":1,' +
        '"adds":[["1000:3:phone","1000:0:phone"]],"removed":[],' +
        '"fields":[["1000:0:phone",{' +
        '"text":{"value":"milk","stamp":{"wall":1000,"counter":1,"node":"phone"}},' +
        '"done":{"value":false,"stamp":{"wall":1000,"counter":2,"node":"phone"}}}]],' +
        '"digest":"16f4080e67d2a0"}',
    );
  });

  it("sorts by code unit, so device names are ordered the same on every machine", () => {
    // Both devices use the same time, so the tags differ only in the device name.
    // By code unit "Zed" comes before "alpha"; a locale-aware sort would reverse them.
    const state = mergeChecklists(
      addItem(emptyChecklist(), clock("alpha"), "milk").state,
      addItem(emptyChecklist(), clock("Zed"), "eggs").state,
    );
    const doc = JSON.parse(encodeChecklist(state));
    expect(doc.adds.map(([tag]: [string]) => tag)).toEqual(["1000:3:Zed", "1000:3:alpha"]);
    expect(doc.fields.map(([id]: [string]) => id)).toEqual(["1000:0:Zed", "1000:0:alpha"]);
  });

  it("gives the same text for equal states however they were put together", () => {
    const phone = addItem(emptyChecklist(), clock("phone", 1_000), "milk").state;
    const laptop = addItem(emptyChecklist(), clock("laptop", 2_000), "eggs").state;
    const oneWay = mergeChecklists(phone, laptop);
    const otherWay = mergeChecklists(laptop, phone);
    expect(encodeChecklist(oneWay)).toBe(encodeChecklist(otherWay));
  });

  it("lists adds, removals and items in sorted order", () => {
    const phone = addItem(emptyChecklist(), clock("phone", 3_000), "milk").state;
    const laptop = addItem(emptyChecklist(), clock("laptop", 2_000), "eggs").state;
    const both = mergeChecklists(phone, laptop);
    const written = JSON.parse(encodeChecklist(both)) as { adds: [string, string][]; fields: [string, unknown][] };
    const tags = written.adds.map(([tag]) => tag);
    const ids = written.fields.map(([id]) => id);
    expect(tags).toEqual([...tags].sort());
    expect(ids).toEqual([...ids].sort());
    expect(ids).toHaveLength(2);
  });

  it("does not change the state it writes", () => {
    const { state, id } = addItem(emptyChecklist(), clock("phone"), "milk");
    const ticked = setDone(state, clock("phone", 2_000), id, true);
    const before = encodeChecklist(ticked);
    encodeChecklist(ticked);
    expect(encodeChecklist(ticked)).toBe(before);
  });

  it("keeps awkward text intact: quotes, newlines, emoji, lone surrogates and __proto__", () => {
    const c = clock("phone");
    const awkward = ['say "hi"', "two\nlines", "tab\there", "🥛 milk", "lone \ud800 surrogate", "__proto__", ""];
    let state = emptyChecklist();
    for (const text of awkward) state = addItem(state, c, text).state;
    const written = JSON.parse(encodeChecklist(state)) as {
      fields: [string, { text: { value: string } }][];
    };
    expect(written.fields.map(([, item]) => item.text.value).sort()).toEqual([...awkward].sort());
  });
});
