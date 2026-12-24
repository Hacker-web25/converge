// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTab, type BrowserParts, type RunningTab } from "../src/web/tabs-main";
import { RELAY_KEY, saveRelaySettings } from "../src/web/relay-settings";
import { FakeBroadcast } from "./helpers/fake-broadcast";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeRelayNetwork } from "./helpers/fake-relay";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";
import { addOnPage, listed } from "./helpers/tabs";

const running: RunningTab[] = [];
const SETTINGS = { url: "wss://relay.example.com", room: "family" };

beforeEach(() => {
  vi.useFakeTimers();
  const random = mulberry32(2024);
  vi.spyOn(Math, "random").mockImplementation(() => random());
});

afterEach(() => {
  for (const tab of running.splice(0)) {
    tab.page.unmount();
    tab.session.close();
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** One browser: its own storage, locks and tab channel, on a network that all the browsers in a test share. */
function device(network: FakeRelayNetwork, over: Partial<BrowserParts> = {}) {
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const broadcast = new FakeBroadcast();
  const reloads = { count: 0 };
  const parts = (extra: Partial<BrowserParts> = {}): BrowserParts => ({
    localStorage: () => storage,
    sessionStorage: () => new FakeStorage(),
    locks: () => locks,
    channel: broadcast.open,
    socket: network.open,
    reload: () => (reloads.count += 1),
    ...over,
    ...extra,
  });
  const start = async (extra: Partial<BrowserParts> = {}) => {
    const root = document.createElement("div");
    document.body.append(root);
    const tab = await startTab(root, parts(extra));
    running.push(tab);
    return { root, ...tab };
  };
  return { storage, broadcast, reloads, start };
}

const panelOf = (root: HTMLElement) => root.querySelector<HTMLElement>(".relay");

describe("a tab in a browser that has no WebSocket", () => {
  it("offers no relay, and works as before", async () => {
    const network = new FakeRelayNetwork();
    const { start } = device(network, { socket: undefined });
    const { root, relay } = await start();
    expect(panelOf(root)).toBeNull();
    expect(relay).toBeUndefined();
    addOnPage(root, "milk");
    expect(listed(root)).toEqual(["milk"]);
  });

  it("ignores a relay that was saved, because it has no way to reach it", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage } = device(network, { socket: undefined });
    saveRelaySettings(storage, SETTINGS);
    const { relay } = await start();
    expect(relay).toBeUndefined();
  });
});

describe("a tab that has no relay saved", () => {
  it("shows the form to connect, and opens no socket", async () => {
    const network = new FakeRelayNetwork();
    const { start } = device(network);
    const { root, relay } = await start();
    expect(relay).toBeUndefined();
    expect(panelOf(root)!.querySelector("form")).not.toBeNull();
    expect(network.sockets).toEqual([]);
  });

  it("puts the panel between the header and the list", async () => {
    const network = new FakeRelayNetwork();
    const { start } = device(network);
    const { root } = await start();
    const app = root.querySelector(".tab-app")!;
    const order = [...app.children];
    const panelAt = order.findIndex((entry) => entry.querySelector(".relay") !== null);
    expect(panelAt).toBeGreaterThan(order.findIndex((entry) => entry.matches("header")));
    expect(panelAt).toBeLessThan(order.findIndex((entry) => entry.matches(".tab-device")));
  });

  it("does not take a relay from the address of the page", async () => {
    const network = new FakeRelayNetwork();
    const { start } = device(network);
    window.history.pushState({}, "", "/?relay=wss://evil.example&room=stolen");
    try {
      const { relay } = await start();
      expect(relay).toBeUndefined();
      expect(network.sockets).toEqual([]);
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("saves what is entered and loads the page again, as the panel's connect button does", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage, reloads } = device(network);
    const { root } = await start();
    root.querySelector<HTMLInputElement>('input[name="url"]')!.value = "wss://relay.example.com";
    root.querySelector<HTMLInputElement>('input[name="room"]')!.value = "family";
    root.querySelector<HTMLFormElement>(".relay form")!.requestSubmit();
    expect(JSON.parse(storage.getItem(RELAY_KEY)!)).toEqual(SETTINGS);
    expect(reloads.count).toBe(1);
  });
});

describe("a tab that has a relay saved", () => {
  it("opens a socket to the room and shows how the connection stands", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage } = device(network);
    saveRelaySettings(storage, SETTINGS);
    const { root, relay } = await start();
    expect(relay).toEqual(SETTINGS);
    expect(network.sockets.map((socket) => socket.url)).toEqual(["wss://relay.example.com/room/family"]);
    expect(panelOf(root)!.dataset.state).toBe("connecting");
    network.connectAll();
    expect(panelOf(root)!.dataset.state).toBe("open");
    network.dropAll();
    expect(panelOf(root)!.dataset.state).toBe("waiting");
  });

  it("treats a saved relay that is not valid as none", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage } = device(network);
    storage.setItem(RELAY_KEY, '{"url":"https://relay.example.com","room":"family"}');
    const { relay, root } = await start();
    expect(relay).toBeUndefined();
    expect(panelOf(root)!.querySelector("form")).not.toBeNull();
  });

  it("refuses a ws:// relay on an https page", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage } = device(network, { secure: true });
    saveRelaySettings(storage, { url: "ws://relay.example.com", room: "family" });
    const { relay } = await start();
    expect(relay).toBeUndefined();
    expect(network.sockets).toEqual([]);
  });

  it("tells the form that a page on https cannot use a ws:// relay", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage, reloads } = device(network, { secure: true });
    const { root } = await start();
    root.querySelector<HTMLInputElement>('input[name="url"]')!.value = "ws://relay.example.com";
    root.querySelector<HTMLInputElement>('input[name="room"]')!.value = "family";
    root.querySelector<HTMLFormElement>(".relay form")!.requestSubmit();
    expect(root.querySelector(".relay .error")!.textContent).toMatch(/https/);
    expect(storage.getItem(RELAY_KEY)).toBeNull();
    expect(reloads.count).toBe(0);
  });

  it("forgets the relay and loads the page again when disconnected", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage, reloads } = device(network);
    saveRelaySettings(storage, SETTINGS);
    const { root } = await start();
    root.querySelector<HTMLButtonElement>("[data-action=relay-disconnect]")!.click();
    expect(storage.getItem(RELAY_KEY)).toBeNull();
    expect(reloads.count).toBe(1);
  });

  it("greets on connecting, so a device that was away is brought up to date", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage } = device(network);
    saveRelaySettings(storage, SETTINGS);
    await start();
    expect(network.sockets[0]!.sent).toEqual([]);
    network.connectAll();
    expect(network.sockets[0]!.sent).toHaveLength(1);
    expect(network.sockets[0]!.sent[0]).toContain("converge-sync");
  });
});

