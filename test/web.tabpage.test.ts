// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TEXT_LENGTH } from "../src/web/itemtext";
import { adoptedMessage, renamedMessage, tabsMessage, unreadableMessage } from "../src/web/tabpage";
import { addOnPage, browser, click, listed, pollsInFiveSeconds, rememberedAs, rowOf } from "./helpers/tabs";

let world = browser();

beforeEach(() => {
  vi.useFakeTimers();
  world = browser();
});

afterEach(() => {
  world.close();
  expect(pollsInFiveSeconds()).toBe(0);
  vi.useRealTimers();
});

describe("the tab page", () => {
  it("shows an empty list, the tab's name, and where to add an item", async () => {
    const { root, session } = await world.tab();
    expect(listed(root)).toEqual([]);
    expect(root.querySelector(".name")!.textContent).toBe(session.name);
    expect(root.querySelector(".empty")!.hasAttribute("hidden")).toBe(false);
    expect(root.querySelector("form.add input")).not.toBeNull();
  });

  it("puts the tab's name in the title of the browser tab", async () => {
    const { session } = await world.tab();
    expect(document.title).toBe(`${session.name}: converge`);
  });

  it("shows what the session already holds when it is mounted", async () => {
    const { session } = await world.tab();
    session.add("milk");
    const root = document.createElement("div");
    document.body.append(root);
    const { mountTab } = await import("../src/web/tabpage");
    const again = mountTab(root, session);
    expect(listed(root)).toEqual(["milk"]);
    again.unmount();
  });
});

