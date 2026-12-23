import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { itemCount } from "../src/bundles";
import { Peer, type SyncMessage } from "../src/peer";
import { listOf } from "./helpers/lists";

type StateMessage = Extract<SyncMessage, { kind: "state" }>;

function recordingPeer(id: string, wall = 1_000) {
  const sent: SyncMessage[] = [];
  const peer = new Peer(id, new HybridClock(id, () => wall), (_to, message) => sent.push(message));
  return { peer, sent };
}

describe("the answer to a whole checklist", () => {
  it("holds only the items the sender does not have, however long the lists are", () => {
    const big = listOf(500, "laptop").state;
    const phone = recordingPeer("phone");
    const laptop = recordingPeer("laptop");
    laptop.peer.state = big;
    phone.peer.state = big;
    phone.peer.add("only on the phone");
    phone.peer.receive("laptop", { kind: "state", state: big, reply: true });
    expect(phone.sent).toHaveLength(1);
    const answer = phone.sent[0] as StateMessage;
    expect(itemCount(answer.state)).toBe(1);
    expect([...answer.state.fields.values()].map((item) => item.text.value)).toEqual(["only on the phone"]);
  });

  it("holds an item again when the sender has it older, and not when it has it the same", () => {
    const { state, ids } = listOf(5, "laptop");
    const phone = recordingPeer("phone", 5_000);
    phone.peer.state = state;
    phone.peer.setText(ids[2] as string, "newer on the phone");
    phone.peer.receive("laptop", { kind: "state", state, reply: true });
    const answer = phone.sent[0] as StateMessage;
    expect([...answer.state.fields.keys()]).toEqual([ids[2]]);
  });

  it("is everything the phone has when the sender has nothing", () => {
    const phone = recordingPeer("phone");
    const laptop = recordingPeer("laptop");
    phone.peer.add("milk");
    phone.peer.add("eggs");
    phone.peer.receive("laptop", { kind: "state", state: laptop.peer.state, reply: true });
    const answer = phone.sent[0] as StateMessage;
    expect(itemCount(answer.state)).toBe(2);
    laptop.peer.receive("phone", answer);
    expect(laptop.peer.digest()).toBe(phone.peer.digest());
  });

  it("is not sent when the sender has everything, even when it holds more than this device", () => {
    const phone = recordingPeer("phone");
    phone.peer.add("milk");
    const bigger = recordingPeer("laptop");
    bigger.peer.receive("phone", { kind: "state", state: phone.peer.state, reply: false });
    bigger.peer.add("eggs");
    phone.peer.receive("laptop", { kind: "state", state: bigger.peer.state, reply: true });
    expect(phone.sent).toEqual([]);
  });

  it("is a checklist that is written and read back like any other", async () => {
    const { decodeChecklist, encodeChecklist } = await import("../src/index");
    const phone = recordingPeer("phone");
    phone.peer.state = listOf(40, "laptop").state;
    phone.peer.add("one more");
    const old = listOf(40, "laptop").state;
    phone.peer.receive("laptop", { kind: "state", state: old, reply: true });
    const answer = phone.sent[0] as StateMessage;
    expect(decodeChecklist(encodeChecklist(answer.state)).ok).toBe(true);
  });
});
