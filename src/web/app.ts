import { h } from "./dom";
import { DEVICES, type DeviceName, type Playground } from "./playground";
import { createDeviceCard, createErrorBar, createHeader, createLogPanel, createThread, type DeviceCard } from "./render";

/** How often, in real milliseconds, the devices' time moves on and the page is drawn again. */
export const TICK_MS = 100;

export interface MountOptions {
  /** Real milliseconds between ticks; the devices' time moves on by the same amount. Default 100. */
  readonly tickMs?: number;
}

/** A page that is up and running. */
export interface Mounted {
  /** Draw the playground as it is now. Called after every action; safe to call at any time. */
  refresh(): void;
  /** Stop listening and take the page down. */
  unmount(): void;
}

/** The device a page element belongs to, if it is inside a device's card. */
function deviceOf(element: Element): DeviceName | undefined {
  const name = element.closest<HTMLElement>("[data-device]")?.dataset.device;
  return DEVICES.find((device) => device === name);
}

/** The id of the item a page element belongs to, if it is inside an item's row. */
function itemOf(element: Element): string | undefined {
  return element.closest<HTMLElement>("[data-id]")?.dataset.id;
}

/**
 * Put the playground on the page, inside `root`, and wire it up: what the user
 * does on the page goes to the playground, and the page is drawn again from what
 * the playground then holds. The page keeps no state of its own. Time passes for
 * the devices as it does on the page, one tick at a time, so a change made on one
 * device reaches the other while you watch.
 */
export function mount(root: HTMLElement, playground: Playground, options: MountOptions = {}): Mounted {
  const tickMs = options.tickMs ?? TICK_MS;
  const cards = new Map<DeviceName, DeviceCard>();
  for (const device of DEVICES) cards.set(device, createDeviceCard(device));
  const thread = createThread();
  const [first, ...others] = [...cards.values()].map((card) => card.element);
  const devices = h("main", { class: "devices" }, first, thread.element, ...others);
  const header = createHeader();
  const errorBar = createErrorBar();
  const log = createLogPanel();
  const reset = h("button", { type: "button", "data-action": "reset" }, "Reset demo");
  const app = h(
    "div",
    { class: "app" },
    header.element,
    errorBar.element,
    devices,
    log.element,
    h("footer", { class: "bottom" }, reset),
  );
  root.replaceChildren(app);

  function refresh(): void {
    const view = playground.view();
    header.update(view);
    thread.update(view);
    errorBar.update(view);
    for (const device of view.devices) cards.get(device.name)?.update(device);
    log.update(view);
  }

  /** Make an edit box say what the playground says, as after a change that did not happen. */
  function revert(input: HTMLInputElement): void {
    input.value = input.closest<HTMLElement>("[data-id]")?.dataset.text ?? "";
  }

  function commitEdit(input: HTMLInputElement): void {
    const device = deviceOf(input);
    const id = itemOf(input);
    if (device === undefined || id === undefined) return;
    if (!playground.setText(device, id, input.value)) revert(input);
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
      const device = deviceOf(form);
      const box = form.elements.namedItem("text");
      if (device === undefined || !(box instanceof HTMLInputElement)) return;
      // The text stays in the box unless it was taken, so a failed add can be tried again.
      if (playground.add(device, box.value) !== undefined) box.value = "";
      refresh();
    },
    { signal },
  );

  root.addEventListener(
    "change",
    (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      if (input.dataset.action === "online") {
        const device = deviceOf(input);
        if (device !== undefined) playground.setOnline(device, input.checked);
        refresh();
      } else if (input.dataset.action === "toggle") {
        const device = deviceOf(input);
        const id = itemOf(input);
        if (device !== undefined && id !== undefined) playground.setDone(device, id, input.checked);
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
      const device = deviceOf(button);
      const id = itemOf(button);
      const action = button.dataset.action;
      if (action === "reset") {
        playground.reset();
        refresh();
        return;
      }
      if (device === undefined) return;
      if (action === "remove" && id !== undefined) {
        playground.remove(device, id);
      } else if (action === "restore" && id !== undefined) {
        playground.restore(device, id);
      } else if (action === "restart") {
        const clock = button.closest<HTMLElement>("[data-device]")?.querySelector<HTMLSelectElement>("[data-action=clock]");
        playground.restart(device, Number(clock?.value ?? 0) || 0);
      } else if (action === "damage") {
        playground.damageCopy(device, 0);
      } else {
        return;
      }
      refresh();
    },
    { signal },
  );

  const timer = setInterval(() => {
    playground.advance(tickMs);
    refresh();
  }, tickMs);

  refresh();
  return {
    refresh,
    unmount() {
      clearInterval(timer);
      listening.abort();
      root.replaceChildren();
    },
  };
}
