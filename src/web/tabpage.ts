import type { Mounted } from "./app";
import { refusedByMessage, refusedMessage } from "./clock-notice";
import { h, setAttr, setText } from "./dom";
import { MAX_TEXT_LENGTH } from "./itemtext";
import { createItemList } from "./render";
import type { TabSession, TabView } from "./session";

/** How often, in real milliseconds, the page asks the browser how many tabs are open. */
export const TAB_POLL_MS = 1_000;

export interface TabPageOptions {
  /** Real milliseconds between asking how many tabs are open. Default 1000. */
  readonly pollMs?: number;
}

/** What the page says about how many tabs are open, or nothing where the browser cannot say. */
export function tabsMessage(tabs: number | undefined): string {
  if (tabs === undefined) return "";
  if (tabs <= 1) return "No other tab is open. Open this page in another tab to share the list.";
  return `${tabs} tabs of this page are open. They share this list.`;
}

/** What the page says about the lists this tab took over from tabs that were closed. */
export function adoptedMessage(count: number): string {
  if (count === 0) return "";
  return count === 1 ? "Picked up the list that a closed tab left behind." : `Picked up the lists that ${count} closed tabs left behind.`;
}

/** What the page says about saved lists that could not be read. */
export function unreadableMessage(count: number): string {
  if (count === 0) return "";
  return count === 1
    ? "A saved list from a closed tab could not be read, so it was left alone."
    : `${count} saved lists from closed tabs could not be read, so they were left alone.`;
}

/** What the page says when the tab had to change its name. */
export function renamedMessage(from: string | undefined): string {
  return from === undefined ? "" : `Another tab was using the name ${from}, so this tab took a new one.`;
}

const NOT_SAVING =
  "This browser is not letting the page save anything, so this tab's list is gone when you close it. Everything else works.";

/** The id of the item a page element belongs to, if it is inside an item's row. */
function itemOf(element: Element): string | undefined {
  return element.closest<HTMLElement>("[data-id]")?.dataset.id;
}

/**
 * Put one tab on the page, inside `root`, and wire it up: what the user does goes to the
 * session, and the page is drawn again from what the session then holds, which includes what
 * other tabs did. The page keeps no state of its own.
 */
export function mountTab(root: HTMLElement, session: TabSession, options: TabPageOptions = {}): Mounted {
  const pollMs = options.pollMs ?? TAB_POLL_MS;
  const name = h("code", { class: "name" });
  const fingerprint = h("code", { class: "fingerprint" });
  const count = h("p", { class: "tab-count", role: "status" });
  const notices = {
    notSaving: h("p", { class: "notice", role: "note", "data-notice": "not-saving" }, NOT_SAVING),
    adopted: h("p", { class: "notice", role: "note", "data-notice": "adopted" }),
    unreadable: h("p", { class: "notice", role: "note", "data-notice": "unreadable" }),
    renamed: h("p", { class: "notice", role: "note", "data-notice": "renamed" }),
    clockRefused: h("p", { class: "notice", role: "note", "data-notice": "clock-refused" }),
    clockRefusedBy: h("p", { class: "notice", role: "note", "data-notice": "clock-refused-by" }),
  };
  const errorBar = h("p", { class: "error", role: "alert", hidden: true });
  const list = createItemList("This tab's list");
  const box = h("input", {
    type: "text",
    name: "text",
    maxlength: MAX_TEXT_LENGTH,
    placeholder: "Add an item",
    "aria-label": "New item",
  });
  const device = h(
    "section",
    { class: "device tab-device" },
    h("form", { class: "add", "data-action": "add", autocomplete: "off" }, box, h("button", { type: "submit" }, "Add")),
    ...list.nodes,
  );
  const app = h(
    "div",
    { class: "app tab-app" },
    h(
      "header",
      { class: "top" },
      h("h1", {}, "converge"),
      h(
        "p",
        { class: "tagline" },
        "One checklist for every tab of this page. Open the page again in another tab and edit in either: each tab is a device of its own, and they end up with the same list.",
      ),
      h("p", { class: "tab-id" }, "This tab is ", name, ". Fingerprint ", fingerprint),
      count,
    ),
    ...Object.values(notices),
    errorBar,
    device,
  );
  root.replaceChildren(app);

  function show(element: HTMLElement, text: string): void {
    setAttr(element, "hidden", text === "");
    setText(element, text);
  }

  function draw(view: TabView): void {
    setText(name, view.name);
    setText(fingerprint, view.digest);
    show(count, tabsMessage(view.tabs));
    setAttr(notices.notSaving, "hidden", view.remembers);
    show(notices.adopted, adoptedMessage(view.adopted.length));
    show(notices.unreadable, unreadableMessage(view.unreadable.length));
    show(notices.renamed, renamedMessage(view.renamedFrom));
    show(notices.clockRefused, refusedMessage(view.clock.refused));
    show(notices.clockRefusedBy, refusedByMessage(view.clock.refusedBy));
    show(errorBar, view.error ?? "");
    setAttr(device, "data-device", view.name);
    list.update(view);
    // So that tabs can be told apart in the browser's own list of them.
    document.title = `${view.name}: converge`;
  }

  function refresh(): void {
    draw(session.view());
  }

  /** Make an edit box say what the list says, as after a change that did not happen. */
  function revert(input: HTMLInputElement): void {
    input.value = input.closest<HTMLElement>("[data-id]")?.dataset.text ?? "";
  }

  function commitEdit(input: HTMLInputElement): void {
    const id = itemOf(input);
    if (id === undefined) return;
    if (!session.setText(id, input.value).ok) revert(input);
    refresh();
  }

  const listening = new AbortController();
  const { signal } = listening;

  root.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.dataset.action !== "add") return;
      event.preventDefault();
      // The text stays in the box unless it was taken, so a failed add can be tried again.
      if (session.add(box.value).ok) box.value = "";
      refresh();
    },
    { signal },
  );

  root.addEventListener(
    "change",
    (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      if (input.dataset.action === "toggle") {
        const id = itemOf(input);
        if (id !== undefined) session.setDone(id, input.checked);
        refresh();
      } else if (input.dataset.action === "edit") {
        commitEdit(input);
      }
    },
    { signal },
  );

  root.addEventListener(
    "keydown",
    (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.dataset.action !== "edit") return;
      if (event.isComposing) return; // Enter that ends a composition is not "done editing"
      if (event.key === "Enter") {
        commitEdit(input);
        input.blur();
      } else if (event.key === "Escape") {
        revert(input);
        input.blur();
      }
    },
    { signal },
  );

  root.addEventListener(
    "click",
    (event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-action]") : null;
      if (!button) return;
      const id = itemOf(button);
      if (id === undefined) return;
      if (button.dataset.action === "remove") session.remove(id);
      else if (button.dataset.action === "restore") session.restore(id);
      else return;
      refresh();
    },
    { signal },
  );

  const stop = session.subscribe(refresh);
  const timer = setInterval(() => void session.refreshTabs(), pollMs);
  void session.refreshTabs();
  refresh();
  return {
    refresh,
    unmount() {
      clearInterval(timer);
      stop();
      listening.abort();
      root.replaceChildren();
    },
  };
}
