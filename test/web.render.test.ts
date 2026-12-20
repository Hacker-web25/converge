// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { MAX_TEXT_LENGTH } from "../src/web/playground";
import { CLOCK_CHOICES, createDeviceCard, titleCase } from "../src/web/render";
import { deviceView, item } from "./helpers/views";

afterEach(() => {
  document.body.replaceChildren();
});

/** A card on the page, so that focus works. */
function card(name: "phone" | "laptop" = "phone") {
  const made = createDeviceCard(name);
  document.body.append(made.element);
  return made;
}

const rowsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(".items > li")];
const textsOf = (el: HTMLElement) => rowsOf(el).map((row) => row.querySelector<HTMLInputElement>(".text")!.value);

describe("titleCase", () => {
  it("capitalises the first letter", () => {
    expect(titleCase("phone")).toBe("Phone");
    expect(titleCase("")).toBe("");
  });
});

describe("a device card", () => {
  it("names the device", () => {
    const { element } = card("laptop");
    expect(element.querySelector("h2")!.textContent).toBe("Laptop");
    expect(element.dataset.device).toBe("laptop");
  });

  it("shows the empty note until there is an item", () => {
    const made = card();
    made.update(deviceView());
    expect(made.element.querySelector<HTMLElement>(".empty")!.hidden).toBe(false);
    made.update(deviceView({ items: [item("a", "milk")] }));
    expect(made.element.querySelector<HTMLElement>(".empty")!.hidden).toBe(true);
    made.update(deviceView());
    expect(made.element.querySelector<HTMLElement>(".empty")!.hidden).toBe(false);
  });

  it("shows each item's text and tick, in order", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk", true), item("b", "eggs")] }));
    expect(textsOf(made.element)).toEqual(["milk", "eggs"]);
    const ticks = rowsOf(made.element).map((row) => row.querySelector<HTMLInputElement>(".tick")!.checked);
    expect(ticks).toEqual([true, false]);
    expect(rowsOf(made.element).map((row) => row.dataset.id)).toEqual(["a", "b"]);
    expect(rowsOf(made.element)[0]!.classList.contains("done")).toBe(true);
    expect(rowsOf(made.element)[1]!.classList.contains("done")).toBe(false);
  });

  it("shows the fingerprint", () => {
    const made = card();
    made.update(deviceView({ digest: "a1b2c3d4" }));
    expect(made.element.querySelector(".fingerprint")!.textContent).toBe("a1b2c3d4");
  });

  it("shows whether the device is online", () => {
    const made = card();
    const online = made.element.querySelector<HTMLInputElement>(".online")!;
    made.update(deviceView({ online: false }));
    expect(online.checked).toBe(false);
    expect(made.element.classList.contains("offline")).toBe(true);
    made.update(deviceView({ online: true }));
    expect(online.checked).toBe(true);
    expect(made.element.classList.contains("offline")).toBe(false);
  });

  it("limits what can be typed to what the playground accepts", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk")] }));
    for (const input of made.element.querySelectorAll<HTMLInputElement>("input[type=text]")) {
      expect(input.maxLength).toBe(MAX_TEXT_LENGTH);
    }
  });

  it("offers a choice of clock for a restart, starting on time", () => {
    const made = card();
    const select = made.element.querySelector<HTMLSelectElement>("[data-action=clock]")!;
    expect([...select.options].map((option) => Number(option.value))).toEqual(CLOCK_CHOICES.map((c) => c.behindMs));
    expect(select.value).toBe("0");
  });

  it("shows text as text, never as markup", () => {
    const made = card();
    const evil = '<img src=x onerror="alert(1)">';
    made.update(deviceView({ items: [item("a", evil)], removed: [item("b", evil)] }));
    expect(made.element.querySelector("img")).toBeNull();
    expect(textsOf(made.element)).toEqual([evil]);
    expect(made.element.querySelector(".gone .text")!.textContent).toBe(evil);
  });
});

