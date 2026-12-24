import { describe, expect, it } from "vitest";
import { RelayLink, type RelayStatus } from "../src/web/relay-link";
import { FakeClock, FakeSocket } from "./helpers/fake-socket";

function setup(options: { backoff?: { base?: number; max?: number }; stableAfter?: number; failOpening?: boolean } = {}) {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  let failures = 0;
  const link = new RelayLink({
    url: "ws://relay.test/room/home",
    open: (url) => {
      if (options.failOpening) {
        failures += 1;
        throw new Error("bad address");
      }
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    after: clock.after,
    backoff: { random: () => 0.999999, ...options.backoff },
    ...(options.stableAfter === undefined ? {} : { stableAfter: options.stableAfter }),
  });
  const statuses: RelayStatus[] = [];
  link.listenStatus((status) => statuses.push(status));
  return { link, clock, sockets, statuses, failures: () => failures };
}

describe("RelayLink connecting", () => {
  it("starts connecting at once, to the address it was given", () => {
    const { link, sockets } = setup();
    expect(link.status).toBe("connecting");
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe("ws://relay.test/room/home");
  });

  it("is open once the socket opens, and says so to those who asked to be told that it is ready", () => {
    const { link, sockets, statuses } = setup();
    let ready = 0;
    link.listenReady(() => (ready += 1));
    sockets[0]!.open();
    expect(link.status).toBe("open");
    expect(statuses).toEqual(["open"]);
    expect(ready).toBe(1);
  });

  it("sends a text only while it is open", () => {
    const { link, sockets } = setup();
    link.send("too early");
    sockets[0]!.open();
    link.send("hello");
    expect(sockets[0]!.sent).toEqual(["hello"]);
  });

  it("hands over the texts that arrive, and ignores what is not text", () => {
    const { link, sockets } = setup();
    const heard: string[] = [];
    link.listen((text) => heard.push(text));
    sockets[0]!.open();
    sockets[0]!.receive("one");
    sockets[0]!.receive(new Uint8Array([1, 2]));
    sockets[0]!.receive({ not: "text" });
    sockets[0]!.receive("two");
    expect(heard).toEqual(["one", "two"]);
  });

  it("stops handing over to a handler that was removed", () => {
    const { link, sockets } = setup();
    const heard: string[] = [];
    const stop = link.listen((text) => heard.push(text));
    sockets[0]!.open();
    sockets[0]!.receive("a");
    stop();
    sockets[0]!.receive("b");
    expect(heard).toEqual(["a"]);
  });
});

describe("RelayLink losing the connection", () => {
  it("waits, then connects again, and says it is ready again", () => {
    const { link, clock, sockets, statuses } = setup();
    let ready = 0;
    link.listenReady(() => (ready += 1));
    sockets[0]!.open();
    sockets[0]!.drop();
    expect(link.status).toBe("waiting");
    expect(sockets).toHaveLength(1);
    expect(clock.waits).toEqual([500]);
    clock.advance(499);
    expect(sockets).toHaveLength(1);
    clock.advance(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(statuses).toEqual(["open", "waiting", "connecting", "open"]);
    expect(ready).toBe(2);
  });

  it("waits longer after each failure that comes before the connection has been steady", () => {
    const { clock, sockets } = setup();
    const waits: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      sockets[round]!.open();
      sockets[round]!.drop();
      waits.push(clock.waits[0]!);
      clock.advance(clock.waits[0]!);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000]);
  });

  it("starts the waits again once a connection has stayed open for the steady time", () => {
    const { clock, sockets } = setup({ stableAfter: 1000 });
    for (let round = 0; round < 3; round += 1) {
      sockets[round]!.open();
      sockets[round]!.drop();
      clock.advance(clock.waits[0]!);
    }
    sockets[3]!.open();
    clock.advance(1000);
    sockets[3]!.drop();
    expect(clock.waits).toEqual([500]);
  });

  it("counts a failure to connect at all, which is an error and then a close, as one failure", () => {
    const { clock, sockets } = setup();
    sockets[0]!.drop();
    expect(clock.pending).toBe(1);
    expect(clock.waits).toEqual([500]);
    sockets[0]!.onclose?.();
    sockets[0]!.onerror?.();
    expect(clock.pending).toBe(1);
  });

  it("keeps trying when opening the socket itself fails", () => {
    const { link, clock, failures } = setup({ failOpening: true });
    expect(link.status).toBe("waiting");
    clock.advance(500);
    clock.advance(1000);
    expect(failures()).toBe(3);
    expect(link.status).toBe("waiting");
  });

  it("does not hear a socket it has given up on", () => {
    const { link, sockets } = setup();
    const heard: string[] = [];
    link.listen((text) => heard.push(text));
    sockets[0]!.open();
    sockets[0]!.drop();
    sockets[0]!.receive("from the dead");
    expect(heard).toEqual([]);
    expect(sockets[0]!.onmessage).toBeNull();
  });

  it("sends nothing while it waits, and without error", () => {
    const { link, sockets } = setup();
    sockets[0]!.open();
    sockets[0]!.drop();
    expect(() => link.send("lost")).not.toThrow();
    expect(sockets[0]!.sent).toEqual([]);
  });

  it("does not fail when the socket breaks between the check and the send", () => {
    const { link, sockets } = setup();
    sockets[0]!.open();
    sockets[0]!.send = () => {
      throw new Error("broken pipe");
    };
    expect(() => link.send("x")).not.toThrow();
  });
});

