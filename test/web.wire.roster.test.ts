import { describe, expect, it } from "vitest";
import { MAX_MEMBER_NAME_LENGTH, MAX_MEMBERS } from "../src/roster";
import { EVERYONE, MAX_NAME_LENGTH, decodeMessage, encodeMessage, type Envelope } from "../src/web/wire";

const sent: Envelope = {
  from: "laptop",
  to: "phone",
  message: { kind: "roster", roster: new Set(["laptop", "phone", "tablet"]), reply: true },
};

function field(change: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(encodeMessage(sent)), ...change });
}

function refusal(text: string): string {
  const decoded = decodeMessage(text);
  return decoded.ok ? "accepted" : decoded.error;
}

describe("a roster message, on the wire", () => {
  it("comes back as it was sent", () => {
    expect(decodeMessage(encodeMessage(sent))).toEqual({ ok: true, envelope: sent });
  });

  it("is text with the format, version and kind on it, the names in order, and always the same text", () => {
    expect(encodeMessage(sent)).toBe(
      '{"format":"converge-sync","version":1,"from":"laptop","to":"phone","kind":"roster","reply":true,"members":["laptop","phone","tablet"]}',
    );
    const other: Envelope = { ...sent, message: { kind: "roster", roster: new Set(["tablet", "laptop", "phone"]), reply: true } };
    expect(encodeMessage(other)).toBe(encodeMessage(sent));
  });

  it("can say that nobody is on the roster, which a device that is joining sends to ask for one", () => {
    const empty: Envelope = { from: "new", to: EVERYONE, message: { kind: "roster", roster: new Set(), reply: true } };
    expect(decodeMessage(encodeMessage(empty))).toEqual({ ok: true, envelope: empty });
  });

  it("can be addressed to everyone, and can mean no reply", () => {
    const all: Envelope = { from: "a", to: EVERYONE, message: { kind: "roster", roster: new Set(["a"]), reply: false } };
    expect(decodeMessage(encodeMessage(all))).toEqual({ ok: true, envelope: all });
  });

  it("is refused without a reply or without members, or with a key it does not have", () => {
    const { reply: _reply, ...noReply } = JSON.parse(encodeMessage(sent)) as Record<string, unknown>;
    expect(refusal(JSON.stringify(noReply))).toBe("reply is missing");
    const { members: _members, ...noMembers } = JSON.parse(encodeMessage(sent)) as Record<string, unknown>;
    expect(refusal(JSON.stringify(noMembers))).toBe("members is missing");
    expect(refusal(field({ tags: [] }))).toBe("unexpected tags");
    expect(refusal(field({ digest: "0".repeat(14) }))).toBe("unexpected digest");
  });

  it("is refused when reply is not true or false", () => {
    expect(refusal(field({ reply: "yes" }))).toBe("reply must be true or false");
    expect(refusal(field({ reply: 1 }))).toBe("reply must be true or false");
    expect(refusal(field({ reply: null }))).toBe("reply must be true or false");
  });

  it("is refused when members is not a list of names", () => {
    expect(refusal(field({ members: "laptop" }))).toBe("members must be a list of names");
    expect(refusal(field({ members: null }))).toBe("members must be a list of names");
    expect(refusal(field({ members: { 0: "a" } }))).toBe("members must be a list of names");
    expect(refusal(field({ members: [1] }))).toBe("members must be names");
  });

  it(`is refused when it names more than ${MAX_MEMBERS} devices, and taken at exactly that many`, () => {
    const names = Array.from({ length: MAX_MEMBERS + 1 }, (_, i) => `d${String(i).padStart(3, "0")}`);
    expect(refusal(field({ members: names }))).toBe(`members must name no more than ${MAX_MEMBERS} devices`);
    expect(refusal(field({ members: names.slice(0, MAX_MEMBERS) }))).toBe("accepted");
  });

  it("is refused when a name is one a device cannot have", () => {
    expect(refusal(field({ members: [""] }))).toBe("members: a device's name must not be empty");
    expect(refusal(field({ members: ["*"] }))).toBe('members: a device cannot be called "*"');
    expect(refusal(field({ members: ["x".repeat(MAX_MEMBER_NAME_LENGTH + 1)] }))).toBe(
      `members: a device's name must be at most ${MAX_MEMBER_NAME_LENGTH} characters`,
    );
    expect(refusal(field({ members: ["x".repeat(MAX_MEMBER_NAME_LENGTH)] }))).toBe("accepted");
  });

  it("is refused when the names are out of order or one is listed twice, so a roster has one text", () => {
    const message = "members must be in order, each after the one before";
    expect(refusal(field({ members: ["phone", "laptop"] }))).toBe(message);
    expect(refusal(field({ members: ["laptop", "laptop"] }))).toBe(message);
  });

  it("is refused with a sender or a receiver the wire format refuses, as every message is", () => {
    expect(refusal(field({ from: EVERYONE }))).toBe("from must be a device");
    expect(refusal(field({ from: "" }))).toBe("from must not be empty");
  });

  it("allows the same length of name in a roster as the wire allows for a sender", () => {
    expect(MAX_MEMBER_NAME_LENGTH).toBe(MAX_NAME_LENGTH);
  });
});
