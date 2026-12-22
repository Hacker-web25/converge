import { describe, expect, it } from "vitest";
import { NAME_KEY, rememberName, tabNameFor } from "../src/web/remembered";
import { isTabName } from "../src/web/tabname";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

describe("a tab's name across a reload", () => {
  it("makes a name the first time and keeps it", () => {
    const session = new FakeStorage();
    const first = tabNameFor(session, mulberry32(1));
    expect(isTabName(first.name)).toBe(true);
    expect(first.remembered).toBe(false);
    expect(session.getItem(NAME_KEY)).toBe(first.name);
  });

  it("gives the same name back after a reload, without asking for any randomness", () => {
    const session = new FakeStorage();
    const first = tabNameFor(session, mulberry32(1));
    let draws = 0;
    const again = tabNameFor(session, () => (draws++, 0.5));
    expect(again).toEqual({ name: first.name, remembered: true });
    expect(draws).toBe(0);
  });

  it("gives two tabs, each with its own session storage, different names", () => {
    const random = mulberry32(4);
    const a = tabNameFor(new FakeStorage(), random);
    const b = tabNameFor(new FakeStorage(), random);
    expect(a.name).not.toBe(b.name);
  });

  it("does not trust a saved value that is not a tab name", () => {
    for (const bad of ["", "phone", "tab-ABCDEF", "tab-abc", "garbage", "tab-abc123 ", "{}"]) {
      const session = new FakeStorage();
      session.setItem(NAME_KEY, bad);
      const got = tabNameFor(session, mulberry32(2));
      expect(got.remembered, JSON.stringify(bad)).toBe(false);
      expect(isTabName(got.name)).toBe(true);
      expect(session.getItem(NAME_KEY)).toBe(got.name); // and the bad one is gone
    }
  });

  it("still gives a name when the browser will not let it read what it kept", () => {
    const session = new FakeStorage();
    session.broken = new Error("SecurityError: storage is switched off");
    const got = tabNameFor(session, mulberry32(3));
    expect(isTabName(got.name)).toBe(true);
    expect(got.remembered).toBe(false);
  });

  it("still gives a name when the browser will not let it write", () => {
    const session = new FakeStorage();
    session.quota = 0;
    const got = tabNameFor(session, mulberry32(3));
    expect(isTabName(got.name)).toBe(true);
    expect(got.remembered).toBe(false);
    expect(session.items.size).toBe(0);
  });
});

describe("remembering a name", () => {
  it("replaces the name that was kept, as when a tab takes a new one", () => {
    const session = new FakeStorage();
    expect(rememberName(session, "tab-aaaaaa")).toBe(true);
    expect(rememberName(session, "tab-bbbbbb")).toBe(true);
    expect(tabNameFor(session, mulberry32(1))).toEqual({ name: "tab-bbbbbb", remembered: true });
  });

  it("says when it could not", () => {
    const session = new FakeStorage();
    session.quota = 0;
    expect(rememberName(session, "tab-aaaaaa")).toBe(false);
    session.quota = Number.POSITIVE_INFINITY;
    session.broken = new Error("off");
    expect(rememberName(session, "tab-aaaaaa")).toBe(false);
  });
});
