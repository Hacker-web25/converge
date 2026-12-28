import { describe, expect, it } from "vitest";
import { emptyFrontier, observe, type Frontier } from "../src/frontier";
import { Device } from "../src/web/device";
import { copyKeys } from "../src/web/keys";
import { MemoryHub } from "../src/web/link";
import { adoptCopies } from "../src/web/orphans";
import { FakeStorage } from "./helpers/fake-storage";

const NS = "converge-tabs";
const T0 = 1_700_000_000_000;

/** A tab that was open, added these items, had seen `seen` besides, and was closed. */
function leftBehind(storage: FakeStorage, name: string, seen: Frontier, ...items: string[]): void {
  const device = new Device({
    id: name,
    storage,
    link: new MemoryHub().link(),
    namespace: NS,
    now: () => T0,
    initialFrontier: seen,
  });
  for (const item of items) device.add(item);
  device.close();
}

const stamp = (node: string, wall: number, counter = 0) => ({ wall, counter, node });
const saw = (node: string, wall: number) => observe(emptyFrontier(), stamp(node, wall));

describe("adopting the lists of closed tabs, and what they had seen", () => {
  it("joins the frontiers of the tabs it reads", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", saw("laptop", T0 + 1_000), "milk");
    leftBehind(storage, "tab-bbbbbb", saw("phone", T0 + 2_000), "bread");
    const got = adoptCopies(storage, NS, ["tab-aaaaaa", "tab-bbbbbb"]);
    expect(got.frontier.get("laptop")).toEqual(stamp("laptop", T0 + 1_000));
    expect(got.frontier.get("phone")).toEqual(stamp("phone", T0 + 2_000));
    expect(got.frontier.has("tab-aaaaaa")).toBe(true);
    expect(got.frontier.has("tab-bbbbbb")).toBe(true);
  });

  it("keeps the newer stamp when two tabs saw the same device", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", saw("laptop", T0 + 1_000), "milk");
    leftBehind(storage, "tab-bbbbbb", saw("laptop", T0 + 5_000), "bread");
    const one = adoptCopies(storage, NS, ["tab-aaaaaa", "tab-bbbbbb"]).frontier;
    const two = adoptCopies(storage, NS, ["tab-bbbbbb", "tab-aaaaaa"]).frontier;
    expect(one.get("laptop")?.wall).toBe(T0 + 5_000);
    expect(two.get("laptop")?.wall).toBe(T0 + 5_000);
  });

  it("has an empty frontier when there are no tabs to read", () => {
    expect(adoptCopies(new FakeStorage(), NS, []).frontier.size).toBe(0);
  });

  it("leaves out what a tab it could not read had seen", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", saw("laptop", T0 + 1_000), "milk");
    leftBehind(storage, "tab-bbbbbb", saw("phone", T0 + 2_000), "bread");
    for (const key of copyKeys(NS, "tab-bbbbbb")) storage.setItem(key, "damaged");
    const got = adoptCopies(storage, NS, ["tab-aaaaaa", "tab-bbbbbb"]);
    expect(got.frontier.has("laptop")).toBe(true);
    expect(got.frontier.has("phone")).toBe(false);
    expect(got.frontier.has("tab-bbbbbb")).toBe(false);
  });

  it("reads the frontier of a tab that version 1 saved from its list", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", emptyFrontier(), "milk");
    const got = adoptCopies(storage, NS, ["tab-aaaaaa"]);
    expect([...got.frontier.keys()]).toEqual(["tab-aaaaaa"]);
  });
});
