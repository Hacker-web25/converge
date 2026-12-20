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
export class MemoryStorage implements StorageLike {
  private readonly items = new Map<string, string>();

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
