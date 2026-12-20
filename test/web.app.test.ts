// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { texts } from "./helpers/playground";
import { addOnPage, card, click, closePagesAndCheck, editOnPage, listed, page, press, rowOf } from "./helpers/page";

// Fake timers, so that no page's tick can fire on its own, and a page that a test
// forgot to take down shows up as one that still ticks.
beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  closePagesAndCheck();
  vi.useRealTimers();
});

describe("the page", () => {
  it("shows a phone and a laptop, both empty", () => {
    const { root } = page();
    expect([...root.querySelectorAll(".device h2")].map((h) => h.textContent)).toEqual(["Phone", "Laptop"]);
    expect(listed(root, "phone")).toEqual([]);
    expect(listed(root, "laptop")).toEqual([]);
  });

  it("shows what the playground already holds when it is mounted", () => {
    const { app, root, mounted } = page();
    app.add("phone", "milk");
    mounted.refresh();
    expect(listed(root, "phone")).toEqual(["milk"]);
  });
});

describe("the page: adding", () => {
  it("adds to the device whose box it was typed in, and clears the box", () => {
    const { app, root } = page();
    addOnPage(root, "laptop", "  eggs ");
    expect(texts(app, "laptop")).toEqual(["eggs"]);
    expect(texts(app, "phone")).toEqual([]);
    expect(listed(root, "laptop")).toEqual(["eggs"]);
    expect(card(root, "laptop").querySelector<HTMLInputElement>("form.add input")!.value).toBe("");
  });

  it("shows the other device's list only once it has heard", () => {
    const { app, root, mounted } = page();
    addOnPage(root, "phone", "milk");
    expect(listed(root, "laptop")).toEqual([]);
    app.advance(5_000);
    mounted.refresh();
    expect(listed(root, "laptop")).toEqual(["milk"]);
  });

  it("adds nothing for an empty box", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "   ");
    expect(texts(app, "phone")).toEqual([]);
  });

  it("keeps the text in the box when it could not be saved", () => {
    const { app, root, storage } = page();
    storage.quota = 0;
    addOnPage(root, "phone", "milk");
    expect(texts(app, "phone")).toEqual([]);
    expect(card(root, "phone").querySelector<HTMLInputElement>("form.add input")!.value).toBe("milk");
  });

  it("does not let the browser submit the form", () => {
    const { root } = page();
    const form = card(root, "phone").querySelector<HTMLFormElement>("form.add")!;
    form.querySelector("input")!.value = "milk";
    const event = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("shows text exactly as typed, never as markup", () => {
    const { root } = page();
    const evil = '<img src=x onerror="alert(1)">';
    addOnPage(root, "phone", evil);
    expect(listed(root, "phone")).toEqual([evil]);
    expect(root.querySelector("img")).toBeNull();
  });
});

