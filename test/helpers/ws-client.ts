/** A WebSocket client for tests: Node's own, with what it hears kept in a list. */
export interface TestClient {
  readonly socket: WebSocket;
  /** The texts that arrived, in order. */
  readonly heard: string[];
  /** Resolves with `heard` once it has at least `count` texts, or rejects after `timeoutMs`. */
  until(count: number, timeoutMs?: number): Promise<string[]>;
  /** Resolves with the close event when the socket closes. */
  closed: Promise<{ code: number; reason: string; wasClean: boolean }>;
}

/** Connect and wait until the socket is open. Rejects if it cannot connect. */
export function connect(url: string): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const heard: string[] = [];
    const waiting = new Set<() => void>();
    socket.addEventListener("message", (event) => {
      heard.push(String(event.data));
      for (const check of [...waiting]) check();
    });
    const closed = new Promise<{ code: number; reason: string; wasClean: boolean }>((done) => {
      socket.addEventListener("close", (event) => done({ code: event.code, reason: event.reason, wasClean: event.wasClean }));
    });
    const client: TestClient = {
      socket,
      heard,
      closed,
      until: (count, timeoutMs = 3000) =>
        new Promise((done, fail) => {
          const check = (): void => {
            if (heard.length >= count) {
              clearTimeout(timer);
              waiting.delete(check);
              done(heard);
            }
          };
          const timer = setTimeout(() => {
            waiting.delete(check);
            fail(new Error(`expected ${count} messages, heard ${heard.length}: ${JSON.stringify(heard)}`));
          }, timeoutMs);
          waiting.add(check);
          check();
        }),
    };
    socket.addEventListener("open", () => resolve(client), { once: true });
    socket.addEventListener("error", () => reject(new Error(`could not connect to ${url}`)), { once: true });
  });
}

/** Wait a little, for a test that checks that something does not arrive. */
export const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
