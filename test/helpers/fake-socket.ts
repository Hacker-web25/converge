import type { SocketLike } from "../../src/web/relay-link";

/** A socket a test controls: it opens, hears and drops when the test says so. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: string[] = [];
  closedWith: number | "no code" | undefined;

  constructor(readonly url: string) {}

  send(text: string): void {
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(text);
  }

  close(code?: number): void {
    this.closedWith = code ?? "no code";
    this.readyState = 3;
  }

  /** The connection is made. */
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  /** Something arrived. */
  receive(data: unknown): void {
    this.onmessage?.({ data });
  }

  /** The connection was lost, or never made. */
  drop(): void {
    this.readyState = 3;
    this.onerror?.();
    this.onclose?.();
  }
}

/** Timers a test moves by hand. */
export class FakeClock {
  now = 0;
  private next = 1;
  private readonly timers = new Map<number, { at: number; run: () => void }>();

  /** Has the shape of `RelayLinkOptions.after`. */
  readonly after = (run: () => void, ms: number): (() => void) => {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, run });
    return () => {
      this.timers.delete(id);
    };
  };

  /** How many timers are waiting. */
  get pending(): number {
    return this.timers.size;
  }

  /** The waits of the timers that are waiting, soonest first. */
  get waits(): number[] {
    return [...this.timers.values()].map((timer) => timer.at - this.now).sort((a, b) => a - b);
  }

  /** Move time on, running the timers that fall due, in order. */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].run();
    }
    this.now = until;
  }
}