describe("the page: ticking, editing, removing", () => {
  it("ticks an item on the device where it was ticked", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    const tick = rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".tick")!;
    tick.checked = true;
    tick.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.view().devices[0]!.items[0]!.done).toBe(true);
    expect(app.view().devices[1]!.items).toEqual([]);
    expect(rowOf(root, "phone", "milk").classList.contains("done")).toBe(true);
  });

  it("puts a tick back when it could not be saved", () => {
    const { app, root, storage } = page();
    addOnPage(root, "phone", "milk");
    storage.quota = 1;
    const tick = rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".tick")!;
    tick.checked = true;
    tick.dispatchEvent(new Event("change", { bubbles: true }));
    expect(tick.checked).toBe(false);
    expect(app.view().devices[0]!.items[0]!.done).toBe(false);
  });

  it("changes an item's text when the box is let go of", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    editOnPage(rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".text")!, "oat milk");
    expect(texts(app, "phone")).toEqual(["oat milk"]);
    expect(listed(root, "phone")).toEqual(["oat milk"]);
  });

  it("changes an item's text on Enter", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    const input = rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".text")!;
    input.focus();
    input.value = "oat milk";
    press(input, "Enter");
    expect(texts(app, "phone")).toEqual(["oat milk"]);
    expect(document.activeElement).not.toBe(input);
  });

  it("does not take Enter that ends a composition for the end of an edit", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    const input = rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".text")!;
    input.value = "oat";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    expect(texts(app, "phone")).toEqual(["milk"]);
  });

  it("goes back to the old text on Escape, and changes nothing", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    const input = rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".text")!;
    input.focus();
    input.value = "something else";
    press(input, "Escape");
    expect(input.value).toBe("milk");
    expect(texts(app, "phone")).toEqual(["milk"]);
    expect(document.activeElement).not.toBe(input);
  });

  it("goes back to the old text if the new text is empty", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    const input = rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".text")!;
    editOnPage(input, "   ");
    expect(input.value).toBe("milk");
    expect(texts(app, "phone")).toEqual(["milk"]);
  });

  it("goes back to the old text if the new text is too long or could not be saved", () => {
    const { app, root, storage } = page();
    addOnPage(root, "phone", "milk");
    const input = rowOf(root, "phone", "milk").querySelector<HTMLInputElement>(".text")!;
    editOnPage(input, "x".repeat(500));
    expect(input.value).toBe("milk");
    storage.quota = 1;
    editOnPage(input, "oat milk");
    expect(input.value).toBe("milk");
    expect(texts(app, "phone")).toEqual(["milk"]);
  });

  it("removes an item with its button", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    addOnPage(root, "phone", "eggs");
    click(rowOf(root, "phone", "milk").querySelector("[data-action=remove]")!);
    expect(texts(app, "phone")).toEqual(["eggs"]);
    expect(listed(root, "phone")).toEqual(["eggs"]);
  });

  it("lists a removed item under recently removed", () => {
    const { root } = page();
    addOnPage(root, "phone", "milk");
    click(rowOf(root, "phone", "milk").querySelector("[data-action=remove]")!);
    expect(card(root, "phone").querySelector<HTMLElement>(".removed")!.hidden).toBe(false);
    expect(card(root, "phone").querySelector(".gone .text")!.textContent).toBe("milk");
  });

  it("ignores a click that is not on a button", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    click(rowOf(root, "phone", "milk"));
    click(root);
    expect(texts(app, "phone")).toEqual(["milk"]);
  });
});

describe("the page: going away", () => {
  it("stops reacting and empties its root", () => {
    const { app, root, mounted } = page();
    addOnPage(root, "phone", "milk");
    const form = card(root, "phone").querySelector<HTMLFormElement>("form.add")!;
    mounted.unmount();
    expect(root.childElementCount).toBe(0);
    form.querySelector("input")!.value = "eggs";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(texts(app, "phone")).toEqual(["milk"]);
  });
});

describe("the page: restoring", () => {
  it("brings a removed item back with its button", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    click(rowOf(root, "phone", "milk").querySelector("[data-action=remove]")!);
    click(card(root, "phone").querySelector("[data-action=restore]")!);
    expect(texts(app, "phone")).toEqual(["milk"]);
    expect(listed(root, "phone")).toEqual(["milk"]);
    expect(card(root, "phone").querySelector<HTMLElement>(".removed")!.hidden).toBe(true);
  });

  it("restores the item whose button it was", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    addOnPage(root, "phone", "eggs");
    click(rowOf(root, "phone", "milk").querySelector("[data-action=remove]")!);
    click(rowOf(root, "phone", "eggs").querySelector("[data-action=remove]")!);
    const buttons = [...card(root, "phone").querySelectorAll<HTMLElement>(".gone")];
    const eggs = buttons.find((row) => row.querySelector(".text")!.textContent === "eggs")!;
    click(eggs.querySelector("[data-action=restore]")!);
    expect(texts(app, "phone")).toEqual(["eggs"]);
  });
});

describe("the page: the online switch", () => {
  function flip(root: HTMLElement, device: "phone" | "laptop", online: boolean): void {
    const box = card(root, device).querySelector<HTMLInputElement>(".online")!;
    box.checked = online;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }

  it("cuts a device off and brings it back", () => {
    const { app, root, mounted } = page();
    flip(root, "phone", false);
    expect(app.view().devices[0]!.online).toBe(false);
    expect(card(root, "phone").classList.contains("offline")).toBe(true);
    addOnPage(root, "phone", "milk");
    app.advance(5_000);
    mounted.refresh();
    expect(listed(root, "laptop")).toEqual([]);
    flip(root, "phone", true);
    app.advance(5_000);
    mounted.refresh();
    expect(listed(root, "laptop")).toEqual(["milk"]);
    expect(card(root, "phone").classList.contains("offline")).toBe(false);
  });

  it("switches only the device whose switch it was", () => {
    const { app, root } = page();
    flip(root, "laptop", false);
    expect(app.view().devices.map((d) => d.online)).toEqual([true, false]);
  });
});

