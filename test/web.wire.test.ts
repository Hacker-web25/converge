import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, setDone } from "../src/checklist";
import { encodeChecklist } from "../src/codec";
import { HybridClock } from "../src/clock";
import { FINGERPRINT_LENGTH, MAX_BUCKETS } from "../src/buckets";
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

describe("a summary on the wire", () => {
  const digests = "0123456789abcd".repeat(8);
  const summary: SyncMessage = { kind: "summary", digest: "fedcba98765432", count: 8, digests };

  it("comes back as it was sent", () => {
    expect(roundTrip({ from: "phone", to: "laptop", message: summary }).message).toEqual(summary);
  });

  it("is text with the layout written in the notes", () => {
    const text = encodeMessage({ from: "phone", to: "laptop", message: summary });
    expect(JSON.parse(text)).toEqual({
      format: "converge-sync",
      version: 1,
      from: "phone",
      to: "laptop",
      kind: "summary",
      digest: "fedcba98765432",
      count: 8,
      digests,
    });
  });

  it("is short next to a checklist of the same size, because it carries no items", () => {
    expect(encodeMessage({ from: "a", to: "b", message: summary }).length).toBeLessThan(250);
  });

  it("can be as big as the most groups there are", () => {
    const big: SyncMessage = { kind: "summary", digest: "fedcba98765432", count: MAX_BUCKETS, digests: "f".repeat(MAX_BUCKETS * FINGERPRINT_LENGTH) };
    expect(roundTrip({ from: "a", to: "b", message: big }).message).toEqual(big);
  });
});

describe("a slice on the wire", () => {
  it("comes back with its groups and its items", () => {
    const state = sample();
    const message: SyncMessage = { kind: "slice", count: 16, buckets: [0, 5, 15], state };
    const got = roundTrip({ from: "phone", to: "laptop", message }).message;
    if (got.kind !== "slice") throw new Error("expected a slice");
    expect([got.count, got.buckets]).toEqual([16, [0, 5, 15]]);
    expect(digestOf(got.state)).toBe(digestOf(state));
  });

  it("is refused when its checklist is damaged, as a saved copy would be", () => {
    const text = encodeMessage({ from: "a", to: "b", message: { kind: "slice", count: 8, buckets: [1], state: sample() } });
    const object = JSON.parse(text) as Record<string, unknown>;
    const result = decodeMessage(JSON.stringify({ ...object, state: (object.state as string).replace("milk", "mi1k") }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/^state: /);
  });
});

describe("a summary or a slice that is not exactly what was written", () => {
  const head = { format: "converge-sync", version: 1, from: "phone", to: "laptop" };
  const digests = "0123456789abcd".repeat(8);
  const summary: Record<string, unknown> = { ...head, kind: "summary", digest: "fedcba98765432", count: 8, digests };
  const slice: Record<string, unknown> = {
    ...head,
    kind: "slice",
    count: 8,
    buckets: [2, 3],
    state: encodeChecklist(sample()),
  };

  function refusedWith(object: Record<string, unknown>): string {
    const result = decodeMessage(JSON.stringify(object));
    expect(result.ok).toBe(false);
    return result.ok ? "" : result.error;
  }

  it("is accepted when nothing is changed", () => {
    expect(decodeMessage(JSON.stringify(summary)).ok).toBe(true);
    expect(decodeMessage(JSON.stringify(slice)).ok).toBe(true);
  });

  it("is refused when a key is missing or one too many", () => {
    for (const key of ["digest", "count", "digests"]) {
      const { [key]: _gone, ...rest } = summary;
      expect(refusedWith(rest), key).toBe(`${key} is missing`);
    }
    for (const key of ["count", "buckets", "state"]) {
      const { [key]: _gone, ...rest } = slice;
      expect(refusedWith(rest), key).toBe(`${key} is missing`);
    }
    expect(refusedWith({ ...summary, reply: true })).toBe("unexpected reply");
    expect(refusedWith({ ...slice, digests })).toBe("unexpected digests");
    expect(refusedWith({ ...slice, reply: false })).toBe("unexpected reply");
  });

  it("is refused when the count is not a whole number of groups, from 1 to the most", () => {
    for (const count of [0, -8, 1.5, "8", null, MAX_BUCKETS + 1, 2 ** 60]) {
      expect(refusedWith({ ...summary, count }), String(count)).toBe(`count must be a whole number from 1 to ${MAX_BUCKETS}`);
      expect(refusedWith({ ...slice, count }), String(count)).toBe(`count must be a whole number from 1 to ${MAX_BUCKETS}`);
    }
  });

  it("is refused when the digest of the whole list is not a digest", () => {
    for (const digest of ["", "fedcba9876543", "fedcba987654321", "FEDCBA98765432", "fedcba9876543g", 5, null]) {
      expect(refusedWith({ ...summary, digest }), String(digest)).toBe("digest must be 14 hex digits");
    }
  });

  it("is refused when there is not a fingerprint for each group, or they are not hex", () => {
    const expected = "digests must be 14 hex digits for each of the 8 groups";
    for (const bad of ["", digests.slice(1), digests + "0", "0123456789ABCD".repeat(8), "0123456789abcg".repeat(8), 7, null]) {
      expect(refusedWith({ ...summary, digests: bad }), String(bad)).toBe(expected);
    }
  });

  it("is refused when the groups named are not groups, or not in order", () => {
    const expected = "buckets must be whole numbers below count, each larger than the one before";
    for (const buckets of [[8], [-1], [1.5], ["1"], [3, 3], [4, 2], [0, 9], [null]]) {
      expect(refusedWith({ ...slice, buckets }), JSON.stringify(buckets)).toBe(expected);
    }
  });

  it("is refused when it names no groups, more groups than there are, or something that is not a list", () => {
    const expected = "buckets must be a list of group numbers, at least one and no more than the groups there are";
    for (const buckets of [[], [0, 1, 2, 3, 4, 5, 6, 7, 7], "0,1", { 0: 1 }, null, 3]) {
      expect(refusedWith({ ...slice, buckets }), JSON.stringify(buckets)).toBe(expected);
    }
  });

  it("is refused when the state is not text, or not a checklist", () => {
    expect(refusedWith({ ...slice, state: { not: "text" } })).toBe("state must be text");
    expect(refusedWith({ ...slice, state: "{}" })).toMatch(/^state: /);
  });

  it("is refused when the kind is one that does not exist", () => {
    expect(refusedWith({ ...summary, kind: "summery" })).toBe("unknown kind summery");
    expect(refusedWith({ ...summary, kind: "__proto__" })).toBe("unknown kind __proto__");
    expect(refusedWith({ ...summary, kind: 3 })).toBe("unknown kind 3");
  });
});
