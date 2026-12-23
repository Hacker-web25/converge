import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type SyncMessage } from "../src/peer";

interface Mail {
  readonly from: string;
  readonly to: string;
  readonly message: SyncMessage;
}

/** Peers joined by a perfect, instant link. `pump` delivers everything queued, replies included. */
function linkedPeers(walls: Record<string, number>) {
  const outbox: Mail[] = [];
  const log: Mail[] = [];
  const peers = new Map<string, Peer>();
  for (const [id, wall] of Object.entries(walls)) {
    peers.set(
      id,
      new Peer(id, new HybridClock(id, () => wall), (to, message) => outbox.push({ from: id, to, message })),
    );
  }
  const get = (id: string): Peer => {
    const peer = peers.get(id);
    if (!peer) throw new Error(`no peer ${id}`);
    return peer;
  };
  const pump = (): void => {
    for (let mail = outbox.shift(); mail; mail = outbox.shift()) {
      log.push(mail);
      get(mail.to).receive(mail.from, mail.message);
    }
  };
  return { get, pump, log, outbox };
}

describe("receiving a state", () => {
  it("merges the sender's items into its own list", () => {
    const { get } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    const phone = get("phone");
    const laptop = get("laptop");
    phone.add("milk");
    laptop.add("eggs");
    phone.receive("laptop", { kind: "state", state: laptop.state, reply: false });
    expect(phone.items().map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
  });

  it("does not answer when no reply was asked for", () => {
    const { get, outbox } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    get("laptop").add("eggs");
    get("phone").receive("laptop", { kind: "state", state: get("laptop").state, reply: false });
    expect(outbox).toEqual([]);
  });

  it("does not answer a state that asked for no reply, even when it holds something the sender lacks", () => {
    const { get, outbox } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    const phone = get("phone");
    phone.add("milk");
    get("laptop").add("eggs");
    phone.receive("laptop", { kind: "state", state: get("laptop").state, reply: false });
    // The phone now has both items and the laptop has only one, but a reply never
    // triggers another reply: the next greeting will carry the news.
    expect(phone.items().map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
    expect(outbox).toEqual([]);
  });

  it("answers with what the sender lacks when asked and it has something the sender lacks", () => {
    const { get, outbox } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    const phone = get("phone");
    phone.add("milk");
    get("laptop").add("eggs");
    phone.receive("laptop", { kind: "state", state: get("laptop").state, reply: true });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ from: "phone", to: "laptop" });
    const answer = outbox[0]?.message;
    expect(answer).toMatchObject({ kind: "state", reply: false });
    // The laptop already has its eggs, so only the milk goes back; the laptop then holds both.
    const sent = (answer as Extract<SyncMessage, { kind: "state" }>).state;
    expect([...sent.fields.values()].map((item) => item.text.value)).toEqual(["milk"]);
    get("laptop").receive("phone", answer as SyncMessage);
    expect(get("laptop").digest()).toBe(phone.digest());
  });

  it("does not answer when the sender already has everything it has", () => {
    const { get, outbox } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    get("laptop").add("eggs");
    // The phone is empty, so after merging it holds exactly what the laptop sent.
    get("phone").receive("laptop", { kind: "state", state: get("laptop").state, reply: true });
    expect(outbox).toEqual([]);
    expect(get("phone").digest()).toBe(get("laptop").digest());
  });

  it("is unchanged by receiving the same state again", () => {
    const { get } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    get("laptop").add("eggs");
    const message: SyncMessage = { kind: "state", state: get("laptop").state, reply: false };
    get("phone").receive("laptop", message);
    const once = get("phone").digest();
    get("phone").receive("laptop", message);
    get("phone").receive("laptop", message);
    expect(get("phone").digest()).toBe(once);
  });

  it("is not rolled back by an older state arriving late", () => {
    const { get } = linkedPeers({ phone: 1_000, laptop: 2_000 });
    const laptop = get("laptop");
    const id = laptop.add("milk");
    const older: SyncMessage = { kind: "state", state: laptop.state, reply: false };
    laptop.setText(id, "oat milk");
    const phone = get("phone");
    phone.receive("laptop", { kind: "state", state: laptop.state, reply: false });
    phone.receive("laptop", older);
    expect(phone.items()).toEqual([{ id, text: "oat milk", done: false }]);
  });

  it("moves its clock past the sender's, so a later edit here beats an earlier edit there", () => {
    const { get } = linkedPeers({ phone: 1_000, laptop: 50_000 });
    const laptop = get("laptop");
    const phone = get("phone");
    const id = laptop.add("milk");
    laptop.setText(id, "laptop edit");

    phone.receive("laptop", { kind: "state", state: laptop.state, reply: false });
    expect(phone.clock.current().wall).toBeGreaterThanOrEqual(50_000);
    phone.setText(id, "phone edit, made later");

    laptop.receive("phone", { kind: "state", state: phone.state, reply: false });
    expect(laptop.items()[0]?.text).toBe("phone edit, made later");
  });
});

describe("a full exchange over a perfect link", () => {
  it("brings two devices with different items to the same checklist in three messages", () => {
    const { get, pump, log } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    get("phone").add("milk");
    get("laptop").add("eggs");
    get("phone").hello("laptop");
    pump();
    expect(log.map((mail) => `${mail.from}->${mail.to}:${mail.message.kind}`)).toEqual([
      "phone->laptop:hello",
      "laptop->phone:state",
      "phone->laptop:state",
    ]);
    expect(get("phone").digest()).toBe(get("laptop").digest());
    expect(get("phone").items().map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
  });

  it("takes two messages when the device that answers is the one that is ahead", () => {
    const { get, pump, log } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    get("laptop").add("eggs");
    get("phone").hello("laptop");
    pump();
    expect(log.map((mail) => mail.message.kind)).toEqual(["hello", "state"]);
    expect(get("phone").items().map((item) => item.text)).toEqual(["eggs"]);
    expect(get("phone").digest()).toBe(get("laptop").digest());
  });

  it("takes three when the device that says hello is ahead, because a digest cannot show who is ahead", () => {
    const { get, pump, log } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    get("phone").add("milk");
    get("phone").hello("laptop");
    pump();
    // The laptop sends its (empty) state because the digests differ; the phone's reply carries the news.
    expect(log.map((mail) => mail.message.kind)).toEqual(["hello", "state", "state"]);
    expect(get("laptop").items().map((item) => item.text)).toEqual(["milk"]);
    expect(get("phone").digest()).toBe(get("laptop").digest());
  });

  it("sends nothing but the hello once both sides agree", () => {
    const { get, pump, log } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    get("phone").add("milk");
    get("phone").hello("laptop");
    pump();
    log.length = 0;
    get("phone").hello("laptop");
    get("laptop").hello("phone");
    pump();
    expect(log.map((mail) => mail.message.kind)).toEqual(["hello", "hello"]);
  });

  it("carries both devices' concurrent edits to different fields of one item", () => {
    const { get, pump } = linkedPeers({ phone: 1_000, laptop: 1_000 });
    const id = get("phone").add("milk");
    get("phone").hello("laptop");
    pump();
    get("phone").setText(id, "oat milk");
    get("laptop").setDone(id, true);
    get("laptop").hello("phone");
    pump();
    expect(get("phone").items()).toEqual([{ id, text: "oat milk", done: true }]);
    expect(get("laptop").items()).toEqual([{ id, text: "oat milk", done: true }]);
  });
});