describe("a device card, as the list changes", () => {
  it("keeps the same row for the same item, and updates it in place", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk")] }));
    const row = rowsOf(made.element)[0]!;
    made.update(deviceView({ items: [item("a", "oat milk", true)] }));
    expect(rowsOf(made.element)[0]).toBe(row);
    expect(textsOf(made.element)).toEqual(["oat milk"]);
    expect(row.querySelector<HTMLInputElement>(".tick")!.checked).toBe(true);
  });

  it("removes the rows of items that are gone", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk"), item("b", "eggs")] }));
    made.update(deviceView({ items: [item("b", "eggs")] }));
    expect(textsOf(made.element)).toEqual(["eggs"]);
  });

  it("inserts a new row where it belongs without moving the others", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk"), item("c", "bread")] }));
    const [a, c] = rowsOf(made.element);
    made.update(deviceView({ items: [item("a", "milk"), item("b", "eggs"), item("c", "bread")] }));
    const rows = rowsOf(made.element);
    expect(rows.map((row) => row.dataset.id)).toEqual(["a", "b", "c"]);
    expect(rows[0]).toBe(a);
    expect(rows[2]).toBe(c);
  });

  it("puts rows in the new order when the order changes", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "1"), item("b", "2"), item("c", "3")] }));
    made.update(deviceView({ items: [item("c", "3"), item("a", "1"), item("b", "2")] }));
    expect(rowsOf(made.element).map((row) => row.dataset.id)).toEqual(["c", "a", "b"]);
    made.update(deviceView({ items: [item("b", "2"), item("c", "3")] }));
    expect(rowsOf(made.element).map((row) => row.dataset.id)).toEqual(["b", "c"]);
  });

  it("leaves rows alone that are already right", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk"), item("b", "eggs")] }));
    const seen: string[] = [];
    const watch = new MutationObserver((records) => {
      for (const record of records) seen.push(record.type);
    });
    watch.observe(made.element, { subtree: true, childList: true, attributes: true, characterData: true });
    made.update(deviceView({ items: [item("a", "milk"), item("b", "eggs")] }));
    const records = watch.takeRecords();
    expect(records.map((r) => `${r.type}:${r.attributeName ?? ""}:${(r.target as Element).className ?? ""}`)).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe("a device card, on a tick with nothing new", () => {
  it("does not touch the page at all, whatever is on it", () => {
    const made = card();
    const view = deviceView({
      items: [item("a", "milk", true), item("b", "eggs")],
      removed: [item("c", "bread", true)],
      online: false,
      digest: "a1b2c3d4",
    });
    made.update(view);
    const watch = new MutationObserver(() => {});
    watch.observe(made.element, { subtree: true, childList: true, attributes: true, characterData: true });
    made.update({ ...view });
    made.update({ ...view });
    expect(watch.takeRecords()).toHaveLength(0);
  });
});

describe("a device card, while someone is typing", () => {
  it("does not overwrite a text box that has an edit in progress", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk")] }));
    const input = rowsOf(made.element)[0]!.querySelector<HTMLInputElement>(".text")!;
    input.focus();
    input.value = "milk and bread"; // typed, not yet committed
    made.update(deviceView({ items: [item("a", "oat milk")] })); // the other device changed it
    expect(input.value).toBe("milk and bread");
    expect(document.activeElement).toBe(input);
    expect(input.closest("li")!.dataset.text).toBe("oat milk"); // what Escape would go back to
  });

  it("does update a focused text box that has no edit in progress", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk")] }));
    const input = rowsOf(made.element)[0]!.querySelector<HTMLInputElement>(".text")!;
    input.focus();
    made.update(deviceView({ items: [item("a", "oat milk")] }));
    expect(input.value).toBe("oat milk");
    expect(document.activeElement).toBe(input);
  });

  it("keeps the caret where it was when the text under it changes", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk")] }));
    const input = rowsOf(made.element)[0]!.querySelector<HTMLInputElement>(".text")!;
    input.focus();
    input.setSelectionRange(1, 2);
    made.update(deviceView({ items: [item("a", "oat milk")] }));
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2]);
  });

  it("updates a text box that is not focused, even if someone left a half-typed edit in it", () => {
    const made = card();
    made.update(deviceView({ items: [item("a", "milk")] }));
    const input = rowsOf(made.element)[0]!.querySelector<HTMLInputElement>(".text")!;
    input.value = "left over";
    made.update(deviceView({ items: [item("a", "oat milk")] }));
    expect(input.value).toBe("oat milk");
  });

  it("keeps focus in a row while rows come and go around it", () => {
    const made = card();
    made.update(deviceView({ items: [item("b", "eggs"), item("d", "jam")] }));
    const input = rowsOf(made.element)[1]!.querySelector<HTMLInputElement>(".text")!;
    input.focus();
    made.update(deviceView({ items: [item("a", "milk"), item("b", "eggs"), item("c", "bread"), item("d", "jam")] }));
    expect(document.activeElement).toBe(input);
    made.update(deviceView({ items: [item("c", "bread"), item("d", "jam")] }));
    expect(document.activeElement).toBe(input);
  });

  it("does not touch the add box", () => {
    const made = card();
    const add = made.element.querySelector<HTMLInputElement>(".add input")!;
    add.focus();
    add.value = "half a thought";
    made.update(deviceView({ items: [item("a", "milk")] }));
    expect(add.value).toBe("half a thought");
    expect(document.activeElement).toBe(add);
  });
});

describe("a device card, for removed items", () => {
  it("hides the removed list until there is something in it", () => {
    const made = card();
    const box = made.element.querySelector<HTMLElement>(".removed")!;
    made.update(deviceView());
    expect(box.hidden).toBe(true);
    made.update(deviceView({ removed: [item("a", "milk")] }));
    expect(box.hidden).toBe(false);
    expect(box.querySelector("summary")!.textContent).toBe("Recently removed (1)");
  });

  it("lists each removed item with a restore button", () => {
    const made = card();
    made.update(deviceView({ removed: [item("a", "milk"), item("b", "eggs", true)] }));
    const rows = [...made.element.querySelectorAll<HTMLElement>(".gone")];
    expect(rows.map((row) => row.dataset.id)).toEqual(["a", "b"]);
    expect(rows.map((row) => row.querySelector(".text")!.textContent)).toEqual(["milk", "eggs"]);
    expect(rows.every((row) => row.querySelector("[data-action=restore]") !== null)).toBe(true);
    expect(rows[1]!.classList.contains("done")).toBe(true);
  });

  it("drops an item from the removed list once it is back on the list", () => {
    const made = card();
    made.update(deviceView({ removed: [item("a", "milk")] }));
    made.update(deviceView({ items: [item("a", "milk")], removed: [] }));
    expect(made.element.querySelectorAll(".gone")).toHaveLength(0);
    expect(textsOf(made.element)).toEqual(["milk"]);
  });
});