describe("two browsers on one relay", () => {
  async function pair() {
    const network = new FakeRelayNetwork();
    const phone = device(network);
    const laptop = device(network);
    saveRelaySettings(phone.storage, SETTINGS);
    saveRelaySettings(laptop.storage, SETTINGS);
    const a = await phone.start();
    const b = await laptop.start();
    network.connectAll();
    network.pump();
    return { network, phone, laptop, a, b };
  }

  it("share a list: what one adds, the other shows, and the other's edit comes back", async () => {
    const { network, a, b } = await pair();
    addOnPage(a.root, "milk");
    network.pump();
    expect(listed(b.root)).toEqual(["milk"]);
    addOnPage(b.root, "bread");
    network.pump();
    expect(listed(a.root)).toEqual(["milk", "bread"]);
    expect(a.session.view().digest).toBe(b.session.view().digest);
  });

  it("do not share with a browser in another room", async () => {
    const { network, a } = await pair();
    const other = device(network);
    saveRelaySettings(other.storage, { url: SETTINGS.url, room: "strangers" });
    const c = await other.start();
    network.connectAll();
    addOnPage(a.root, "private");
    network.pump();
    expect(listed(c.root)).toEqual([]);
  });

  it("catch up after the relay was down: edits made on both sides meanwhile meet when it is back", async () => {
    const { network, a, b } = await pair();
    addOnPage(a.root, "one");
    network.pump();
    network.dropAll();
    network.queue.length = 0;
    addOnPage(a.root, "while away, from the phone");
    addOnPage(b.root, "while away, from the laptop");
    network.pump();
    expect(listed(a.root)).toEqual(["one", "while away, from the phone"]);
    expect(listed(b.root)).toEqual(["one", "while away, from the laptop"]);
    // the first wait is between 250 and 500 ms, and the relay is back by then
    await vi.advanceTimersByTimeAsync(600);
    network.connectAll();
    network.pump();
    expect(listed(a.root).sort()).toEqual(["one", "while away, from the laptop", "while away, from the phone"]);
    expect(a.session.view().digest).toBe(b.session.view().digest);
  });

  it("keep trying while the relay stays down, and sync the moment it is back", async () => {
    const { network, a, b } = await pair();
    network.dropAll();
    const before = network.sockets.length;
    for (let round = 0; round < 3; round += 1) {
      await vi.advanceTimersByTimeAsync(40_000);
      network.failAll();
    }
    // each of the two tabs made a new attempt after every wait, and each attempt failed
    expect(network.sockets.length).toBe(before + 6);
    addOnPage(a.root, "from the phone");
    await vi.advanceTimersByTimeAsync(40_000);
    network.connectAll();
    network.pump();
    expect(listed(b.root)).toEqual(["from the phone"]);
  });
});

describe("the tabs of one browser, with a relay that cannot be reached", () => {
  it("still share directly with each other", async () => {
    const network = new FakeRelayNetwork();
    const phone = device(network);
    saveRelaySettings(phone.storage, SETTINGS);
    const first = await phone.start();
    const second = await phone.start();
    addOnPage(first.root, "milk");
    phone.broadcast.flush();
    expect(listed(second.root)).toEqual(["milk"]);
    expect(network.sockets.every((socket) => socket.readyState === 0)).toBe(true);
  });

  it("reach a second browser through the relay, each tab on its own socket", async () => {
    const network = new FakeRelayNetwork();
    const phone = device(network);
    const laptop = device(network);
    saveRelaySettings(phone.storage, SETTINGS);
    saveRelaySettings(laptop.storage, SETTINGS);
    const one = await phone.start();
    const two = await phone.start();
    const far = await laptop.start();
    expect(network.sockets).toHaveLength(3);
    network.connectAll();
    network.pump();
    addOnPage(far.root, "from afar");
    network.pump();
    phone.broadcast.flush();
    network.pump();
    expect(listed(one.root)).toEqual(["from afar"]);
    expect(listed(two.root)).toEqual(["from afar"]);
  });
});

describe("taking the page down", () => {
  it("takes the panel down with it and closes the socket when the session closes", async () => {
    const network = new FakeRelayNetwork();
    const { start, storage } = device(network);
    saveRelaySettings(storage, SETTINGS);
    const { root, page, session } = await start();
    network.connectAll();
    page.unmount();
    session.close();
    expect(root.querySelector(".relay")).toBeNull();
    expect(network.sockets[0]!.readyState).toBe(3);
  });
});
