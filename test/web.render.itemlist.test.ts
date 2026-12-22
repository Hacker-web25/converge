// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createItemList } from "../src/web/render";

afterEach(() => {
  document.body.replaceChildren();
});

function list(label = "A list") {
  const made = createItemList(label);
  const box = document.createElement("div");
  box.append(...made.nodes);
  document.body.append(box);
  return { ...made, box };
}

const item = (id: string, text: string, done = false) => ({ id, text, done });
const texts = (box: HTMLElement) => [...box.querySelectorAll<HTMLInputElement>(".items .text")].map((input) => input.value);

describe("an item list", () => {
  it("is the list, the line for when it is empty, and the removed items, in that order", () => {
    const { nodes } = list();
    expect(nodes.map((node) => node.tagName)).toEqual(["UL", "P", "DETAILS"]);
    expect(nodes[0]!.getAttribute("aria-label")).toBe("A list");
  });

  it("starts out saying there is nothing, and shows no removed items", () => {
    const { box, update } = list();
    update({ items: [], removed: [] });
    expect(box.querySelector<HTMLElement>(".empty")!.hidden).toBe(false);
    expect(box.querySelector<HTMLElement>(".removed")!.hidden).toBe(true);
  });

  it("draws items in order, with their ticks, and hides the empty line", () => {
    const { box, update } = list();
    update({ items: [item("a", "milk", true), item("b", "bread")], removed: [] });
    expect(texts(box)).toEqual(["milk", "bread"]);
    const ticks = [...box.querySelectorAll<HTMLInputElement>(".tick")].map((tick) => tick.checked);
    expect(ticks).toEqual([true, false]);
    expect(box.querySelector<HTMLElement>(".empty")!.hidden).toBe(true);
    expect(box.querySelectorAll(".items > li")[0]!.classList.contains("done")).toBe(true);
  });

  it("marks the controls for the page to act on, and the row with its id", () => {
    const { box, update } = list();
    update({ items: [item("a", "milk")], removed: [item("z", "eggs")] });
    const row = box.querySelector<HTMLElement>(".items > li")!;
    expect(row.dataset.id).toBe("a");
    const actions = [...row.querySelectorAll("[data-action]")].map((el) => el.getAttribute("data-action"));
    expect(actions).toEqual(["toggle", "edit", "remove"]);
    const gone = box.querySelector<HTMLElement>(".gone-items > li")!;
    expect(gone.dataset.id).toBe("z");
    expect(gone.querySelector("[data-action=restore]")).not.toBeNull();
  });

  it("lists the removed items and counts them", () => {
    const { box, update } = list();
    update({ items: [], removed: [item("z", "eggs"), item("y", "rice")] });
    expect(box.querySelector<HTMLElement>(".removed")!.hidden).toBe(false);
    expect(box.querySelector("summary")!.textContent).toBe("Recently removed (2)");
    expect([...box.querySelectorAll(".gone-items .text")].map((el) => el.textContent)).toEqual(["eggs", "rice"]);
  });

  it("keeps a row, and what is being typed in it, when the list changes around it", () => {
    const { box, update } = list();
    update({ items: [item("a", "milk"), item("b", "bread")], removed: [] });
    const input = box.querySelectorAll<HTMLInputElement>(".items .text")[1]!;
    input.focus();
    input.value = "bread and butter"; // typed, not yet sent
    update({ items: [item("c", "eggs"), item("a", "milk"), item("b", "bread")], removed: [] });
    const again = box.querySelectorAll<HTMLInputElement>(".items .text");
    expect(again[2]).toBe(input);
    expect(input.value).toBe("bread and butter");
    expect(document.activeElement).toBe(input);
    expect(texts(box).slice(0, 2)).toEqual(["eggs", "milk"]);
  });

  it("takes a row out when its item goes", () => {
    const { box, update } = list();
    update({ items: [item("a", "milk"), item("b", "bread")], removed: [] });
    update({ items: [item("b", "bread")], removed: [item("a", "milk")] });
    expect(texts(box)).toEqual(["bread"]);
    expect(box.querySelectorAll(".gone-items > li")).toHaveLength(1);
  });

  it("names each control for a screen reader, by the item", () => {
    const { box, update } = list();
    update({ items: [item("a", "milk")], removed: [] });
    expect(box.querySelector(".tick")!.getAttribute("aria-label")).toBe("Done: milk");
    expect(box.querySelector("[data-action=remove]")!.getAttribute("aria-label")).toBe("Remove milk");
  });
});
