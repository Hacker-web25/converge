import { mount, type Mounted } from "../../src/web/app";
import type { DeviceName, Playground } from "../../src/web/playground";
import { playground } from "./playground";

/** The playground, mounted on a page of its own. */
export function page(seed = 1, extra = {}) {
  const made = playground(seed, extra);
  const root = document.createElement("div");
  document.body.append(root);
  const mounted: Mounted = mount(root, made.app);
  return { ...made, root, mounted };
}

export function card(root: HTMLElement, device: DeviceName): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-device=${device}]`)!;
}

/** What a device's card lists, in order. */
export function listed(root: HTMLElement, device: DeviceName): string[] {
  return [...card(root, device).querySelectorAll<HTMLInputElement>(".items .text")].map((input) => input.value);
}

export function rowOf(root: HTMLElement, device: DeviceName, text: string): HTMLElement {
  const row = [...card(root, device).querySelectorAll<HTMLElement>(".items > li")].find(
    (li) => li.querySelector<HTMLInputElement>(".text")!.value === text,
  );
  if (!row) throw new Error(`no row "${text}" on the ${device}`);
  return row;
}

/** Type into an add box and submit it, as a user would. */
export function addOnPage(root: HTMLElement, device: DeviceName, text: string): void {
  const form = card(root, device).querySelector<HTMLFormElement>("form.add")!;
  form.querySelector<HTMLInputElement>("input")!.value = text;
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

/** Change a text box's value and let go of it, as a user would. */
export function editOnPage(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

export function click(element: Element): void {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

export function press(input: HTMLInputElement, key: string): void {
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

export type { Playground };