describe("the tab page: editing", () => {
  it("adds an item, trimmed, and clears the box", async () => {
    const { root, session } = await world.tab();
    addOnPage(root, "  milk ");
    expect(session.view().items.map((item) => item.text)).toEqual(["milk"]);
    expect(listed(root)).toEqual(["milk"]);
    expect(root.querySelector<HTMLInputElement>("form.add input")!.value).toBe("");
  });

  it("does not let the browser submit the form", async () => {
    const { root } = await world.tab();
    const form = root.querySelector<HTMLFormElement>("form.add")!;
    const event = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("keeps what was typed when it could not be added, and says why", async () => {
    const { root } = await world.tab();
    addOnPage(root, "x".repeat(MAX_TEXT_LENGTH + 1));
    expect(listed(root)).toEqual([]);
    expect(root.querySelector<HTMLInputElement>("form.add input")!.value).toHaveLength(MAX_TEXT_LENGTH + 1);
    const error = root.querySelector<HTMLElement>(".error")!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain(String(MAX_TEXT_LENGTH + 1));
    addOnPage(root, "milk");
    expect(error.hidden).toBe(true);
  });

  it("keeps what was typed when the browser would not save it", async () => {
    const { root } = await world.tab();
    world.storage.quota = 0;
    addOnPage(root, "milk");
    expect(listed(root)).toEqual([]);
    expect(root.querySelector<HTMLInputElement>("form.add input")!.value).toBe("milk");
    expect(root.querySelector<HTMLElement>(".error")!.textContent).toContain("could not save");
  });

  it("shows text exactly as typed, never as markup", async () => {
    const { root } = await world.tab();
    const evil = '<img src=x onerror="alert(1)">';
    addOnPage(root, evil);
    expect(listed(root)).toEqual([evil]);
    expect(root.querySelector("img")).toBeNull();
  });

  it("ticks an item", async () => {
    const { root, session } = await world.tab();
    addOnPage(root, "milk");
    const tick = rowOf(root, "milk").querySelector<HTMLInputElement>(".tick")!;
    tick.checked = true;
    tick.dispatchEvent(new Event("change", { bubbles: true }));
    expect(session.view().items[0]!.done).toBe(true);
    expect(rowOf(root, "milk").classList.contains("done")).toBe(true);
  });

  it("puts a tick back when it could not be made", async () => {
    const { root, session } = await world.tab();
    addOnPage(root, "milk");
    world.storage.quota = 0;
    const tick = rowOf(root, "milk").querySelector<HTMLInputElement>(".tick")!;
    tick.checked = true;
    tick.dispatchEvent(new Event("change", { bubbles: true }));
    expect(session.view().items[0]!.done).toBe(false);
    expect(tick.checked).toBe(false);
  });

  it("changes an item's text on Enter, and puts the old text back on Escape", async () => {
    const { root, session } = await world.tab();
    addOnPage(root, "milk");
    const input = rowOf(root, "milk").querySelector<HTMLInputElement>(".text")!;
    input.focus();
    input.value = "oat milk";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(session.view().items[0]!.text).toBe("oat milk");
    const again = rowOf(root, "oat milk").querySelector<HTMLInputElement>(".text")!;
    again.focus();
    again.value = "something else";
    again.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(again.value).toBe("oat milk");
    expect(session.view().items[0]!.text).toBe("oat milk");
  });

  it("puts the old text back on Enter when the new text is empty", async () => {
    const { root, session } = await world.tab();
    addOnPage(root, "milk");
    const input = rowOf(root, "milk").querySelector<HTMLInputElement>(".text")!;
    input.focus(); // a box that is being typed in is not overwritten by the next drawing, so it has to be put back
    input.value = "   ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(input.value).toBe("milk");
    expect(session.view().items[0]!.text).toBe("milk");
  });

  it("does not take an Enter that ends a composition for the end of an edit", async () => {
    const { root, session } = await world.tab();
    addOnPage(root, "milk");
    const input = rowOf(root, "milk").querySelector<HTMLInputElement>(".text")!;
    input.focus();
    input.value = "oat milk";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    expect(session.view().items[0]!.text).toBe("milk");
    expect(document.activeElement).toBe(input);
  });

  it("puts the old text back when the new text is empty", async () => {
    const { root, session } = await world.tab();
    addOnPage(root, "milk");
    const input = rowOf(root, "milk").querySelector<HTMLInputElement>(".text")!;
    input.value = "  ";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(input.value).toBe("milk");
    expect(session.view().items[0]!.text).toBe("milk");
  });

  it("removes an item and restores it", async () => {
    const { root } = await world.tab();
    addOnPage(root, "milk");
    click(rowOf(root, "milk").querySelector("[data-action=remove]")!);
    expect(listed(root)).toEqual([]);
    expect(root.querySelector(".removed")!.hasAttribute("hidden")).toBe(false);
    click(root.querySelector("[data-action=restore]")!);
    expect(listed(root)).toEqual(["milk"]);
  });
});

describe("the tab page: other tabs", () => {
  it("shows what another tab added once the message arrives", async () => {
    const a = await world.tab();
    const b = await world.tab();
    addOnPage(a.root, "milk");
    expect(listed(b.root)).toEqual([]);
    world.hub.flush();
    expect(listed(b.root)).toEqual(["milk"]);
    expect(b.root.querySelector(".fingerprint")!.textContent).toBe(a.root.querySelector(".fingerprint")!.textContent);
  });

  it("shows a late tab the list without anybody doing anything", async () => {
    const a = await world.tab();
    addOnPage(a.root, "milk");
    const b = await world.tab();
    world.hub.flush();
    expect(listed(b.root)).toEqual(["milk"]);
  });

  it("counts the tabs that are open, as the page asks", async () => {
    const a = await world.tab();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(a.root.querySelector(".tab-count")!.textContent).toBe(tabsMessage(1));
    await world.tab();
    await world.tab();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(a.root.querySelector(".tab-count")!.textContent).toBe("3 tabs of this page are open. They share this list.");
  });

  it("says nothing about the count where the browser cannot say", async () => {
    const a = await world.tab({ locks: undefined });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(a.root.querySelector<HTMLElement>(".tab-count")!.hidden).toBe(true);
  });

  it("asks again as often as it was told to", async () => {
    const a = await world.tab({}, { pollMs: 250 });
    await vi.advanceTimersByTimeAsync(250);
    await world.tab();
    await vi.advanceTimersByTimeAsync(250);
    expect(a.session.view().tabs).toBe(2);
  });
});

describe("the tab page: notices", () => {
  const shown = (root: HTMLElement, which: string) => {
    const notice = root.querySelector<HTMLElement>(`[data-notice=${which}]`)!;
    return notice.hidden ? undefined : notice.textContent;
  };

  it("shows none for an ordinary tab", async () => {
    const { root } = await world.tab();
    for (const which of ["not-saving", "adopted", "unreadable", "renamed"]) expect(shown(root, which)).toBeUndefined();
  });

  it("says when the browser would not keep the list", async () => {
    world.storage.quota = 0;
    const { root } = await world.tab();
    expect(shown(root, "not-saving")).toContain("not letting the page save");
  });

  it("says when it picked up the list of a tab that was closed", async () => {
    const first = await world.tab();
    addOnPage(first.root, "milk");
    first.session.close();
    first.mounted.unmount();
    await vi.advanceTimersByTimeAsync(0);
    const second = await world.tab();
    expect(listed(second.root)).toEqual(["milk"]);
    expect(shown(second.root, "adopted")).toBe(adoptedMessage(1));
  });

  it("says when it had to change its name, and shows the new one", async () => {
    const a = await world.tab({ locks: undefined }, {}, rememberedAs("tab-aaaaaa"));
    const b = await world.tab({ locks: undefined }, {}, rememberedAs("tab-aaaaaa"));
    addOnPage(a.root, "milk");
    world.hub.flush();
    await Promise.all([a.session.renamed(), b.session.renamed()]);
    expect(shown(a.root, "renamed")).toBe(renamedMessage("tab-aaaaaa"));
    expect(a.root.querySelector(".name")!.textContent).toBe(a.session.name);
    expect(a.session.name).not.toBe("tab-aaaaaa");
    expect(document.title).toBe(`${b.session.name}: converge`); // the last page to draw is the last to set it
  });
});

describe("the messages", () => {
  it("say nothing when there is nothing to say", () => {
    expect(tabsMessage(undefined)).toBe("");
    expect(adoptedMessage(0)).toBe("");
    expect(unreadableMessage(0)).toBe("");
    expect(renamedMessage(undefined)).toBe("");
  });

  it("use the singular and the plural", () => {
    expect(adoptedMessage(1)).toContain("a closed tab");
    expect(adoptedMessage(3)).toContain("3 closed tabs");
    expect(unreadableMessage(1)).toContain("A saved list");
    expect(unreadableMessage(2)).toContain("2 saved lists");
    expect(tabsMessage(1)).toContain("No other tab");
    expect(tabsMessage(4)).toContain("4 tabs");
  });
});

describe("taking the page down", () => {
  it("stops the timer and the listeners, and empties the root", async () => {
    const a = await world.tab();
    const form = a.root.querySelector<HTMLFormElement>("form.add")!;
    form.querySelector<HTMLInputElement>("input")!.value = "milk";
    expect(pollsInFiveSeconds()).toBeGreaterThan(0); // it was polling
    a.mounted.unmount();
    expect(pollsInFiveSeconds()).toBe(0);
    expect(a.root.childElementCount).toBe(0);
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); // nothing is listening
    expect(a.session.view().items).toEqual([]);
  });

  it("stops drawing when the session changes", async () => {
    const a = await world.tab();
    a.mounted.unmount();
    document.title = "left alone";
    a.session.add("milk"); // a page that was still listening would draw again, and set the title
    expect(document.title).toBe("left alone");
  });

  it("stops listening to the page", async () => {
    const a = await world.tab();
    const box = a.root.querySelector<HTMLInputElement>("form.add input")!;
    box.value = "milk";
    a.mounted.unmount();
    const form = document.createElement("form");
    form.dataset.action = "add";
    a.root.append(form); // what is in the root now would reach a listener that was still there
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(a.session.view().items).toEqual([]);
  });
});
