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

describe("a message that is not exactly what was written", () => {
  const hello: Record<string, unknown> = { format: "converge-sync", version: 1, from: "phone", to: "laptop", kind: "hello", digest: "0123456789abcd" };
  const state = encodeMessage({ from: "phone", to: "laptop", message: { kind: "state", state: sample(), reply: false } });
  const stateObject = JSON.parse(state) as Record<string, unknown>;

  function refusedWith(object: Record<string, unknown>): string {
    const result = decodeMessage(JSON.stringify(object));
    expect(result.ok).toBe(false);
    return result.ok ? "" : result.error;
  }

  it("is accepted when nothing is changed", () => {
    expect(decodeMessage(JSON.stringify(hello)).ok).toBe(true);
    expect(decodeMessage(state).ok).toBe(true);
  });

  it("is refused when a key is missing", () => {
    for (const key of Object.keys(hello)) {
      if (key === "format" || key === "version" || key === "kind") continue;
      const { [key]: _gone, ...rest } = hello;
      expect(refusedWith(rest), key).toBe(`${key} is missing`);
    }
    for (const key of ["from", "to", "reply", "state"]) {
      const { [key]: _gone, ...rest } = stateObject;
      expect(refusedWith(rest), key).toBe(`${key} is missing`);
    }
  });

  it("is refused when it has a key it does not know", () => {
    expect(refusedWith({ ...hello, extra: 1 })).toBe("unexpected extra");
    expect(refusedWith({ ...stateObject, digest: "0123456789abcd" })).toBe("unexpected digest");
  });

  it("is refused when it has a key of another kind", () => {
    // A greeting carries a digest and nothing else; a checklist carries no digest of its own here.
    expect(refusedWith({ ...hello, state: "x", reply: true })).toBe("unexpected state");
  });

  it("is refused when a name is not text", () => {
    expect(refusedWith({ ...hello, from: 7 })).toBe("from must be text");
    expect(refusedWith({ ...hello, to: null })).toBe("to must be text");
  });

  it("is refused when a name is empty or too long", () => {
    expect(refusedWith({ ...hello, from: "" })).toBe("from must not be empty");
    expect(refusedWith({ ...hello, to: "" })).toBe("to must not be empty");
    expect(refusedWith({ ...hello, from: "x".repeat(101) })).toBe("from is too long");
    expect(decodeMessage(JSON.stringify({ ...hello, from: "x".repeat(100) })).ok).toBe(true);
  });

  it("is refused when it claims to be from everyone", () => {
    expect(refusedWith({ ...hello, from: "*" })).toBe("from must be a device");
    expect(decodeMessage(JSON.stringify({ ...hello, to: "*" })).ok).toBe(true);
  });

  it("is refused when the digest is not a digest", () => {
    for (const digest of ["", "0123456789abc", "0123456789abcde", "0123456789ABCD", "0123456789abcg", 5, null]) {
      expect(refusedWith({ ...hello, digest }), String(digest)).toBe("digest must be 14 hex digits");
    }
  });

  it("is refused when reply or state has the wrong type", () => {
    expect(refusedWith({ ...stateObject, reply: "yes" })).toBe("reply must be true or false");
    expect(refusedWith({ ...stateObject, state: { not: "text" } })).toBe("state must be text");
  });

  it("is refused when it is too long to be a checklist, without being parsed", () => {
    const text = " ".repeat(2_500_001);
    expect(decodeMessage(text)).toEqual({ ok: false, error: "too long" });
  });

  it("does not let a key called __proto__ in", () => {
    const text = `{"format":"converge-sync","version":1,"from":"a","to":"b","kind":"hello","digest":"0123456789abcd","__proto__":{"x":1}}`;
    const result = decodeMessage(text);
    expect(result).toEqual({ ok: false, error: "unexpected __proto__" });
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("never throws, whatever it is given", () => {
    for (const text of ["", " ", "0", "true", "[]", "{}", '{"format":"converge-sync"}', "\u0000", "{".repeat(10_000)]) {
      expect(() => decodeMessage(text), text.slice(0, 20)).not.toThrow();
    }
  });
});
