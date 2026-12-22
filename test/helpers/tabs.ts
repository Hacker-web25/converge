import { vi } from "vitest";
import type { Mounted } from "../../src/web/app";
import { MemoryHub } from "../../src/web/link";
import { NAME_KEY } from "../../src/web/remembered";
import { TabSession, type TabDeps } from "../../src/web/session";
import { mountTab, type TabPageOptions } from "../../src/web/tabpage";
import { FakeLocks } from "./fake-locks";
import { FakeStorage } from "./fake-storage";
import { mulberry32 } from "./prng";

/** The browser that tabs are opened in: one local storage, one lock manager, one channel. */
export function browser(seed = 1) {
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const hub = new MemoryHub();
  const sessions: TabSession[] = [];
  const pages: Mounted[] = [];
  let tabs = 0;
  let next = seed;

  /** Open a tab: a session, and the page for it in a root of its own. */
  async function tab(extra: Partial<TabDeps> = {}, options: TabPageOptions = {}, session = new FakeStorage()) {
    tabs += 1;
    const start = 1_700_000_000_000 + tabs * 1_000;
    const opened = await TabSession.open({
      storage,
      session,
      locks,
      channel: () => hub.link(),
      random: mulberry32(next++),
      now: () => start,
      ...extra,
    });
    sessions.push(opened);
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountTab(root, opened, options);
    pages.push(mounted);
    return { session: opened, root, mounted, sessionStorage: session };
  }

  /** Take every page and tab down, and the document with them. */
  function close(): void {
    for (const page of pages.splice(0)) page.unmount();
    for (const opened of sessions.splice(0)) opened.close();
    document.body.replaceChildren();
    document.title = "";
  }

  return { storage, locks, hub, tab, close };
}

/** What a tab's page lists, in order. */
export function listed(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLInputElement>(".items .text")].map((input) => input.value);
}

/** Type into the add box of a page and submit it, as a person would. */
export function addOnPage(root: HTMLElement, text: string): void {
  const form = root.querySelector<HTMLFormElement>("form.add")!;
  form.querySelector<HTMLInputElement>("input")!.value = text;
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

export function rowOf(root: HTMLElement, text: string): HTMLElement {
  const row = [...root.querySelectorAll<HTMLElement>(".items > li")].find(
    (li) => li.querySelector<HTMLInputElement>(".text")!.value === text,
  );
  if (!row) throw new Error(`no row says ${JSON.stringify(text)}`);
  return row;
}

export function click(element: Element): void {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

/** Give a tab's session storage the name a reload would have found there. */
export function rememberedAs(name: string): FakeStorage {
  const session = new FakeStorage();
  session.setItem(NAME_KEY, name);
  return session;
}

/**
 * How many times a page asks about the tabs in five seconds of fake time. After a page has been taken
 * down it must be none: a poll that outlives its page keeps running after the test is over. (The count
 * of timers will not do, as the page's own timer is not the only one: focusing a box starts some in jsdom.)
 */
export function pollsInFiveSeconds(): number {
  const polling = vi.spyOn(TabSession.prototype, "refreshTabs");
  vi.advanceTimersByTime(5_000);
  const polls = polling.mock.calls.length;
  polling.mockRestore();
  return polls;
}
