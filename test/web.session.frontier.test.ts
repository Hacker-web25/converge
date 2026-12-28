import { describe, expect, it } from "vitest";
import { decodeChecklist } from "../src/codec";
import { emptyFrontier, observe } from "../src/frontier";
import { Device } from "../src/web/device";
import { copyKeys } from "../src/web/keys";
import { MemoryHub } from "../src/web/link";
import { NAME_KEY } from "../src/web/remembered";
import { TAB_NAMESPACE, TabSession } from "../src/web/session";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

const T0 = 1_700_000_000_000;
const GHOST = { wall: T0 + 90_000, counter: 2, node: "ghost" };

/** The frontier in each saved copy of this tab's list. */
function savedFrontiers(storage: FakeStorage, name: string) {
  return copyKeys(TAB_NAMESPACE, name).map((key) => {
    const result = decodeChecklist(storage.getItem(key) as string);
    if (!result.ok) throw new Error(result.error);
    return result.frontier;
  });
}

describe("a tab that takes over a closed tab's list", () => {
  it("takes over what that tab had seen, saved under its own name", async () => {
    const storage = new FakeStorage();
    const hub = new MemoryHub();
    const closed = new Device({
      id: "tab-aaaaaa",
      storage,
      link: hub.link(),
      namespace: TAB_NAMESPACE,
      now: () => T0,
      initialFrontier: observe(emptyFrontier(), GHOST),
    });
    closed.add("milk");
    closed.close();
    const tab = await TabSession.open({
      storage,
      session: new FakeStorage(),
      locks: new FakeLocks(),
      channel: () => hub.link(),
      random: mulberry32(5),
      now: () => T0,
    });
    expect(tab.name).not.toBe("tab-aaaaaa");
    expect(tab.device.frontier.get("ghost")).toEqual(GHOST);
    expect(tab.device.frontier.has("tab-aaaaaa")).toBe(true);
    for (const frontier of savedFrontiers(storage, tab.name)) expect(frontier.get("ghost")).toEqual(GHOST);
    tab.close();
  });

  it("starts with an empty frontier when there was nothing to take over", async () => {
    const tab = await TabSession.open({
      storage: new FakeStorage(),
      session: new FakeStorage(),
      locks: new FakeLocks(),
      channel: () => new MemoryHub().link(),
      random: mulberry32(5),
      now: () => T0,
    });
    expect(tab.device.frontier.size).toBe(0);
    tab.close();
  });
});

describe("a tab that takes a new name because another has its own", () => {
  it("takes its frontier with it, including what its list no longer shows", async () => {
    const storage = new FakeStorage();
    const hub = new MemoryHub();
    const SAME = "tab-aaaaaa";
    // Seen by this name before: a stamp from a device whose last write is gone from the list.
    new Device({
      id: SAME,
      storage,
      link: hub.link(),
      namespace: TAB_NAMESPACE,
      now: () => T0,
      initialFrontier: observe(emptyFrontier(), GHOST),
    }).close();
    const open = async (seed: number) => {
      const session = new FakeStorage();
      session.setItem(NAME_KEY, SAME);
      return TabSession.open({
        storage,
        session,
        channel: () => hub.link(),
        random: mulberry32(seed),
        now: () => T0 + seed * 1_000,
      });
    };
    const a = await open(1);
    const b = await open(2);
    a.add("milk");
    b.add("bread");
    hub.flush();
    await Promise.all([a.renamed(), b.renamed()]);
    for (const tab of [a, b]) {
      expect(tab.name).not.toBe(SAME);
      expect(tab.device.frontier.get("ghost")).toEqual(GHOST);
      for (const frontier of savedFrontiers(storage, tab.name)) expect(frontier.get("ghost")).toEqual(GHOST);
    }
    a.close();
    b.close();
  });
});
