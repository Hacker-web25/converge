import { describe, expect, it } from "vitest";
import { EVERYONE, decodeMessage, encodeMessage, type Envelope } from "../src/web/wire";

const sent: Envelope = { from: "laptop", to: "phone", message: { kind: "refused", aheadBy: 3_600_000, limit: 300_000 } };

function field(change: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(encodeMessage(sent)), ...change });
}

function refusal(text: string): string {
  const decoded = decodeMessage(text);
  return decoded.ok ? "accepted" : decoded.error;
}

describe("a refusal on the wire", () => {
  it("comes back as it was sent", () => {
    const decoded = decodeMessage(encodeMessage(sent));
    expect(decoded).toEqual({ ok: true, envelope: sent });
  });

  it("is text with the format, version and kind on it", () => {
    expect(JSON.parse(encodeMessage(sent))).toEqual({
      format: "converge-sync",
      version: 1,
      from: "laptop",
      to: "phone",
      kind: "refused",
      aheadBy: 3_600_000,
      limit: 300_000,
    });
  });

  it("can carry a limit of zero", () => {
    const zero: Envelope = { from: "a", to: "b", message: { kind: "refused", aheadBy: 1, limit: 0 } };
    expect(decodeMessage(encodeMessage(zero))).toEqual({ ok: true, envelope: zero });
  });

  it("can be addressed to everyone", () => {
    const all: Envelope = { ...sent, to: EVERYONE };
    expect(decodeMessage(encodeMessage(all))).toEqual({ ok: true, envelope: all });
  });

  it("is refused without aheadBy or without limit", () => {
    const base = JSON.parse(encodeMessage(sent)) as Record<string, unknown>;
    const { aheadBy: _a, ...noAhead } = base;
    const { limit: _l, ...noLimit } = base;
    expect(refusal(JSON.stringify(noAhead))).toBe("aheadBy is missing");
    expect(refusal(JSON.stringify(noLimit))).toBe("limit is missing");
  });

  it("is refused with a key it does not have", () => {
    expect(refusal(field({ reply: true }))).toBe("unexpected reply");
  });

  it("is refused when aheadBy or limit is not a number", () => {
    expect(refusal(field({ aheadBy: "3600000" }))).toBe("aheadBy must be a length of time in milliseconds");
    expect(refusal(field({ limit: null }))).toBe("limit must be a length of time in milliseconds");
    expect(refusal(field({ aheadBy: true }))).toBe("aheadBy must be a length of time in milliseconds");
  });

  it("is refused when a length of time is negative", () => {
    expect(refusal(field({ aheadBy: -1 }))).toBe("aheadBy must be a length of time in milliseconds");
    expect(refusal(field({ limit: -5 }))).toBe("limit must be a length of time in milliseconds");
  });

  it("is refused when a length of time is too big to be a number", () => {
    // JSON writes 1e999 as a number that reads back as Infinity.
    expect(refusal(field({ aheadBy: 0 }).replace('"aheadBy":0', '"aheadBy":1e999'))).toBe(
      "aheadBy must be a length of time in milliseconds",
    );
    expect(refusal(field({ limit: 0 }).replace('"limit":0', '"limit":1e999'))).toBe(
      "limit must be a length of time in milliseconds",
    );
  });

  it("is refused when the stamp was not further ahead than the limit, because then nothing was refused", () => {
    expect(refusal(field({ aheadBy: 300_000, limit: 300_000 }))).toBe("aheadBy must be more than limit");
    expect(refusal(field({ aheadBy: 10, limit: 300_000 }))).toBe("aheadBy must be more than limit");
  });

  it("is refused from everyone, like every other message", () => {
    expect(refusal(JSON.stringify({ ...JSON.parse(encodeMessage(sent)), from: "*" }))).toBe("from must be a device");
  });
});
