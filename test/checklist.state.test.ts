import { describe, expect, it } from "vitest";
import { emptyChecklist } from "../src/checklist";
import { emptyOrSet } from "../src/orset";

describe("emptyChecklist", () => {
  it("has an empty item set and no field registers", () => {
    const state = emptyChecklist();
    expect(state.items).toEqual(emptyOrSet());
    expect(state.fields.size).toBe(0);
  });

  it("returns an independent state each time", () => {
    const first = emptyChecklist();
    const second = emptyChecklist();
    expect(first).not.toBe(second);
    expect(first.fields).not.toBe(second.fields);
    expect(first.items).not.toBe(second.items);
  });

  it("is equal to any other empty checklist", () => {
    expect(emptyChecklist()).toEqual(emptyChecklist());
  });
});
