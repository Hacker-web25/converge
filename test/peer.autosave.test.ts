import { describe, expect, it } from "vitest";
import { emptyChecklist, mergeChecklists, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { canonicalForm, digestOf } from "../src/digest";
import { loadChecklist, saveChecklist } from "../src/persist";
import { Peer, type SyncMessage } from "../src/peer";
import { MemoryStore } from "../src/store";
import { mulberry32, pick, randomInt } from "./helpers/prng";

interface Sent {
  readonly to: string;
  readonly message: SyncMessage;
}

/** A peer that records what it saves and what it sends. */
function recordingPeer(id: string, wall = 1_000) {
  const saves: ChecklistState[] = [];
  const sent: Sent[] = [];
  const peer = new Peer(id, new HybridClock(id, () => wall), (to, message) => sent.push({ to, message }), {
    onChange: (state) => saves.push(state),
  });
  return { peer, saves, sent };
}

describe("Peer onChange: local edits", () => {
  it("is called with the new checklist for every kind of edit", () => {
    const { peer, saves } = recordingPeer("phone");
    const id = peer.add("milk");
    peer.setText(id, "oat milk");
    peer.setDone(id, true);
    peer.remove(id);
    peer.restore(id);
    expect(saves).toHaveLength(5);
    expect(saves.at(-1)).toBe(peer.state);
  });

  it("is called before the change takes effect, and the state it gets is the one that follows", () => {
    const seen: { during: ChecklistState; given: ChecklistState }[] = [];
    let peer: Peer;
    peer = new Peer("phone", new HybridClock("phone", () => 1_000), () => {}, {
      onChange: (given) => seen.push({ during: peer.state, given }),
    });
    const before = peer.state;
    peer.add("milk");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.during).toBe(before); // not yet replaced
    expect(seen[0]?.given).toBe(peer.state); // and then it was
  });

  it("is not called when the peer is only asked to greet", () => {
    const { peer, saves } = recordingPeer("phone");
    peer.hello("laptop");
    peer.receive("laptop", { kind: "hello", digest: peer.digest() });
    expect(saves).toEqual([]);
  });

  it("is optional", () => {
    const peer = new Peer("phone", new HybridClock("phone", () => 1_000), () => {});
    expect(() => peer.add("milk")).not.toThrow();
  });
});

describe("Peer onChange: received states", () => {
  it("is called when a received state changes the checklist", () => {
    const sender = recordingPeer("laptop", 2_000);
    sender.peer.add("eggs");
    const receiver = recordingPeer("phone");
    receiver.peer.receive("laptop", { kind: "state", state: sender.peer.state, reply: false });
    expect(receiver.saves).toHaveLength(1);
    expect(receiver.saves[0]).toBe(receiver.peer.state);
  });

  it("is not called for a duplicate or out-of-date state, which changes nothing", () => {
    const sender = recordingPeer("laptop", 2_000);
    const id = sender.peer.add("eggs");
    const older = sender.peer.state;
    sender.peer.setDone(id, true);
    const receiver = recordingPeer("phone");
    const deliver = (state: ChecklistState) =>
      receiver.peer.receive("laptop", { kind: "state", state, reply: false });
    deliver(sender.peer.state);
    expect(receiver.saves).toHaveLength(1);
    deliver(sender.peer.state); // the same message again
    deliver(older); // an older one arriving late
    expect(receiver.saves).toHaveLength(1);
  });

  it("is called with the merged checklist, not the one that arrived", () => {
    const a = recordingPeer("phone", 1_000);
    a.peer.add("milk");
    const b = recordingPeer("laptop", 2_000);
    b.peer.add("eggs");
    a.peer.receive("laptop", { kind: "state", state: b.peer.state, reply: false });
    expect(a.saves.at(-1)?.fields.size).toBe(2);
  });
});

describe("Peer onChange: when saving fails", () => {
  function failingPeer(wall = 1_000) {
    const state = { failing: true, saved: 0 };
    const peer = new Peer("phone", new HybridClock("phone", () => wall), () => {}, {
      onChange: () => {
        if (state.failing) throw new Error("disk full");
        state.saved++;
      },
    });
    return { peer, state };
  }

  it("does not apply a local edit that could not be saved, and lets the error through", () => {
    const { peer, state } = failingPeer();
    expect(() => peer.add("milk")).toThrow("disk full");
    expect(peer.items()).toEqual([]);
    state.failing = false;
    peer.add("milk");
    expect(peer.items().map((item) => item.text)).toEqual(["milk"]);
  });

  it("does not apply a received state that could not be saved, and applies it when offered again", () => {
    const sender = recordingPeer("laptop", 2_000);
    sender.peer.add("eggs");
    const { peer, state } = failingPeer();
    const message: SyncMessage = { kind: "state", state: sender.peer.state, reply: false };
    expect(() => peer.receive("laptop", message)).toThrow("disk full");
    expect(peer.items()).toEqual([]);
    state.failing = false;
    peer.receive("laptop", message);
    expect(peer.items().map((item) => item.text)).toEqual(["eggs"]);
  });

  it("does not send a reply built from a state it failed to save", () => {
    const sender = recordingPeer("laptop", 2_000);
    sender.peer.add("eggs");
    const sent: Sent[] = [];
    const peer = new Peer("phone", new HybridClock("phone", () => 1_000), (to, message) => sent.push({ to, message }), {
      onChange: () => {
        throw new Error("disk full");
      },
    });
    expect(() => peer.receive("laptop", { kind: "state", state: sender.peer.state, reply: true })).toThrow();
    expect(sent).toEqual([]);
  });
});

