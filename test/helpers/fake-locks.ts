import type { LockManagerLike } from "../../src/web/claims";

/**
 * A stand-in for `navigator.locks`, for the part that is used: exclusive locks taken with
 * `ifAvailable`, held until the callback's promise settles, and a list of what is held.
 */
export class FakeLocks implements LockManagerLike {
  readonly held = new Set<string>();
  /** Every name that was asked for, in order. */
  readonly asked: string[] = [];
  /** When set, `request` rejects with this, as it does where locks are not allowed. */
  refuses: Error | undefined;
  /** When set, `query` rejects with this. */
  queryFails: Error | undefined;

  async request(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => unknown): Promise<unknown> {
    if (this.refuses) throw this.refuses;
    this.asked.push(name);
    if (this.held.has(name)) {
      if (!options.ifAvailable) throw new Error("FakeLocks only waits for nothing: use ifAvailable");
      return callback(null);
    }
    this.held.add(name);
    try {
      return await callback({ name });
    } finally {
      this.held.delete(name);
    }
  }

  async query(): Promise<{ held: { name: string }[] }> {
    if (this.queryFails) throw this.queryFails;
    return { held: [...this.held].map((name) => ({ name })) };
  }

  /** A view of these locks that cannot be listed, like an older browser's. */
  withoutQuery(): LockManagerLike {
    return { request: (name, options, callback) => this.request(name, options, callback) };
  }
}
