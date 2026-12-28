import { describe, expect, it } from "vitest";
import { decodeChecklist } from "../src/codec";
import { copyKeys } from "../src/web/keys";
import { MemoryHub } from "../src/web/link";
import { TAB_NAMESPACE, TabSession } from "../src/web/session";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";
import { V1_MILK, V1_TWO_DEVICES } from "./helpers/v1-documents";

const CLOSED = "tab-oldaaa";

/** What a browser looks like after a tab of an earlier version of the page was closed. */
function afterOldTab(...documents: [string, string]) {
  const storage = new FakeStorage();
  copyKeys(TAB_NAMESPACE, CLOSED).forEach((key, i) => storage.setItem(key, documents[i] as string));
  const open = () =>
    TabSession.open({
      storage,
      session: new FakeStorage(),
      locks: new FakeLocks(),
      channel: () => new MemoryHub().link(),
      random: mulberry32(9),
      now: () => 1_700_000_000_000,
    });
  return { storage, open };
}

function saved(storage: FakeStorage, name: string) {
  return copyKeys(TAB_NAMESPACE, name).map((key) => {
    const text = storage.getItem(key);
    if (text === null) throw new Error(`nothing saved under ${key}`);
    const result = decodeChecklist(text);
    if (!result.ok) throw new Error(result.error);
    return { text, ...result };
  });
}

describe("a tab that finds copies saved under version 1 of the format", () => {
  it("adopts the list, and saves it under its own name in version 2", async () => {
    const { storage, open } = afterOldTab(V1_TWO_DEVICES, V1_TWO_DEVICES);
    const tab = await open();
    expect(tab.adopted).toEqual([CLOSED]);
    expect(tab.device.items().map((item) => item.text)).toEqual(["eggs 🥚"]);
    const copies = saved(storage, tab.name);
    expect(copies.map((copy) => copy.version)).toEqual([2, 2]);
    expect(copies[0]?.text).toBe(copies[1]?.text);
    tab.close();
  });

  it("takes over the frontier that the list showed, from the devices that wrote it", async () => {
    const { storage, open } = afterOldTab(V1_TWO_DEVICES, V1_TWO_DEVICES);
    const tab = await open();
    expect([...tab.device.frontier.keys()].sort()).toEqual(["laptop", "phone"]);
    for (const copy of saved(storage, tab.name)) {
      expect(copy.frontier.get("phone")).toEqual({ wall: 2_000, counter: 5, node: "phone" });
      expect(copy.frontier.get("laptop")).toEqual({ wall: 2_000, counter: 3, node: "laptop" });
    }
    tab.close();
  });

  it("forgets the old tab's copies once its own are saved", async () => {
    const { storage, open } = afterOldTab(V1_TWO_DEVICES, V1_TWO_DEVICES);
    const tab = await open();
    for (const key of copyKeys(TAB_NAMESPACE, CLOSED)) expect(storage.getItem(key)).toBeNull();
    tab.close();
  });

  it("adopts a list with one copy in version 1 and the other damaged, and still saves version 2", async () => {
    const { storage, open } = afterOldTab(V1_MILK, "damaged");
    const tab = await open();
    expect(tab.device.items().map((item) => item.text)).toEqual(["milk"]);
    expect(saved(storage, tab.name).map((copy) => copy.version)).toEqual([2, 2]);
    tab.close();
  });
});
