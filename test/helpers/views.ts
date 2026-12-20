import type { DeviceView, ItemView } from "../../src/web/playground";

export function item(id: string, text: string, done = false): ItemView {
  return { id, text, done };
}

/** A device as the page would be given it, with the parts a test does not care about filled in. */
export function deviceView(overrides: Partial<DeviceView> = {}): DeviceView {
  return { name: "phone", items: [], removed: [], online: true, digest: "00000000", ...overrides };
}
