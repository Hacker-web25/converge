import { describe, expect, it } from "vitest";
import { itemCount } from "../src/bundles";
import type { SyncMessage } from "../src/index";
import { PIECE_SIZE } from "../src/peer";
import { decodeMessage, encodeMessage } from "../src/web/wire";
import { linkedPeers, type Mail } from "./helpers/peers";
import { listOf } from "./helpers/lists";

type StateMessage = Extract<SyncMessage, { kind: "state" }>;

/** What each state message in the log carried: how many items, and whether it asked for an answer. */
function states(log: readonly Mail[], from: string): { items: number; reply: boolean }[] {
  return log
    .filter((mail) => mail.from === from && mail.message.kind === "state")
    .map((mail) => ({ items: itemCount((mail.message as StateMessage).state), reply: (mail.message as StateMessage).reply }));
}

describe("a reply with a lot in it", () => {
  it("goes in pieces of at most pieceSize items", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 100 });
    get("laptop").state = listOf(1_000, "laptop").state;
    get("phone").hello("laptop");
    pump();
    const sent = states(log, "laptop");
    expect(sent.length).toBeGreaterThan(1);
    for (const message of sent) expect(message.items).toBeLessThanOrEqual(100);
    expect(sent.reduce((sum, message) => sum + message.items, 0)).toBe(1_000);
  });

  it("brings a device that has nothing up to date, whichever way the pieces were cut", () => {
    for (const pieceSize of [1, 7, 100, 999, 1_000, 5_000]) {
      const { get, pump } = linkedPeers(["phone", "laptop"], { pieceSize });
      get("laptop").state = listOf(300, "laptop").state;
      get("phone").hello("laptop");
      pump();
      expect(get("phone").digest(), `pieceSize ${pieceSize}`).toBe(get("laptop").digest());
    }
  });

  it("is cut into pieces of 250 items unless said otherwise", () => {
    expect(PIECE_SIZE).toBe(250);
    const { get, pump, log } = linkedPeers(["phone", "laptop"]);
    get("laptop").state = listOf(600, "laptop").state;
    get("phone").hello("laptop");
    pump();
    expect(states(log, "laptop").map((message) => message.items)).toEqual([250, 250, 100]);
  });

  it("is cut into pieces when it answers a whole checklist as well", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 10 });
    get("phone").state = listOf(25, "phone").state;
    get("laptop").state = listOf(25, "laptop").state;
    get("phone").hello("laptop");
    pump();
    // the laptop sends its whole checklist and asks for the phone's; the phone's answer comes in pieces
    expect(states(log, "laptop")).toEqual([{ items: 25, reply: true }]);
    expect(states(log, "phone")).toEqual([
      { items: 10, reply: false },
      { items: 10, reply: false },
      { items: 5, reply: false },
    ]);
    expect(get("phone").digest()).toBe(get("laptop").digest());
  });

  it("asks for nothing back with any piece", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 5 });
    get("laptop").state = listOf(120, "laptop").state;
    get("phone").hello("laptop");
    pump();
    for (const message of states(log, "laptop")) expect(message.reply).toBe(false);
  });

  it("is not cut at all when it is short", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 10 });
    get("laptop").state = listOf(3, "laptop").state;
    get("phone").hello("laptop");
    pump();
    expect(states(log, "laptop")).toEqual([{ items: 3, reply: true }]);
  });

  it("does not need the pieces to arrive in order", () => {
    const { get, queue, log } = linkedPeers(["phone", "laptop"], { pieceSize: 20, wholeStateUpTo: 10 });
    get("laptop").state = listOf(200, "laptop").state;
    get("phone").hello("laptop");
    // deliver the greeting, the summary and the slice, then the pieces last to first
    for (let step = 0; step < 3; step++) {
      const mail = queue.shift()!;
      log.push(mail);
      (mail.to === "phone" ? get("phone") : get("laptop")).receive(mail.from, mail.message);
    }
    const pieces = queue.splice(0).reverse();
    expect(pieces.length).toBeGreaterThan(5);
    for (const mail of pieces) get("phone").receive(mail.from, mail.message);
    expect(get("phone").digest()).toBe(get("laptop").digest());
  });

  it("is made up for at the next greeting when a piece is lost", () => {
    const { get, pump, queue } = linkedPeers(["phone", "laptop"], { pieceSize: 20, wholeStateUpTo: 10 });
    get("laptop").state = listOf(200, "laptop").state;
    get("phone").hello("laptop");
    // deliver up to and including the slice, then lose the third piece
    for (let step = 0; step < 3; step++) {
      const mail = queue.shift()!;
      (mail.to === "phone" ? get("phone") : get("laptop")).receive(mail.from, mail.message);
    }
    queue.splice(2, 1);
    pump();
    expect(get("phone").digest()).not.toBe(get("laptop").digest());
    expect(get("phone").items().length).toBe(180);
    get("phone").hello("laptop");
    pump();
    expect(get("phone").digest()).toBe(get("laptop").digest());
  });

  it("makes messages that can be written out and read back", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { pieceSize: 50 });
    get("laptop").state = listOf(160, "laptop").state;
    get("phone").hello("laptop");
    pump();
    for (const mail of log) {
      const read = decodeMessage(encodeMessage(mail));
      expect(read.ok, mail.message.kind).toBe(true);
    }
  });
});

describe("pieceSize", () => {
  it("must be a whole number of at least one item", () => {
    for (const bad of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => linkedPeers(["a"], { pieceSize: bad }), String(bad)).toThrow(RangeError);
    }
    expect(() => linkedPeers(["a"], { pieceSize: 1 })).not.toThrow();
  });
});
