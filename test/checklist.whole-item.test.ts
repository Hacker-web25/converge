import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  HybridClock,
  listItems,
  mergeChecklists,
  mergeRegister,
  setDone,
  setText,
  writeRegister,
} from "../src/index";
import { mulberry32, randomInt } from "./helpers/prng";

/**
 * The simpler design this project did not use: keep each whole item
 * ({ text, done }) in ONE register. Edits to different fields then compete
 * for the same register, and the loser's change disappears.
 */
interface WholeItem {
  readonly text: string;
  readonly done: boolean;
}

const SEEDS = 200;

describe("one register per item versus one register per field", () => {
  it("a single register per item loses one of two edits to different fields", () => {
    const base = writeRegister(new HybridClock("phone", () => 1_000), {
      text: "buy milk",
      done: false,
    } satisfies WholeItem);

    const onPhone = writeRegister(new HybridClock("phone", () => 2_000), {
      ...base.value,
      text: "buy oat milk",
    });
    const onLaptop = writeRegister(new HybridClock("laptop", () => 3_000), {
      ...base.value,
      done: true,
    });

    for (const merged of [mergeRegister(onPhone, onLaptop), mergeRegister(onLaptop, onPhone)]) {
      // The laptop's later write wins, and the phone's new text is gone.
      expect(merged.value).toEqual({ text: "buy milk", done: true });
    }
  });

  it("one register per field keeps both edits in the same situation", () => {
    const base = addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "buy milk");
    const onPhone = setText(base.state, new HybridClock("phone", () => 2_000), base.id, "buy oat milk");
    const onLaptop = setDone(base.state, new HybridClock("laptop", () => 3_000), base.id, true);

    for (const merged of [mergeChecklists(onPhone, onLaptop), mergeChecklists(onLaptop, onPhone)]) {
      expect(listItems(merged)).toEqual([{ id: base.id, text: "buy oat milk", done: true }]);
    }
  });

  it(`over ${SEEDS} random timings, per-item loses an edit every time and per-field never does`, () => {
    let lostWithOneRegister = 0;
    let lostWithFieldRegisters = 0;

    for (let seed = 0; seed < SEEDS; seed++) {
      const random = mulberry32(seed);
      const phoneWall = 2_000 + randomInt(random, 7_000);
      const laptopWall = 2_000 + randomInt(random, 7_000);

      // One register for the whole item.
      const base = writeRegister(new HybridClock("phone", () => 1_000), {
        text: "buy milk",
        done: false,
      } satisfies WholeItem);
      const whole = mergeRegister(
        writeRegister(new HybridClock("phone", () => phoneWall), { ...base.value, text: "oat milk" }),
        writeRegister(new HybridClock("laptop", () => laptopWall), { ...base.value, done: true }),
      ).value;
      if (!(whole.text === "oat milk" && whole.done)) lostWithOneRegister++;

      // One register per field.
      const start = addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "buy milk");
      const merged = mergeChecklists(
        setText(start.state, new HybridClock("phone", () => phoneWall), start.id, "oat milk"),
        setDone(start.state, new HybridClock("laptop", () => laptopWall), start.id, true),
      );
      const item = listItems(merged)[0];
      if (!(item?.text === "oat milk" && item.done)) lostWithFieldRegisters++;
    }

    expect(lostWithOneRegister).toBe(SEEDS);
    expect(lostWithFieldRegisters).toBe(0);
  });
});
