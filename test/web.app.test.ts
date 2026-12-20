// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { texts } from "./helpers/playground";
import { addOnPage, card, click, editOnPage, listed, page, press, rowOf } from "./helpers/page";

afterEach(() => {
  document.body.replaceChildren();
});

describe("the page", () => {
  it("shows a phone and a laptop, both empty", () => {
    const { root } = page();
    expect([...root.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Phone", "Laptop"]);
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
