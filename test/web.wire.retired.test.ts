import { describe, expect, it } from "vitest";
import { MAX_MEMBERS } from "../src/roster";
import { EVERYONE, decodeMessage, encodeMessage, type Envelope } from "../src/web/wire";

const names = (...list: string[]) => new Set(list);

const sent: Envelope = {
  from: "laptop",
  to: "phone",
  message: { kind: "roster", roster: names("laptop", "phone", "tablet"), reply: false, retired: names("tablet") },
};

function field(change: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(encodeMessage(sent)), ...change });
}

function refusal(text: string): string {
  const decoded = decodeMessage(text);
  return decoded.ok ? "accepted" : decoded.error;
}

describe("a roster message that names the devices that were retired, on the wire", () => {
  it("comes back as it was sent", () => {
    expect(decodeMessage(encodeMessage(sent))).toEqual({ ok: true, envelope: sent });
  });

  it("is text with the retired names in order after the members, and always the same text", () => {
    expect(encodeMessage(sent)).toBe(
      '{"format":"converge-sync","version":1,"from":"laptop","to":"phone","kind":"roster","reply":false,"members":["laptop","phone","tablet"],"retired":["tablet"]}',
    );
    const other: Envelope = {
      ...sent,
      message: { kind: "roster", roster: names("tablet", "phone", "laptop"), reply: false, retired: names("tablet", "phone") },
    };
    expect(JSON.parse(encodeMessage(other)).retired).toEqual(["phone", "tablet"]);
  });

  it("leaves the key off when nobody was retired, so the text is what it was before devices could be retired", () => {
    const plain: Envelope = { from: "laptop", to: "phone", message: { kind: "roster", roster: names("laptop", "phone"), reply: true } };
    expect(encodeMessage(plain)).not.toContain("retired");
    expect(encodeMessage(plain)).toBe(
      '{"format":"converge-sync","version":1,"from":"laptop","to":"phone","kind":"roster","reply":true,"members":["laptop","phone"]}',
    );
    const empty: Envelope = { ...plain, message: { kind: "roster", roster: names("laptop", "phone"), reply: true, retired: names() } };
    expect(encodeMessage(empty)).toBe(encodeMessage(plain));
    const back = decodeMessage(encodeMessage(plain));
    expect(back.ok && "retired" in back.envelope.message).toBe(false);
  });

  it("can be addressed to everyone", () => {
    const all: Envelope = { ...sent, to: EVERYONE };
    expect(decodeMessage(encodeMessage(all))).toEqual({ ok: true, envelope: all });
  });

  it("is refused when retired is not a list of names, or names a name that is not allowed", () => {
    expect(refusal(field({ retired: "tablet" }))).toBe("retired must be a list of names");
    expect(refusal(field({ retired: null }))).toBe("retired must be a list of names");
    expect(refusal(field({ retired: [1] }))).toBe("retired must be names");
    expect(refusal(field({ retired: [""] }))).toMatch(/^retired: /);
  });

  it("is refused when retired is in no order, repeats a name, or is empty, since a message without one says so by leaving it off", () => {
    expect(refusal(field({ members: ["a", "b", "c"], retired: ["c", "b"] }))).toBe("retired must be in order, each after the one before");
    expect(refusal(field({ members: ["a", "b", "c"], retired: ["b", "b"] }))).toBe("retired must be in order, each after the one before");
    expect(refusal(field({ retired: [] }))).toBe("retired is empty, so it is left off");
  });

  it("is refused when it retires a device it does not name as a member", () => {
    expect(refusal(field({ retired: ["watch"] }))).toBe("watch is retired, and only a device on the roster can be");
    expect(refusal(field({ members: [], retired: ["tablet"] }))).toBe("tablet is retired, and only a device on the roster can be");
  });

  it(`is refused when it names more than ${MAX_MEMBERS} retired devices, and taken at exactly that many`, () => {
    const all = Array.from({ length: MAX_MEMBERS }, (_, i) => `d${String(i).padStart(3, "0")}`);
    expect(refusal(field({ members: all, retired: all }))).toBe("accepted");
    expect(refusal(field({ members: [...all, "d999"], retired: [...all, "d999"] }))).toBe(`members must name no more than ${MAX_MEMBERS} devices`);
  });

  it("is refused on any other kind of message, where it is a key that kind does not have", () => {
    const hello = JSON.stringify({ format: "converge-sync", version: 1, from: "a", to: "b", kind: "hello", digest: "0".repeat(14), retired: ["c"] });
    expect(refusal(hello)).toBe("unexpected retired");
  });
});