describe("RelayLink closing", () => {
  it("hangs up with 1000, stops trying, and says it is closed", () => {
    const { link, clock, sockets, statuses } = setup();
    sockets[0]!.open();
    link.close();
    expect(link.status).toBe("closed");
    expect(sockets[0]!.closedWith).toBe(1000);
    expect(clock.pending).toBe(0);
    expect(statuses).toEqual(["open", "closed"]);
  });

  it("stops a retry that was waiting", () => {
    const { link, clock, sockets } = setup();
    sockets[0]!.drop();
    expect(clock.pending).toBe(1);
    link.close();
    expect(clock.pending).toBe(0);
    clock.advance(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("throws when asked to send, hears nothing, and may be closed again", () => {
    const { link, sockets } = setup();
    const heard: string[] = [];
    link.listen((text) => heard.push(text));
    sockets[0]!.open();
    link.close();
    expect(() => link.send("x")).toThrow(/closed/);
    sockets[0]!.receive("late");
    expect(heard).toEqual([]);
    expect(() => link.close()).not.toThrow();
  });

  it("is not ready again when a socket that was open when it closed says it opened", () => {
    const { link, sockets } = setup();
    let ready = 0;
    link.listenReady(() => (ready += 1));
    link.close();
    sockets[0]!.open();
    expect(ready).toBe(0);
  });
});

describe("RelayLink and sockets it has let go of", () => {
  it("lets go of every handler of a socket it gave up on, and ignores them if they are called anyway", () => {
    const { link, clock, sockets, statuses } = setup();
    let ready = 0;
    link.listenReady(() => (ready += 1));
    const heard: string[] = [];
    link.listen((text) => heard.push(text));
    sockets[0]!.open();
    const stale = { open: sockets[0]!.onopen!, message: sockets[0]!.onmessage!, close: sockets[0]!.onclose!, error: sockets[0]!.onerror! };
    sockets[0]!.drop();
    for (const name of ["onopen", "onmessage", "onclose", "onerror"] as const) expect(sockets[0]![name], name).toBeNull();
    clock.advance(500);
    sockets[1]!.open();
    expect(ready).toBe(2);
    const told = statuses.length;
    stale.open();
    stale.message({ data: "from the old socket" });
    stale.close();
    stale.error();
    expect(link.status).toBe("open");
    expect(ready).toBe(2);
    expect(heard).toEqual([]);
    expect(statuses).toHaveLength(told);
    expect(clock.pending).toBe(1);
  });

  it("lets go of every handler of the socket when it is closed, and ignores them if they are called anyway", () => {
    const { link, clock, sockets } = setup();
    sockets[0]!.open();
    const staleClose = sockets[0]!.onclose!;
    const staleError = sockets[0]!.onerror!;
    link.close();
    for (const name of ["onopen", "onmessage", "onclose", "onerror"] as const) expect(sockets[0]![name], name).toBeNull();
    staleClose();
    staleError();
    expect(link.status).toBe("closed");
    expect(clock.pending).toBe(0);
  });

  it("does not connect again when a wait that was cancelled runs anyway", () => {
    const timers: (() => void)[] = [];
    const sockets: FakeSocket[] = [];
    const link = new RelayLink({
      url: "ws://relay.test/room/home",
      open: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      after: (run) => {
        timers.push(run);
        return () => undefined;
      },
    });
    sockets[0]!.drop();
    link.close();
    for (const run of timers) run();
    expect(sockets).toHaveLength(1);
    expect(link.status).toBe("closed");
  });

  it("sends only when the link has been told that its socket is open, and the socket still is", () => {
    const { link, sockets } = setup();
    const sent: string[] = [];
    sockets[0]!.send = (text) => void sent.push(text);
    sockets[0]!.readyState = 1;
    link.send("before the open event");
    expect(sent).toEqual([]);
    sockets[0]!.open();
    link.send("open");
    sockets[0]!.readyState = 2;
    link.send("closing");
    expect(sent).toEqual(["open"]);
  });
});

describe("RelayLink and how it learns that a socket failed", () => {
  it("takes an error with no close after it as a failure, and closes that socket", () => {
    const { link, clock, sockets } = setup();
    sockets[0]!.open();
    sockets[0]!.onerror?.();
    expect(link.status).toBe("waiting");
    expect(sockets[0]!.closedWith).toBe("no code");
    expect(clock.waits).toEqual([500]);
  });

  it("waits the whole steady time, 5 seconds by default, before a failure counts as a first one again", () => {
    const { clock, sockets } = setup();
    sockets[0]!.open();
    sockets[0]!.drop();
    clock.advance(500);
    sockets[1]!.open();
    clock.advance(4999);
    sockets[1]!.drop();
    expect(clock.waits).toEqual([1000]);
    clock.advance(1000);
    sockets[2]!.open();
    clock.advance(5000);
    sockets[2]!.drop();
    expect(clock.waits).toEqual([500]);
  });
});
