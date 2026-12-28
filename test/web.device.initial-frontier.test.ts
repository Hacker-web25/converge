import { describe, expect, it } from "vitest";
import { decodeChecklist } from "../src/codec";
import { emptyChecklist } from "../src/checklist";
import { emptyFrontier, observe, sameFrontier } from "../src/frontier";
import { compareHlc, type Hlc } from "../src/hlc";
import { Device } from "../src/web/device";
import { copyKeys } from "../src/web/keys";
import { MemoryHub } from "../src/web/link";
import { FakeStorage } from "./helpers/fake-storage";

const T0 = 1_700_000_000_000;

function open(id: string, storage: FakeStorage, extra: Partial<ConstructorParameters<typeof Device>[0]> = {}): Device {
  return new Device({ id, storage, link: new MemoryHub().link(), now: () => T0, ...extra });
}

function savedFrontiers(storage: FakeStorage, id: string) {
  return copyKeys("converge", id).map((key) => {
    const result = decodeChecklist(storage.getItem(key) as string);
    if (!result.ok) throw new Error(result.error);
    return result.frontier;
  });
}

/** A frontier that says a device called `node` was seen at this wall time, with nothing in any list to show it. */
const seen = (node: string, wall: number, counter = 0) => observe(emptyFrontier(), { wall, counter, node });

describe("a Device that is given a frontier to start with", () => {
  it("saves it with the list, even though no list shows the stamps in it", () => {
    const storage = new FakeStorage();
    const device = open("tab-bbbbbb", storage, { initial: emptyChecklist(), initialFrontier: seen("tab-aaaaaa", T0 + 500, 7) });
    expect(device.frontier.get("tab-aaaaaa")).toEqual({ wall: T0 + 500, counter: 7, node: "tab-aaaaaa" });
    for (const frontier of savedFrontiers(storage, "tab-bbbbbb")) {
      expect(sameFrontier(frontier, device.frontier)).toBe(true);
    }
  });

  it("saves a frontier that moved even when the list is the one that was saved", () => {
    const storage = new FakeStorage();
    open("phone", storage).add("milk");
    const before = storage.writes;
    const device = open("phone", storage, { initialFrontier: seen("laptop", T0 + 9_000) });
    expect(storage.writes).toBeGreaterThan(before);
    expect(device.items().map((item) => item.text)).toEqual(["milk"]);
    for (const frontier of savedFrontiers(storage, "phone")) {
      expect(frontier.get("laptop")).toEqual({ wall: T0 + 9_000, counter: 0, node: "laptop" });
    }
  });

  it("writes nothing when what it was given is already what was saved", () => {
    const storage = new FakeStorage();
    const first = open("phone", storage);
    first.add("milk");
    first.close();
    const before = storage.writes;
    const again = open("phone", storage, { initial: first.state, initialFrontier: first.frontier });
    expect(storage.writes).toBe(before);
    expect(sameFrontier(again.frontier, first.frontier)).toBe(true);
  });

  it("keeps the newer stamp for a device when the saved frontier and the one given both have one", () => {
    const storage = new FakeStorage();
    open("phone", storage, { initialFrontier: seen("laptop", T0 + 2_000) });
    const device = open("phone", storage, { initialFrontier: seen("laptop", T0 + 1_000) });
    expect(device.frontier.get("laptop")?.wall).toBe(T0 + 2_000);
  });

  it("moves its clock past the newest stamp it was given, so that it never stamps behind a device it saw", () => {
    const storage = new FakeStorage();
    const device = open("tab-bbbbbb", storage, { initialFrontier: seen("tab-aaaaaa", T0 + 60_000, 4) });
    device.add("milk");
    const own = device.frontier.get("tab-bbbbbb") as Hlc;
    expect(compareHlc(own, { wall: T0 + 60_000, counter: 4, node: "tab-aaaaaa" })).toBeGreaterThan(0);
  });
});
