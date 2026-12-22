import type { ListableStorage } from "../../src/web/storage-store";

/** An in-memory stand-in for localStorage that can run out of room. */
export class FakeStorage implements ListableStorage {
  readonly items = new Map<string, string>();
  writes = 0;
  /** Most characters all values may hold together. Unlimited by default. */
  quota = Number.POSITIVE_INFINITY;
  /** When set, every call throws this. */
  broken: Error | undefined;

  get length(): number {
    this.check();
    return this.items.size;
  }

  key(index: number): string | null {
    this.check();
    return [...this.items.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    this.check();
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.check();
    const others = [...this.items].filter(([k]) => k !== key).reduce((sum, [, v]) => sum + v.length, 0);
    if (others + value.length > this.quota) {
      throw new Error("QuotaExceededError: the storage is full");
    }
    this.items.set(key, value);
    this.writes++;
  }

  removeItem(key: string): void {
    this.check();
    this.items.delete(key);
  }

  private check(): void {
    if (this.broken) throw this.broken;
  }
}
