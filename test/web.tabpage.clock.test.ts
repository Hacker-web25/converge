// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addOnPage, browser, listed, pollsInFiveSeconds } from "./helpers/tabs";

const T0 = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let world = browser();

beforeEach(() => {
  vi.useFakeTimers();
  world = browser();
});

afterEach(() => {
  world.close();
  expect(pollsInFiveSeconds()).toBe(0);
  vi.useRealTimers();
});

const shown = (root: HTMLElement, which: string) => {
  const notice = root.querySelector<HTMLElement>(`[data-notice=${which}]`)!;
  return notice.hidden ? undefined : notice.textContent;
};

describe("the tab page when another tab's clock is far off", () => {
  it("shows no clock notice for tabs whose clocks agree", async () => {
    const a = await world.tab({ now: () => T0 });
    const b = await world.tab({ now: () => T0 + MINUTE });
    addOnPage(b.root, "milk");
    world.hub.flush();
    expect(listed(a.root)).toEqual(["milk"]);
    for (const page of [a, b]) {
      expect(shown(page.root, "clock-refused")).toBeUndefined();
      expect(shown(page.root, "clock-refused-by")).toBeUndefined();
    }
  });

  it("tells the tab that left changes out, and which tab, and by how much", async () => {
    const a = await world.tab({ now: () => T0 });
    const b = await world.tab({ now: () => T0 + HOUR });
    addOnPage(b.root, "milk");
    world.hub.flush();
    expect(listed(a.root)).toEqual([]);
    expect(shown(a.root, "clock-refused")).toBe(
      `Changes from ${b.session.name} were left out: its clock is 1 h ahead of this one, and this device allows 5 min. ` +
        "Check the date and time on both.",
    );
    expect(shown(a.root, "clock-refused-by")).toBeUndefined();
  });

  it("tells the tab that was left out, and which tab left it out", async () => {
    const a = await world.tab({ now: () => T0 });
    const b = await world.tab({ now: () => T0 + HOUR });
    addOnPage(b.root, "milk");
    world.hub.flush();
    expect(shown(b.root, "clock-refused-by")).toBe(
      `${a.session.name} would not take in this device's changes: they looked 1 h ahead of its clock, and it allows 5 min. ` +
        "Check the date and time on this device.",
    );
    expect(shown(b.root, "clock-refused")).toBeUndefined();
  });

  it("keeps showing the tab that is ahead everything the other tab has", async () => {
    const a = await world.tab({ now: () => T0 });
    const b = await world.tab({ now: () => T0 + HOUR });
    addOnPage(a.root, "eggs");
    addOnPage(b.root, "milk");
    world.hub.flush();
    expect(listed(b.root).sort()).toEqual(["eggs", "milk"]);
    expect(listed(a.root)).toEqual(["eggs"]);
  });

  it("is in the view that the page is drawn from", async () => {
    const a = await world.tab({ now: () => T0 });
    const b = await world.tab({ now: () => T0 + HOUR });
    addOnPage(b.root, "milk");
    world.hub.flush();
    expect(a.session.view().clock.refused.map((gap) => gap.device)).toEqual([b.session.name]);
    expect(b.session.view().clock.refusedBy.map((gap) => gap.device)).toEqual([a.session.name]);
    expect(a.session.view().clock.refusedBy).toEqual([]);
  });

  it("goes by the limit the page was given", async () => {
    const a = await world.tab({ now: () => T0, maxDrift: 2 * HOUR });
    const b = await world.tab({ now: () => T0 + HOUR, maxDrift: 2 * HOUR });
    addOnPage(b.root, "milk");
    world.hub.flush();
    expect(listed(a.root)).toEqual(["milk"]);
    expect(shown(a.root, "clock-refused")).toBeUndefined();
  });

  it("takes the notice down when the tab that was refused is taken in", async () => {
    let aNow = T0;
    const a = await world.tab({ now: () => aNow });
    const b = await world.tab({ now: () => T0 + 10 * MINUTE });
    addOnPage(b.root, "milk");
    world.hub.flush();
    expect(shown(a.root, "clock-refused")).toBeDefined();
    aNow = T0 + 6 * MINUTE;
    b.session.device.greet();
    world.hub.flush();
    expect(shown(a.root, "clock-refused")).toBeUndefined();
    expect(listed(a.root)).toEqual(["milk"]);
  });
});
