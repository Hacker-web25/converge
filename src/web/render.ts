import { h, setAttr, setText } from "./dom";
import { MAX_TEXT_LENGTH, type DeviceName, type DeviceView, type ItemView } from "./playground";

/** One thing in a list, found again by its id from one update to the next. */
interface Keyed {
  readonly id: string;
}

/**
 * Make `list` hold one row per entry of `wanted`, in that order. A row that is
 * already there is kept and updated, never rebuilt, so what the user is doing in
 * it (typing, a focus, a selection) survives. Rows are moved only when they are
 * out of place, and a row that is in place is not touched at all.
 */
function reconcile<T extends Keyed>(
  list: HTMLElement,
  rows: Map<string, HTMLElement>,
  wanted: readonly T[],
  create: (entry: T) => HTMLElement,
  update: (row: HTMLElement, entry: T) => void,
): void {
  const keep = new Set(wanted.map((entry) => entry.id));
  for (const [id, row] of rows) {
    if (keep.has(id)) continue;
    row.remove();
    rows.delete(id);
  }
  let next: ChildNode | null = list.firstChild;
  for (const entry of wanted) {
    let row = rows.get(entry.id);
    if (!row) {
      row = create(entry);
      row.dataset.id = entry.id;
      rows.set(entry.id, row);
    }
    update(row, entry);
    if (row === next) next = next.nextSibling;
    else list.insertBefore(row, next);
  }
}

export function titleCase(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A device's card on the page. */
export interface DeviceCard {
  readonly element: HTMLElement;
  /** Bring the card up to date with what the device holds. */
  update(view: DeviceView): void;
}

function itemRow(): HTMLLIElement {
  return h(
    "li",
    { class: "item" },
    h("input", { type: "checkbox", class: "tick", "data-action": "toggle", "aria-label": "Done" }),
    h("input", {
      type: "text",
      class: "text",
      "data-action": "edit",
      maxlength: MAX_TEXT_LENGTH,
      autocomplete: "off",
      "aria-label": "Item",
    }),
    h("button", { type: "button", class: "icon", "data-action": "remove" }, "\u00d7"),
  );
}

/** Bring one item's row up to date, without disturbing a text box the user is typing in. */
function updateItemRow(row: HTMLElement, item: ItemView): void {
  const tick = row.querySelector<HTMLInputElement>(".tick")!;
  const text = row.querySelector<HTMLInputElement>(".text")!;
  const remove = row.querySelector<HTMLButtonElement>("[data-action=remove]")!;
  if (tick.checked !== item.done) tick.checked = item.done;
  row.classList.toggle("done", item.done);

  const known = row.dataset.text;
  const typing = document.activeElement === text && text.value !== known;
  if (!typing && text.value !== item.text) {
    const { selectionStart, selectionEnd } = text;
    text.value = item.text;
    if (document.activeElement === text && selectionStart !== null && selectionEnd !== null) {
      text.setSelectionRange(selectionStart, selectionEnd);
    }
  }
  if (row.dataset.text !== item.text) row.dataset.text = item.text;
  setAttr(remove, "aria-label", `Remove ${item.text}`);
  setAttr(tick, "aria-label", `Done: ${item.text}`);
}

function removedRow(): HTMLLIElement {
  return h(
    "li",
    { class: "gone" },
    h("span", { class: "text" }),
    h("button", { type: "button", "data-action": "restore" }, "Restore"),
  );
}

function updateRemovedRow(row: HTMLElement, item: ItemView): void {
  setText(row.querySelector(".text")!, item.text);
  row.classList.toggle("done", item.done);
}

/** How far behind a restarted device's clock can be set, as the choices on the card. */
export const CLOCK_CHOICES: readonly { label: string; behindMs: number }[] = [
  { label: "on time", behindMs: 0 },
  { label: "1 minute behind", behindMs: 60_000 },
  { label: "1 hour behind", behindMs: 3_600_000 },
  { label: "1 day behind", behindMs: 86_400_000 },
];

export function createDeviceCard(device: DeviceName): DeviceCard {
  const title = titleCase(device);
  const online = h("input", { type: "checkbox", class: "online", "data-action": "online", checked: true });
  const fingerprint = h("code", { class: "fingerprint" });
  const items = h("ul", { class: "items", "aria-label": `${title}'s list` });
  const empty = h("p", { class: "empty" }, "Nothing on this list yet.");
  const gone = h("ul", { class: "gone-items" });
  const goneTitle = h("summary", {});
  const goneBox = h("details", { class: "removed", hidden: true }, goneTitle, gone);
  const clock = h(
    "select",
    { "data-action": "clock", "aria-label": `Clock when the ${device} restarts` },
    ...CLOCK_CHOICES.map((choice) => h("option", { value: choice.behindMs }, choice.label)),
  );

  const element = h(
    "section",
    { class: "device", "data-device": device },
    h(
      "header",
      {},
      h("h2", {}, title),
      h("label", { class: "switch" }, online, h("span", {}, "Online")),
    ),
    h("p", { class: "meta" }, "Fingerprint ", fingerprint),
    h(
      "form",
      { class: "add", "data-action": "add", autocomplete: "off" },
      h("input", {
        type: "text",
        name: "text",
        maxlength: MAX_TEXT_LENGTH,
        placeholder: `Add an item on the ${device}`,
        "aria-label": `New item on the ${device}`,
      }),
      h("button", { type: "submit" }, "Add"),
    ),
    items,
    empty,
    goneBox,
    h(
      "footer",
      { class: "tools" },
      h("label", {}, "Clock ", clock),
      h("button", { type: "button", "data-action": "restart" }, "Restart"),
      h("button", { type: "button", "data-action": "damage" }, "Damage a saved copy"),
    ),
  );

  const itemRows = new Map<string, HTMLElement>();
  const goneRows = new Map<string, HTMLElement>();

  return {
    element,
    update(view) {
      if (online.checked !== view.online) online.checked = view.online;
      element.classList.toggle("offline", !view.online);
      setText(fingerprint, view.digest);
      reconcile(items, itemRows, view.items, itemRow, updateItemRow);
      setAttr(empty, "hidden", view.items.length > 0);
      reconcile(gone, goneRows, view.removed, removedRow, updateRemovedRow);
      setAttr(goneBox, "hidden", view.removed.length === 0);
      setText(goneTitle, `Recently removed (${view.removed.length})`);
    },
  };
}