describe("the page: restart and damage", () => {
  const button = (root: HTMLElement, device: "phone" | "laptop", action: string) =>
    card(root, device).querySelector<HTMLElement>(`[data-action=${action}]`)!;

  it("restarts a device and keeps its list", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    click(button(root, "phone", "restart"));
    expect(listed(root, "phone")).toEqual(["milk"]);
    expect(app.view().log.map((e) => e.text)).toContain("phone restarted");
  });

  it("restarts with the clock the card says", () => {
    const { app, root } = page();
    const select = card(root, "laptop").querySelector<HTMLSelectElement>("[data-action=clock]")!;
    select.value = "3600000";
    click(button(root, "laptop", "restart"));
    expect(app.view().log.map((e) => e.text)).toContain("laptop restarted, its clock 1 h behind");
  });

  it("restarts only the device whose button it was", () => {
    const { app, root } = page();
    click(button(root, "laptop", "restart"));
    expect(app.view().log.map((e) => e.text).some((text) => text.startsWith("phone restarted"))).toBe(false);
  });

  it("damages a saved copy, and the next restart recovers from the other one", () => {
    const { app, root } = page();
    addOnPage(root, "phone", "milk");
    click(button(root, "phone", "damage"));
    click(button(root, "phone", "restart"));
    expect(listed(root, "phone")).toEqual(["milk"]);
    expect(app.view().log.map((e) => e.text)).toContain(
      "phone loaded 1 item; one saved copy was damaged and the other was enough",
    );
  });
});

describe("the page: what it says", () => {
  it("says in sync at first, then syncing, then in sync again", () => {
    const { app, root, mounted } = page();
    const status = () => root.querySelector<HTMLElement>(".sync")!.dataset.state;
    expect(status()).toBe("in-sync");
    addOnPage(root, "phone", "milk");
    expect(status()).toBe("syncing");
    app.advance(5_000);
    mounted.refresh();
    expect(status()).toBe("in-sync");
  });

  it("shows why a change did not happen, and takes it away once one works", () => {
    const { root, storage } = page();
    const bar = root.querySelector<HTMLElement>(".error")!;
    expect(bar.hidden).toBe(true);
    storage.quota = 0;
    addOnPage(root, "phone", "milk");
    expect(bar.hidden).toBe(false);
    expect(bar.textContent).toContain("storage is full");
    storage.quota = Number.POSITIVE_INFINITY;
    addOnPage(root, "phone", "milk");
    expect(bar.hidden).toBe(true);
  });

  it("puts the thread between the two devices and keeps it in step", () => {
    const { app, root, mounted } = page();
    const main = root.querySelector("main.devices")!;
    expect([...main.children].map((child) => child.className)).toEqual(["device", "thread", "device"]);
    const thread = root.querySelector<HTMLElement>(".thread")!;
    expect(thread.dataset.state).toBe("in-sync");
    addOnPage(root, "phone", "milk");
    expect(thread.dataset.state).toBe("syncing");
    app.advance(5_000);
    mounted.refresh();
    expect(thread.dataset.state).toBe("in-sync");
  });

  it("logs what the user did, newest first", () => {
    const { root } = page();
    addOnPage(root, "phone", "milk");
    addOnPage(root, "laptop", "eggs");
    const lines = [...root.querySelectorAll(".log li span")].map((span) => span.textContent);
    expect(lines).toEqual(["laptop added \u201ceggs\u201d", "phone added \u201cmilk\u201d"]);
  });
});

describe("the page: reset", () => {
  it("empties both devices and the log", () => {
    const { root, storage } = page();
    addOnPage(root, "phone", "milk");
    addOnPage(root, "laptop", "eggs");
    click(root.querySelector("[data-action=reset]")!);
    expect(listed(root, "phone")).toEqual([]);
    expect(listed(root, "laptop")).toEqual([]);
    expect([...storage.items.keys()]).toEqual([]);
    expect([...root.querySelectorAll(".log li span")].map((s) => s.textContent)).toEqual([
      "everything was cleared, and both devices start empty",
    ]);
  });

  it("says why if the storage refuses, and keeps the lists", () => {
    const { root, storage } = page();
    addOnPage(root, "phone", "milk");
    storage.broken = new Error("SecurityError: access denied");
    click(root.querySelector("[data-action=reset]")!);
    expect(listed(root, "phone")).toEqual(["milk"]);
    expect(root.querySelector<HTMLElement>(".error")!.textContent).toContain("access denied");
  });
});
