import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { mergeRegister, writeRegister } from "../src/lww";

/**
 * The bug this project exists to avoid.
 *
 * "Last write wins" sounds simple: stamp every edit with the device's clock and
 * keep the newest. It breaks as soon as one device's clock is wrong, which on
 * phones happens all the time (manual time, bad time zone, no network time).
 */

const TEN_MINUTES = 10 * 60 * 1000;

/** The naive version: stamp = this device's wall clock, nothing else. */
interface NaiveRegister {
  value: string;
  wall: number;
}
const naiveMerge = (a: NaiveRegister, b: NaiveRegister): NaiveRegister => (b.wall > a.wall ? b : a);

describe("a device whose clock is 10 minutes behind", () => {
  it("naive wall-clock LWW silently loses its later edit", () => {
    let realTime = 1_000_000;
    const laptopWall = () => realTime;
    const phoneWall = () => realTime - TEN_MINUTES;

    const laptopEdit: NaiveRegister = { value: "milk", wall: laptopWall() };

    // The phone has seen the laptop's edit, then changes the item. It is the later edit.
    realTime += 1_000;
    const phoneEdit: NaiveRegister = { value: "oat milk", wall: phoneWall() };

    // Whichever way they merge, the older "milk" wins. The newer edit is gone.
    expect(naiveMerge(laptopEdit, phoneEdit).value).toBe("milk");
    expect(naiveMerge(phoneEdit, laptopEdit).value).toBe("milk");
  });

  it("the hybrid clock keeps the later edit because the phone has seen the laptop's stamp", () => {
    let realTime = 1_000_000;
    const laptop = new HybridClock("laptop", () => realTime);
    const phone = new HybridClock("phone", () => realTime - TEN_MINUTES);

    const laptopEdit = writeRegister(laptop, "milk");

    // The phone syncs, which folds the laptop's stamp into its clock, then edits.
    phone.receive(laptopEdit.stamp);
    realTime += 1_000;
    const phoneEdit = writeRegister(phone, "oat milk");

    expect(mergeRegister(laptopEdit, phoneEdit).value).toBe("oat milk");
    expect(mergeRegister(phoneEdit, laptopEdit).value).toBe("oat milk");
  });

  it("still resolves truly concurrent edits the same way on both devices", () => {
    const realTime = 1_000_000;
    const laptop = new HybridClock("laptop", () => realTime);
    const phone = new HybridClock("phone", () => realTime - TEN_MINUTES);

    // Neither device has seen the other's edit: there is no "right" answer,
    // only that both devices must agree on one.
    const laptopEdit = writeRegister(laptop, "milk");
    const phoneEdit = writeRegister(phone, "oat milk");

    const onLaptop = mergeRegister(laptopEdit, phoneEdit);
    const onPhone = mergeRegister(phoneEdit, laptopEdit);
    expect(onLaptop).toEqual(onPhone);
  });
});
