// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNEL_NAME, showFailure, startTab, type BrowserParts, type RunningTab } from "../src/web/tabs-main";
import { addOnPage, listed } from "./helpers/tabs";
import { FakeBroadcast } from "./helpers/fake-broadcast";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

const running: RunningTab[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  // Names come from Math.random in the page; a fixed sequence keeps a failure reproducible.
  const random = mulberry32(77);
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

function browser() {
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const broadcast = new FakeBroadcast();
  const parts = (over: Partial<BrowserParts> = {}): BrowserParts => ({
    localStorage: () => storage,
    sessionStorage: () => new FakeStorage(),
    locks: () => locks,
    channel: broadcast.open,
    ...over,
  });
  const start = async (over: Partial<BrowserParts> = {}) => {
    const root = document.createElement("div");
    document.body.append(root);
    const tab = await startTab(root, parts(over));
    running.push(tab);
    return { root, ...tab };
  };
  return { storage, locks, broadcast, start };
}

describe("startTab", () => {
  it("opens a tab with a name, on the channel all the tabs share", async () => {
    const { start, broadcast } = browser();
    const { root, session } = await start();
    expect(root.querySelector(".name")!.textContent).toBe(session.name);
    expect(broadcast.ends.map((end) => end.name)).toEqual([CHANNEL_NAME]);
  });

  it("shares the list with another tab", async () => {
    const { start, broadcast } = browser();
    const a = await start();
    const b = await start();
    addOnPage(a.root, "milk");
    broadcast.flush();
    expect(listed(b.root)).toEqual(["milk"]);
  });

  it("keeps the tab's name in the tab's own session storage, and its list in the shared one", async () => {
    const { start, storage } = browser();
    const own = new FakeStorage();
    const { root, session } = await start({ sessionStorage: () => own });
    addOnPage(root, "milk");
    expect(own.getItem("converge-tab:name")).toBe(session.name);
    expect([...storage.items.keys()].every((key) => key.startsWith(`converge-tabs:${session.name}:`))).toBe(true);
  });

  it("has no notice when the browser allows everything", async () => {
    const { start } = browser();
    const { root } = await start();
    expect([...root.querySelectorAll<HTMLElement>(".notice")].filter((notice) => !notice.hidden)).toEqual([]);
  });
});

describe("startTab in a browser that holds things back", () => {
  it("works from memory, and says so, where the page may not save", async () => {
    const { start } = browser();
    const { root, session } = await start({
      localStorage: () => {
        throw new Error("SecurityError");
      },
    });
    expect(session.remembers).toBe(false);
    addOnPage(root, "milk");
    expect(listed(root)).toEqual(["milk"]);
    const notice = root.querySelector<HTMLElement>("[data-notice=not-saving]")!;
    expect(notice.hidden).toBe(false);
  });

  it("works from memory where there is no local storage at all", async () => {
    const { start } = browser();
    const { session } = await start({ localStorage: () => undefined });
    expect(session.remembers).toBe(false);
  });

  it("still gets a name where there is no session storage, though it will not outlast a reload", async () => {
    const { start } = browser();
    const { session } = await start({
      sessionStorage: () => {
        throw new Error("SecurityError");
      },
    });
    expect(session.name).toMatch(/^tab-[a-z0-9]{6}$/);
  });

  it("works without locks, and does not know how many tabs are open", async () => {
    const { start } = browser();
    const { root, session } = await start({ locks: () => undefined });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(session.view().tabs).toBeUndefined();
    expect(root.querySelector<HTMLElement>(".tab-count")!.hidden).toBe(true);
  });

  it("works on its own where the browser has no channel, and says so", async () => {
    const { start } = browser();
    const { root } = await start({ channel: undefined });
    addOnPage(root, "milk");
    expect(listed(root)).toEqual(["milk"]);
    expect(root.firstElementChild!.textContent).toContain("cannot share between tabs");
  });

  it("does not let a channel that fails to open stop the tab from being opened with a clear error", async () => {
    const { start } = browser();
    await expect(
      start({
        channel: () => {
          throw new Error("no channel for you");
        },
      }),
    ).rejects.toThrow("no channel for you");
  });
});

describe("showFailure", () => {
  it("replaces the page with what went wrong, as text", () => {
    const root = document.createElement("div");
    root.append(document.createElement("p"));
    showFailure(root, new Error("<b>no</b>"));
    expect(root.querySelectorAll("p")).toHaveLength(1);
    expect(root.querySelector("b")).toBeNull();
    expect(root.textContent).toBe("This tab could not be opened: <b>no</b>");
    showFailure(root, "plain words");
    expect(root.textContent).toBe("This tab could not be opened: plain words");
  });
});
