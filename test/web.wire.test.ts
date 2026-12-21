import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, setDone } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { digestOf } from "../src/digest";
import type { SyncMessage } from "../src/peer";
import { EVERYONE, decodeMessage, encodeMessage, type Envelope } from "../src/web/wire";

/** A checklist with two items, one of them ticked. */
function sample() {
  const clock = new HybridClock("phone", () => 1_700_000_000_000);
  const first = addItem(emptyChecklist(), clock, "milk");
  const second = addItem(first.state, clock, "oat bread");
  return setDone(second.state, clock, first.id, true);
}

function roundTrip(envelope: Envelope): Envelope {
  const decoded = decodeMessage(encodeMessage(envelope));
  if (!decoded.ok) throw new Error(`refused: ${decoded.error}`);
  return decoded.envelope;
}

describe("a greeting on the wire", () => {
  it("comes back as it was sent", () => {
    const sent: Envelope = { from: "phone", to: "laptop", message: { kind: "hello", digest: "0123456789abcd" } };
    expect(roundTrip(sent)).toEqual(sent);
  });

  it("can be addressed to everyone", () => {
    const sent: Envelope = { from: "phone", to: EVERYONE, message: { kind: "hello", digest: "0123456789abcd" } };
    expect(roundTrip(sent).to).toBe("*");
  });

  it("is text", () => {
    const text = encodeMessage({ from: "a", to: "b", message: { kind: "hello", digest: "0123456789abcd" } });
    expect(typeof text).toBe("string");
    expect(JSON.parse(text)).toMatchObject({ format: "converge-sync", version: 1, kind: "hello" });
  });
});

describe("a checklist on the wire", () => {
  it("comes back with the same content", () => {
    const state = sample();
    const message: SyncMessage = { kind: "state", state, reply: true };
    const got = roundTrip({ from: "phone", to: "laptop", message }).message;
    if (got.kind !== "state") throw new Error("expected a state");
    expect(digestOf(got.state)).toBe(digestOf(state));
  });

  it("keeps the request for an answer", () => {
    const state = sample();
    for (const reply of [true, false]) {
      const got = roundTrip({ from: "a", to: "b", message: { kind: "state", state, reply } }).message;
      expect(got).toMatchObject({ kind: "state", reply });
    }
  });

  it("keeps who it is from and who it is for", () => {
    const got = roundTrip({ from: "phone", to: "laptop", message: { kind: "state", state: sample(), reply: false } });
    expect([got.from, got.to]).toEqual(["phone", "laptop"]);
  });

  it("writes the same text for the same message", () => {
    const state = sample();
    const make = () => encodeMessage({ from: "a", to: "b", message: { kind: "state", state, reply: true } });
    expect(make()).toBe(make());
  });
});

describe("text that is not a message", () => {
  const refused = (text: string) => {
    const result = decodeMessage(text);
    expect(result.ok).toBe(false);
    return result.ok ? "" : result.error;
  };

  it("is refused when it is not JSON", () => {
    expect(refused("{")).toMatch(/JSON/);
  });

  it("is refused when it is JSON but not an object", () => {
    expect(refused("[1]")).toMatch(/object/);
    expect(refused("null")).toMatch(/object/);
    expect(refused('"hello"')).toMatch(/object/);
  });

  it("is refused when it is another kind of document", () => {
    expect(refused('{"format":"other","version":1}')).toMatch(/not a converge/);
  });

  it("is refused when its version is not known", () => {
    expect(refused('{"format":"converge-sync","version":2,"from":"a","to":"b"}')).toMatch(/version 2/);
  });

  it("is refused when its kind is not known", () => {
    expect(refused('{"format":"converge-sync","version":1,"from":"a","to":"b","kind":"ping"}')).toMatch(/kind ping/);
  });

  it("is refused when the checklist inside it is damaged", () => {
    const text = encodeMessage({ from: "a", to: "b", message: { kind: "state", state: sample(), reply: true } });
    const damaged = text.replace('"digest\\":\\"', '"digest\\":\\"0');
    expect(damaged).not.toBe(text);
    expect(refused(damaged)).toMatch(/^state: /);
  });
});
