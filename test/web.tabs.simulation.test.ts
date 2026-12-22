import { describe, expect, it } from "vitest";
import { MemoryHub } from "../src/web/link";
import { TAB_NAMESPACE, TabSession, type EditResult } from "../src/web/session";
import { isTabName } from "../src/web/tabname";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32, pick, randomInt } from "./helpers/prng";

interface Options {
  /** How many operations to run. */
  readonly steps: number;
  /** How the channel between the tabs misbehaves. */
  readonly loss?: number;
  readonly duplicate?: number;
  readonly reorder?: boolean;
}

interface OpenTab {
  readonly session: TabSession;
  /** The tab's own session storage, which a reload and a duplicate start from. */
  readonly own: FakeStorage;
}

/** Let the promises that release a tab's lock run. Nothing here waits on a timer, so this is quick. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}
const MAX_TABS = 5;

/** What the run did that the end of it must still show. */
interface Ledger {
  /** Every item that was added, with the text it was added with. */
  readonly added: Map<string, string>;
  /** Items whose text was changed: what they say at the end is a matter of which change won. */
  readonly retexted: Set<string>;
  /** Items that were removed or restored: whether they are on the list at the end is a matter of which came last. */
  readonly moved: Set<string>;
}

/**
 * Run a random life of tabs on one browser: tabs open, reload, are duplicated and close,
 * and edits are made in whichever are open, with the channel between them losing, repeating
 * and reordering what it carries. Returns what was done, and the world it was done in.
 */
async function life(seed: number, options: Options) {
  const random = mulberry32(seed);
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const hub = new MemoryHub({ loss: options.loss ?? 0, duplicate: options.duplicate ?? 0, reorder: options.reorder ?? false, random });
  const tabs: OpenTab[] = [];
  const ledger: Ledger = { added: new Map(), retexted: new Set(), moved: new Set() };
  let time = 1_700_000_000_000;
  let counter = 0;

  const open = async (own: FakeStorage): Promise<OpenTab> => {
    const skew = randomInt(random, 10_000) - 5_000; // the clocks of tabs on one machine agree, but not to the millisecond
    const tabRandom = mulberry32(seed * 1_000 + counter++);
    const session = await TabSession.open({
      storage,
      session: own,
      locks,
      channel: () => hub.link(),
      random: tabRandom,
      now: () => time + skew,
    });
    const tab = { session, own };
    tabs.push(tab);
    return tab;
  };

  const closeTab = async (tab: OpenTab): Promise<void> => {
    tab.session.close();
    tabs.splice(tabs.indexOf(tab), 1);
    await settle(); // so that the browser lets go of its name
  };

  const record = (result: EditResult, text?: string): void => {
    if (result.ok && text !== undefined) ledger.added.set(result.id, text);
  };

  const edit = (tab: OpenTab): void => {
    const view = tab.session.view();
    const choice = randomInt(random, 10);
    if (choice < 4 || view.items.length === 0) {
      const text = `item ${counter++}`;
      record(tab.session.add(text), text);
    } else if (choice < 6) {
      const item = pick(random, view.items);
      const text = `${item.text}+`;
      if (tab.session.setText(item.id, text).ok) ledger.retexted.add(item.id);
    } else if (choice < 8) {
      tab.session.toggle(pick(random, view.items).id);
    } else if (choice < 9 || view.removed.length === 0) {
      const item = pick(random, view.items);
      if (tab.session.remove(item.id).ok) ledger.moved.add(item.id);
    } else {
      const item = pick(random, view.removed);
      if (tab.session.restore(item.id).ok) ledger.moved.add(item.id);
    }
  };

  for (let step = 0; step < options.steps; step++) {
    time += 1 + randomInt(random, 40);
    const roll = random();
    const some = tabs.length > 0;
    if (roll < 0.1 && tabs.length < MAX_TABS) {
      await open(new FakeStorage());
    } else if (roll < 0.18 && some) {
      const tab = pick(random, tabs);
      await closeTab(tab);
      await open(tab.own); // a reload: the same tab, from what its session storage kept
    } else if (roll < 0.23 && some && tabs.length < MAX_TABS) {
      const copy = new FakeStorage();
      for (const [key, value] of pick(random, tabs).own.items) copy.setItem(key, value);
      await open(copy); // a duplicate starts with its parent's session storage
    } else if (roll < 0.33 && some) {
      await closeTab(pick(random, tabs));
    } else if (roll < 0.45) {
      hub.flush();
    } else if (some) {
      edit(pick(random, tabs));
    } else {
      await open(new FakeStorage());
    }
  }
  return { random, storage, locks, hub, tabs, ledger, open, closeTab, seed };
}

type World = Awaited<ReturnType<typeof life>>;

