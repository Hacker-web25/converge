import type { Mounted } from "./app";
import type { LockManagerLike } from "./claims";
import { h } from "./dom";
import { BroadcastLink, CombinedLink, type ChannelLike, type Link } from "./link";
import { RelayLink, type RelayStatus, type SocketLike } from "./relay-link";
import { loadRelaySettings, relayAddress, saveRelaySettings, forgetRelaySettings, type RelaySettings } from "./relay-settings";
import { mountRelayPanel } from "./relaypanel";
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
  /** Open a WebSocket, if the browser has them. Without it the page offers no relay. */
  readonly socket?: ((url: string) => SocketLike) | undefined;
  /** Run something once after a wait, and say how to cancel it. Default: `setTimeout`. */
  readonly after?: ((run: () => void, ms: number) => () => void) | undefined;
  /** Whether the page is on https, which rules out a ws:// relay. Default false. */
  readonly secure?: boolean | undefined;
  /** Load the page again, which is how a tab takes on or drops a relay. Default: do nothing. */
  readonly reload?: (() => void) | undefined;
}

/** A tab that is running. */
export interface RunningTab {
  readonly session: TabSession;
  readonly page: Mounted;
  /** The relay and room the tab was opened on, if it was opened on one. */
  readonly relay: RelaySettings | undefined;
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
  const storage = ask(parts.localStorage) ?? BLOCKED;
  const socket = parts.socket;
  const after = parts.after ?? ((run: () => void, ms: number) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  });
  // The relay a tab uses is what was saved when it opened. Nothing reads it from the address of the
  // page, so a link someone else wrote cannot point a person's list at their server.
  const relay = socket ? loadRelaySettings(storage, { secure: parts.secure ?? false }) : undefined;
  let relayStatus: RelayStatus | undefined;
  const statusListeners = new Set<() => void>();
  const setRelayStatus = (status: RelayStatus): void => {
    relayStatus = status;
    for (const listener of [...statusListeners]) listener();
  };
  const session = await TabSession.open({
    storage,
    session: ask(parts.sessionStorage) ?? new MemoryStorage(),
    locks: ask(parts.locks),
    channel: () => {
      const local = open ? new BroadcastLink(open(CHANNEL_NAME)) : ALONE;
      if (!relay || !socket) return local;
      // The tabs of this browser keep reaching each other directly, so a relay that is down costs them nothing.
      const link = new RelayLink({ url: relayAddress(relay), open: socket, after });
      link.listenStatus(setRelayStatus);
      setRelayStatus(link.status);
      return new CombinedLink([local, link]);
    },
  });
  const tab = mountTab(root, session);
  if (!open) root.prepend(h("p", { class: "notice", role: "note" }, NO_SHARING));
  let panel: { unmount(): void } | undefined;
  if (socket) {
    const holder = h("div");
    const app = root.querySelector(".tab-app");
    app?.insertBefore(holder, app.querySelector(".tab-device"));
    panel = mountRelayPanel(holder, {
      settings: relay,
      status: () => relayStatus,
      listenStatus: (handler) => {
        statusListeners.add(handler);
        return () => statusListeners.delete(handler);
      },
      secure: parts.secure ?? false,
      random: Math.random,
      save: (settings) => saveRelaySettings(storage, settings),
      forget: () => forgetRelaySettings(storage),
      reload: parts.reload ?? (() => undefined),
    });
  }
  const page: Mounted = {
    refresh: tab.refresh,
    unmount() {
      panel?.unmount();
      tab.unmount();
    },
  };
  return { session, page, relay };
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
    socket: typeof WebSocket === "function" ? (url) => new WebSocket(url) as unknown as SocketLike : undefined,
    secure: window.location.protocol === "https:",
    reload: () => window.location.reload(),
  }).catch((error: unknown) => showFailure(root, error));
}