describe("saved before sent", () => {
  it("holds for every state a device sends, over random edits and messy delivery", () => {
    for (let seed = 0; seed < 60; seed++) {
      const random = mulberry32(seed);
      // What each device has saved so far, as the last checklist it was given to save.
      // The starting state counts as saved.
      const lastSaved = new Map<string, ChecklistState>();
      let sentCount = 0;
      const unsaved: string[] = [];
      const queue: { from: string; to: string; message: SyncMessage }[] = [];
      const ids = ["a", "b", "c"];
      const peers = new Map(
        ids.map((id) => {
          lastSaved.set(id, emptyChecklist());
          return [
            id,
            new Peer(
              id,
              new HybridClock(id, () => 1_000 + randomInt(random, 500)),
              (to, message) => {
                if (message.kind === "state") {
                  sentCount++;
                  // A reply may be only part of the checklist, so it is not any one saved state.
                  // What matters is that all of it is in what was saved: merging it in adds nothing.
                  const saved = lastSaved.get(id)!;
                  if (digestOf(mergeChecklists(saved, message.state)) !== digestOf(saved)) unsaved.push(id);
                }
                queue.push({ from: id, to, message });
              },
              { onChange: (state) => lastSaved.set(id, state) },
            ),
          ];
        }),
      );

      for (let step = 0; step < 150; step++) {
        const peer = peers.get(pick(random, ids))!;
        const roll = random();
        const visible = peer.items();
        if (roll < 0.25) peer.add(`item ${step}`);
        else if (roll < 0.35 && visible.length > 0) peer.setText(pick(random, visible).id, `edit ${step}`);
        else if (roll < 0.45 && visible.length > 0) peer.setDone(pick(random, visible).id, random() < 0.5);
        else if (roll < 0.5 && visible.length > 0) peer.remove(pick(random, visible).id);
        else if (roll < 0.7) peer.hello(pick(random, ids.filter((id) => id !== peer.id)));
        else if (queue.length > 0) {
          // Deliver a random waiting message, in any order, and sometimes twice.
          const [delivered] = queue.splice(randomInt(random, queue.length), 1);
          if (delivered) {
            peers.get(delivered.to)!.receive(delivered.from, delivered.message);
            if (random() < 0.3) peers.get(delivered.to)!.receive(delivered.from, delivered.message);
          }
        }
      }

      expect(sentCount, `seed ${seed}`).toBeGreaterThan(0);
      expect(unsaved, `seed ${seed}`).toEqual([]);
    }
  });
});

describe("Peer onChange used for saving to storage", () => {
  function savingPeer(stores: MemoryStore[], wall: number) {
    const loaded = loadChecklist(stores);
    return new Peer("phone", new HybridClock("phone", () => wall), () => {}, {
      state: loaded.state,
      onChange: (state) => saveChecklist(stores, state),
    });
  }

  it("keeps the saved copy equal to the device's checklist after every change", () => {
    const stores = [new MemoryStore(), new MemoryStore()];
    const peer = savingPeer(stores, 1_000);
    const check = () =>
      expect(canonicalForm(loadChecklist(stores).state)).toBe(canonicalForm(peer.state));
    const milk = peer.add("milk");
    check();
    peer.setText(milk, "oat milk");
    check();
    peer.setDone(milk, true);
    check();
    peer.remove(milk);
    check();
    peer.restore(milk);
    check();
  });

  it("brings a device back after a restart exactly as it was, whatever its clock says", () => {
    const stores = [new MemoryStore(), new MemoryStore()];
    const before = savingPeer(stores, 10_000);
    const milk = before.add("milk");
    before.add("eggs");
    before.setDone(milk, true);

    const after = savingPeer(stores, 50); // restarted, with the wall clock reset
    expect(canonicalForm(after.state)).toBe(canonicalForm(before.state));
    after.setText(milk, "oat milk");
    const reloaded = savingPeer(stores, 50);
    expect(reloaded.items().map((item) => item.text)).toEqual(["oat milk", "eggs"]);
  });
});
