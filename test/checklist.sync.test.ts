import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  HybridClock,
  listItems,
  mergeChecklists,
  setText,
  syncChecklist,
} from "../src/index";
import { compareHlc } from "../src/hlc";

describe("syncChecklist", () => {
  it("gives the same list as mergeChecklists", () => {
    const left = addItem(emptyChecklist(), new HybridClock("a", () => 1_000), "milk").state;
    const right = addItem(emptyChecklist(), new HybridClock("b", () => 2_000), "eggs").state;
    const clock = new HybridClock("a", () => 1_000);
    expect(listItems(syncChecklist(left, right, clock))).toEqual(
      listItems(mergeChecklists(left, right)),
    );
  });

  it("moves the clock past the newest stamp it received", () => {
    const remote = addItem(emptyChecklist(), new HybridClock("laptop", () => 50_000), "milk").state;
    const clock = new HybridClock("phone", () => 1_000);
    syncChecklist(emptyChecklist(), remote, clock);
    expect(clock.current().wall).toBeGreaterThanOrEqual(50_000);
  });

  it("leaves the clock alone when the remote has nothing in it", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const before = clock.current();
    syncChecklist(emptyChecklist(), emptyChecklist(), clock);
    expect(clock.current()).toEqual(before);
  });

  it("never moves the clock backwards", () => {
    const clock = new HybridClock("phone", () => 90_000);
    clock.tick();
    const before = clock.current();
    const old = addItem(emptyChecklist(), new HybridClock("laptop", () => 1_000), "milk").state;
    syncChecklist(emptyChecklist(), old, clock);
    expect(compareHlc(clock.current(), before)).toBeGreaterThan(0);
  });

  it("a later edit beats an earlier one even when the editing device's clock is behind", () => {
    // The laptop's clock is 49 seconds ahead of the phone's.
    const laptopClock = new HybridClock("laptop", () => 50_000);
    const phoneClock = new HybridClock("phone", () => 1_000);

    const created = addItem(emptyChecklist(), laptopClock, "milk");
    const laptopEdit = setText(created.state, laptopClock, created.id, "laptop edit");

    // The phone syncs from the laptop, THEN edits.
    const phoneSeen = syncChecklist(emptyChecklist(), laptopEdit, phoneClock);
    const phoneEdit = setText(phoneSeen, phoneClock, created.id, "phone edit, made later");

    const onLaptop = syncChecklist(laptopEdit, phoneEdit, laptopClock);
    const onPhone = syncChecklist(phoneEdit, laptopEdit, phoneClock);
    expect(listItems(onLaptop)[0]?.text).toBe("phone edit, made later");
    expect(listItems(onPhone)[0]?.text).toBe("phone edit, made later");
  });

  it("without receiving the remote stamp, the same later edit is lost", () => {
    const laptopClock = new HybridClock("laptop", () => 50_000);
    const phoneClock = new HybridClock("phone", () => 1_000);

    const created = addItem(emptyChecklist(), laptopClock, "milk");
    const laptopEdit = setText(created.state, laptopClock, created.id, "laptop edit");

    // Merge only, so the phone's clock never learns how far ahead the laptop is.
    const phoneSeen = mergeChecklists(emptyChecklist(), laptopEdit);
    const phoneEdit = setText(phoneSeen, phoneClock, created.id, "phone edit, made later");

    expect(listItems(mergeChecklists(laptopEdit, phoneEdit))[0]?.text).toBe("laptop edit");
  });
});
