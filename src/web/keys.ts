import { StorageStore, type StorageLike } from "./storage-store";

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
