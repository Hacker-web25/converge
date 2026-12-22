import type { Mounted } from "./app";
import type { LockManagerLike } from "./claims";
import { h } from "./dom";
import { BroadcastLink, type ChannelLike, type Link } from "./link";
import { TabSession } from "./session";
import { MemoryStorage, type ListableStorage, type StorageLike } from "./storage-store";
import { mountTab } from "./tabpage";

/** The name of the channel the tabs talk on. It is not the demo's: the two pages never hear each other. */
export const CHANNEL_NAME = "converge-tabs";

/**
 * The parts of the browser that a tab uses. Each is a function, because asking a browser that
 * blocks site data for `localStorage` throws, and each can be missing, as in an older browser.
 */
export interface BrowserParts {
  /** What every tab of the site shares, and keeps: where the lists are saved. */
  readonly localStorage: () => ListableStorage | undefined;
  /** What one tab keeps through a reload: where the tab's name is kept. */
  readonly sessionStorage: () => StorageLike | undefined;
  /** What lets tabs hold names. */
  readonly locks: () => LockManagerLike | undefined;
  /** Open a channel that every tab of the site is on, if the browser has them. */
  readonly channel: ((name: string) => ChannelLike) | undefined;
}

/** A tab that is running. */
export interface RunningTab {
  readonly session: TabSession;
  readonly page: Mounted;
}

/** Ask the browser for something that may throw or not be there. */
function ask<T>(get: () => T | undefined): T | undefined {
  try {
    return get();
  } catch {
    return undefined;
  }
}

/** A storage that keeps nothing, for a browser that will not let the page have one. Writing to it fails. */
const BLOCKED: ListableStorage = {
  length: 0,
  key: () => null,
  getItem: () => null,
  setItem: () => {
    throw new Error("this browser does not let the page save anything");
  },
  removeItem: () => undefined,
};

/** A link that reaches nobody, for a browser that cannot talk between tabs. */
const ALONE: Link = {
  send: () => undefined,
  listen: () => () => undefined,
  close: () => undefined,
};

const NO_SHARING = "This browser cannot share between tabs, so this tab works on its own.";

/**
 * Open this tab: find it a name, open its device, and put the page on the screen. Whatever the
 * browser will not give the page is done without: a tab that cannot save keeps its list in
 * memory and says so, one that cannot hold a name still gets one, and one that cannot talk to
 * the other tabs works on its own.
 */
export async function startTab(root: HTMLElement, parts: BrowserParts): Promise<RunningTab> {
  const open = parts.channel;
  const session = await TabSession.open({
    storage: ask(parts.localStorage) ?? BLOCKED,
    session: ask(parts.sessionStorage) ?? new MemoryStorage(),
    locks: ask(parts.locks),
    channel: () => (open ? new BroadcastLink(open(CHANNEL_NAME)) : ALONE),
  });
  const page = mountTab(root, session);
  if (!open) root.prepend(h("p", { class: "notice", role: "note" }, NO_SHARING));
  return { session, page };
}

/** Say that the tab could not be opened, where the page would have been. */
export function showFailure(root: HTMLElement, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  root.replaceChildren(h("p", { class: "error", role: "alert" }, `This tab could not be opened: ${reason}`));
}

const root = document.getElementById("app");
if (root) {
  startTab(root, {
    localStorage: () => window.localStorage,
    sessionStorage: () => window.sessionStorage,
    locks: () => navigator.locks as unknown as LockManagerLike | undefined,
    channel: typeof BroadcastChannel === "function" ? (name) => new BroadcastChannel(name) : undefined,
  }).catch((error: unknown) => showFailure(root, error));
}