/** Let the open tabs tell each other what they have, as many times as it takes, and say whether they came to agree. */
function agree(world: World, rounds = 40): boolean {
  for (let round = 0; round < rounds; round++) {
    world.hub.flush();
    if (new Set(world.tabs.map((tab) => tab.session.view().digest)).size <= 1) return true;
    for (const tab of world.tabs) tab.session.device.greet();
  }
  world.hub.flush();
  return new Set(world.tabs.map((tab) => tab.session.view().digest)).size <= 1;
}

const namesStored = (storage: FakeStorage) => new Set([...storage.items.keys()].map((key) => key.split(":")[1]));

/** What must be true of a list that has everything every tab ever kept. */
function expectNothingLost(world: World, final: TabSession): void {
  const view = final.view();
  const byId = new Map([...view.items, ...view.removed].map((item) => [item.id, item]));
  const present = new Set(view.items.map((item) => item.id));
  for (const [id, text] of world.ledger.added) {
    const item = byId.get(id);
    expect(item, `seed ${world.seed}: item ${id} (${text}) was lost`).toBeDefined();
    if (!world.ledger.retexted.has(id)) expect(item!.text, `seed ${world.seed}: item ${id} changed its text`).toBe(text);
    if (!world.ledger.moved.has(id)) expect(present.has(id), `seed ${world.seed}: item ${id} (${text}) is not on the list`).toBe(true);
  }
}

describe("a life of tabs", () => {
  it("loses nothing when tabs open, reload, duplicate and close, and a new tab takes over what they left", async () => {
    for (let seed = 1; seed <= 30; seed++) {
      const world = await life(seed, { steps: 120 });
      expect(agree(world), `seed ${seed}: the open tabs did not come to agree`).toBe(true);

      // Every tab goes. A new one opens and takes over what is left.
      for (const tab of [...world.tabs]) await world.closeTab(tab);
      const left = namesStored(world.storage);
      const final = await world.open(new FakeStorage());
      expect(new Set(final.session.view().adopted), `seed ${seed}: what was taken over`).toEqual(left);
      expect(namesStored(world.storage), `seed ${seed}: what is kept once it is taken over`).toEqual(
        left.size === 0 ? new Set() : new Set([final.session.name]),
      );
      expectNothingLost(world, final.session);
      final.session.close();
    }
  }, 60_000);

  it("loses nothing either when the channel loses, repeats and reorders what it carries", async () => {
    for (let seed = 101; seed <= 120; seed++) {
      const world = await life(seed, { steps: 120, loss: 0.3, duplicate: 0.2, reorder: true });
      expect(agree(world), `seed ${seed}: the open tabs did not come to agree`).toBe(true);
      for (const tab of [...world.tabs]) await world.closeTab(tab);
      const final = await world.open(new FakeStorage());
      expectNothingLost(world, final.session);
      final.session.close();
    }
  }, 60_000);

  it("brings the open tabs to the same list, whatever the others did before it", async () => {
    for (let seed = 201; seed <= 220; seed++) {
      const world = await life(seed, { steps: 80, loss: 0.2, reorder: true });
      // two more tabs, which may have to take over what closed tabs left, and which must then agree with the rest
      await world.open(new FakeStorage());
      await world.open(new FakeStorage());
      expect(agree(world), `seed ${seed}: the open tabs did not come to agree`).toBe(true);
      const digests = new Set(world.tabs.map((tab) => tab.session.view().digest));
      expect(digests.size).toBe(1);
      for (const tab of [...world.tabs]) await world.closeTab(tab);
    }
  }, 60_000);

  it("keeps lists only under the tab page's prefix and under names that tabs draw", async () => {
    for (let seed = 301; seed <= 310; seed++) {
      const world = await life(seed, { steps: 100 });
      for (const key of world.storage.items.keys()) expect(key.startsWith(`${TAB_NAMESPACE}:`), key).toBe(true);
      for (const name of namesStored(world.storage)) expect(isTabName(name!), name).toBe(true);
      for (const tab of [...world.tabs]) await world.closeTab(tab);
    }
  });

  it("is repeatable: the same seed does the same things", async () => {
    const one = await life(42, { steps: 100 });
    const two = await life(42, { steps: 100 });
    expect([...one.ledger.added.values()]).toEqual([...two.ledger.added.values()]);
    expect(one.tabs.map((tab) => tab.session.name)).toEqual(two.tabs.map((tab) => tab.session.name));
    for (const tab of [...one.tabs]) await one.closeTab(tab);
    for (const tab of [...two.tabs]) await two.closeTab(tab);
  });

  it("leaves no lock held once every tab is closed", async () => {
    const world = await life(9, { steps: 100 });
    for (const tab of [...world.tabs]) await world.closeTab(tab);
    expect([...world.locks.held]).toEqual([]);
  });
});
