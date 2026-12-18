import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  HybridClock,
  mergeChecklists,
  removeItem,
  setDone,
  setText,
  type ChecklistState,
} from "../src/index";
import { canonicalForm } from "../src/digest";
import { settle, simulateChecklist } from "./helpers/checklist-sim";

const clock = (node: string, wall = 1_000) => new HybridClock(node, () => wall);

describe("canonicalForm", () => {
  it("is the same for any two empty checklists", () => {
    expect(canonicalForm(emptyChecklist())).toBe(canonicalForm(emptyChecklist()));
  });

  it("is valid JSON with the three parts of a state", () => {
    const { state } = addItem(emptyChecklist(), clock("a"), "milk");
    const parsed = JSON.parse(canonicalForm(state)) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["adds", "fields", "removed"]);
  });

  it("does not depend on the order things were inserted", () => {
    const left = addItem(emptyChecklist(), clock("a"), "milk").state;
    const right = addItem(emptyChecklist(), clock("b"), "eggs").state;
    const one = mergeChecklists(left, right);
    const other = mergeChecklists(right, left);
    // The two merges hold the same state but filled their maps in opposite orders.
    expect([...one.fields.keys()]).not.toEqual([...other.fields.keys()]);
    expect(canonicalForm(one)).toBe(canonicalForm(other));
  });

  it("changes when the text changes", () => {
    const { state, id } = addItem(emptyChecklist(), clock("a"), "milk");
    expect(canonicalForm(setText(state, clock("a", 2_000), id, "oat milk"))).not.toBe(
      canonicalForm(state),
    );
  });

  it("changes when only the done flag changes", () => {
    const { state, id } = addItem(emptyChecklist(), clock("a"), "milk");
    expect(canonicalForm(setDone(state, clock("a", 2_000), id, true))).not.toBe(
      canonicalForm(state),
    );
  });

  it("changes when the same text is written again with a newer stamp", () => {
    const { state, id } = addItem(emptyChecklist(), clock("a"), "milk");
    const rewritten = setText(state, clock("a", 2_000), id, "milk");
    expect(canonicalForm(rewritten)).not.toBe(canonicalForm(state));
  });

  it("tells apart registers that differ only in their value, even when the stamps are equal", () => {
    // The edit functions never produce this (every write gets a fresh stamp), but a
    // state read back from storage could, and the form must not hide the difference.
    const { state, id } = addItem(emptyChecklist(), clock("a"), "milk");
    const item = state.fields.get(id);
    if (!item) throw new Error("item missing");
    const withFields = (fields: ChecklistState["fields"]): ChecklistState => ({
      items: state.items,
      fields,
    });
    const otherText = withFields(new Map([[id, { ...item, text: { ...item.text, value: "oat milk" } }]]));
    const otherDone = withFields(new Map([[id, { ...item, done: { ...item.done, value: true } }]]));
    const forms = new Set([canonicalForm(state), canonicalForm(otherText), canonicalForm(otherDone)]);
    expect(forms.size).toBe(3);
  });

  it("changes when an item is removed", () => {
    const { state, id } = addItem(emptyChecklist(), clock("a"), "milk");
    expect(canonicalForm(removeItem(state, id))).not.toBe(canonicalForm(state));
  });

  it("changes when an item is added", () => {
    const { state } = addItem(emptyChecklist(), clock("a"), "milk");
    const more = addItem(state, clock("a", 2_000), "eggs").state;
    expect(canonicalForm(more)).not.toBe(canonicalForm(state));
  });

  it("keeps awkward text apart from the structure around it", () => {
    const texts = ['a","b', "a\nb", "]],[[", '"', "\\", "a:1:b", ""];
    const forms = texts.map((text) => canonicalForm(addItem(emptyChecklist(), clock("a"), text).state));
    expect(new Set(forms).size).toBe(texts.length);
    for (const form of forms) expect(() => JSON.parse(form)).not.toThrow();
  });

  it("matches state equality over random histories: same form exactly when the states are equal", () => {
    let equalPairs = 0;
    let differentPairs = 0;
    for (let seed = 0; seed < 100; seed++) {
      const { replicas } = simulateChecklist(seed, 60);
      const before: ChecklistState[] = replicas.map((replica) => replica.state);
      for (let i = 0; i < before.length; i++) {
        for (let j = i + 1; j < before.length; j++) {
          const a = before[i] as ChecklistState;
          const b = before[j] as ChecklistState;
          if (canonicalForm(a) === canonicalForm(b)) {
            expect(a, `seed ${seed}`).toEqual(b);
            equalPairs++;
          } else {
            expect(a, `seed ${seed}`).not.toEqual(b);
            differentPairs++;
          }
        }
      }
      settle(replicas);
      const [first, ...rest] = replicas;
      for (const other of rest) {
        expect(canonicalForm(other.state), `seed ${seed}: after settling`).toBe(
          canonicalForm((first as (typeof replicas)[number]).state),
        );
      }
    }
    expect(differentPairs).toBeGreaterThan(100);
    expect(equalPairs + differentPairs).toBe(300);
  });
});
