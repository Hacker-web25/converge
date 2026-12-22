import { describe, expect, it } from "vitest";
import { chooseName, NAME_ATTEMPTS } from "../src/web/choose";
import { LOCK_PREFIX } from "../src/web/claims";
import { NAME_KEY, rememberName } from "../src/web/remembered";
import { isTabName } from "../src/web/tabname";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("choosing a tab's name", () => {
  it("gives a fresh tab a name, holds it and keeps it for next time", async () => {
    const locks = new FakeLocks();
    const session = new FakeStorage();
    const chosen = await chooseName(session, locks, mulberry32(1));
    expect(isTabName(chosen.name)).toBe(true);
    expect(chosen).toMatchObject({ remembered: false, taken: 0 });
    expect(chosen.claim?.name).toBe(chosen.name);
    expect(locks.held.has(LOCK_PREFIX + chosen.name)).toBe(true);
    expect(session.getItem(NAME_KEY)).toBe(chosen.name);
  });

  it("gives a reloaded tab its own name back", async () => {
    const locks = new FakeLocks();
    const session = new FakeStorage();
    const before = await chooseName(session, locks, mulberry32(1));
    before.claim!.release(); // the old page is gone
    await settle();
    const after = await chooseName(session, locks, mulberry32(2));
    expect(after.name).toBe(before.name);
    expect(after).toMatchObject({ remembered: true, taken: 0 });
    expect(after.claim).toBeDefined();
  });

  it("gives a duplicated tab a new name, because its parent still holds the old one", async () => {
    const locks = new FakeLocks();
    const parent = new FakeStorage();
    const first = await chooseName(parent, locks, mulberry32(1));
    const copy = new FakeStorage();
    copy.setItem(NAME_KEY, first.name); // a duplicate starts with its parent's session storage
    const second = await chooseName(copy, locks, mulberry32(2));
    expect(second.name).not.toBe(first.name);
    expect(second).toMatchObject({ remembered: false, taken: 1 });
    expect(copy.getItem(NAME_KEY)).toBe(second.name); // so its own reload finds its own name
    expect(parent.getItem(NAME_KEY)).toBe(first.name);
    expect(locks.held.size).toBe(2);
  });

  it("goes on to a second name when the first one it draws is held", async () => {
    const locks = new FakeLocks();
    const a = await chooseName(new FakeStorage(), locks, () => 0);
    let draws = 0;
    const b = await chooseName(new FakeStorage(), locks, () => (draws++ < 6 ? 0 : 0.5)); // tab-aaaaaa, then tab-ssssss
    expect(a.name).toBe("tab-aaaaaa");
    expect(b.name).toBe("tab-ssssss");
    expect(b.taken).toBe(1);
  });

  it("still gives a name where there are no locks", async () => {
    const session = new FakeStorage();
    const chosen = await chooseName(session, undefined, mulberry32(3));
    expect(isTabName(chosen.name)).toBe(true);
    expect(chosen).toMatchObject({ claim: undefined, taken: 0, remembered: false });
    const again = await chooseName(session, undefined, mulberry32(4));
    expect(again).toMatchObject({ name: chosen.name, remembered: true });
  });

  it("still gives a name where locks are not allowed, and does not say the name was taken", async () => {
    const locks = new FakeLocks();
    locks.refuses = new Error("SecurityError");
    const session = new FakeStorage();
    rememberName(session, "tab-abc123");
    const chosen = await chooseName(session, locks, mulberry32(3));
    expect(chosen).toEqual({ name: "tab-abc123", claim: undefined, remembered: true, taken: 0 });
  });

  it("gives up after its tries when every name it draws is held", async () => {
    const locks = new FakeLocks();
    await chooseName(new FakeStorage(), locks, () => 0); // holds tab-aaaaaa
    const before = locks.asked.length;
    await expect(chooseName(new FakeStorage(), locks, () => 0, 5)).rejects.toThrow("after 6 tries");
    expect(locks.asked.length - before).toBe(6); // the first name, then five more
  });

  it("has a default number of tries", () => {
    expect(NAME_ATTEMPTS).toBe(20);
  });
});
