import { StorageStore, type ListableStorage, type StorageLike } from "./storage-store";

/** How many copies of each device's checklist are kept. */
export const COPIES = 2;

/** The key under which one copy of one device's checklist is kept. */
export function copyKey(namespace: string, device: string, copy: number): string {
  // The device name goes through encodeURIComponent so a name with a colon or a
  // slash in it cannot run into the parts around it.
  return `${namespace}:${encodeURIComponent(device)}:${copy}`;
}

/** Every key a device uses, in the order the copies are written. */
export function copyKeys(namespace: string, device: string): string[] {
  return Array.from({ length: COPIES }, (_, copy) => copyKey(namespace, device, copy));
}

/** The copies of one device's checklist, ready to hand to `saveChecklist` and `loadChecklist`. */
export function deviceCopies(storage: StorageLike, namespace: string, device: string): StorageStore[] {
  return copyKeys(namespace, device).map((key) => new StorageStore(storage, key));
}

/** Delete everything a device has saved. */
export function forgetDevice(storage: StorageLike, namespace: string, device: string): void {
  for (const key of copyKeys(namespace, device)) storage.removeItem(key);
}

/**
 * The device and the copy a key belongs to, or `undefined` if it is not a key `copyKey`
 * makes in this namespace. It only accepts a key that `copyKey` would make again from what
 * it found, so a key that merely looks like one is not taken for one.
 */
export function parseCopyKey(namespace: string, key: string): { device: string; copy: number } | undefined {
  const start = `${namespace}:`;
  if (!key.startsWith(start)) return undefined;
  const parts = key.slice(start.length).split(":");
  if (parts.length !== 2) return undefined;
  const [encoded, copyText] = parts as [string, string];
  if (!/^[0-9]+$/.test(copyText)) return undefined;
  const copy = Number(copyText);
  if (copy >= COPIES) return undefined;
  let device: string;
  try {
    device = decodeURIComponent(encoded);
  } catch {
    return undefined; // a percent sign that does not start an escape
  }
  return copyKey(namespace, device, copy) === key ? { device, copy } : undefined;
}

/** The devices that have saved something in a namespace, in the order their keys are listed. */
export function storedDevices(storage: ListableStorage, namespace: string): string[] {
  const devices = new Set<string>();
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    const found = key === null ? undefined : parseCopyKey(namespace, key);
    if (found) devices.add(found.device);
  }
  return [...devices];
}
