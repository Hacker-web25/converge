import type { Store } from "../store";

/**
 * The part of the browser's `Storage` (localStorage, sessionStorage) that a store
 * needs. A real `Storage` fits, and so does a plain object in a test.
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * A `StorageLike` whose keys can be listed, as a real `Storage` can. Finding the copies
 * that closed tabs left behind needs this.
 */
export interface ListableStorage extends StorageLike {
  readonly length: number;
  key(index: number): string | null;
}

/**
 * One copy of a checklist, kept under one key of a `Storage`.
 *
 * `setItem` can throw, most often because the browser's quota is used up, and
 * `getItem` can too, when storage is switched off. Both errors are let through:
 * a save that fails must reach the device, which then refuses the change rather
 * than hold something it could not keep.
 */
export class StorageStore implements Store {
  constructor(
    private readonly storage: StorageLike,
    readonly key: string,
  ) {}

  read(): string | undefined {
    return this.storage.getItem(this.key) ?? undefined;
  }

  write(text: string): void {
    this.storage.setItem(this.key, text);
  }
}

/**
 * A `Storage` that lives only as long as the page. It is what the page falls back
 * on when the browser will not let it use localStorage (private windows in some
 * browsers, storage switched off), so the demo still works, without remembering
 * anything.
 */
export class MemoryStorage implements ListableStorage {
  private readonly items = new Map<string, string>();

  get length(): number {
    return this.items.size;
  }

  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }

  removeItem(key: string): void {
    this.items.delete(key);
  }
}

/** The key a probe writes, and removes again at once. */
export const PROBE_KEY = "converge:probe";

/**
 * Can the page really keep something in this storage? Some browsers hand one out and then
 * refuse every write. A probe writes one value and takes it away, and leaves nothing behind.
 */
export function storageWorks(storage: StorageLike): boolean {
  try {
    storage.setItem(PROBE_KEY, "1");
    storage.removeItem(PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}
