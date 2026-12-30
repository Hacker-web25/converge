import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist } from "../src/checklist";
import { HybridClock } from "../src/clock";
import type { SyncMessage } from "../src/peer";
import { decodeMessage, encodeMessage, type Envelope } from "../src/web/wire";

const MARK = "0123456789abcd";
const { state } = addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "milk");
const DIGEST = "f".repeat(14);

const marked: readonly SyncMessage[] = [
  { kind: "hello", digest: DIGEST, rosterDigest: MARK },
  { kind: "state", state, reply: true, rosterDigest: MARK },
  { kind: "summary", digest: DIGEST, count: 2, digests: "0".repeat(28), rosterDigest: MARK },
  { kind: "slice", count: 2, buckets: [0, 1], state, rosterDigest: MARK },
  { kind: "cleared", tags: ["1000:1:phone"], rosterDigest: MARK },
];

const envelope = (message: SyncMessage): Envelope => ({ from: "phone", to: "laptop", message });

function withKey(message: SyncMessage, change: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(encodeMessage(envelope(message))), ...change });
}

function refusal(text: string): string {
  const decoded = decodeMessage(text);
  return decoded.ok ? "accepted" : decoded.error;
}

describe("the fingerprint of a roster on a message", () => {
  it.each(marked.map((message) => [message.kind, message] as const))("comes back on a %s as it was sent", (_kind, message) => {
    expect(decodeMessage(encodeMessage(envelope(message)))).toEqual({ ok: true, envelope: envelope(message) });
  });

  it.each(marked.map((message) => [message.kind, message] as const))("is written at the end of a %s, as one more key", (_kind, message) => {
    const keys = Object.keys(JSON.parse(encodeMessage(envelope(message))) as object);
    expect(keys.at(-1)).toBe("rosterDigest");
    expect(JSON.parse(encodeMessage(envelope(message))).rosterDigest).toBe(MARK);
  });

  it("is left off a message from a device that has no roster, which is then the text it always was", () => {
    const hello = { kind: "hello", digest: DIGEST } as const;
    expect(encodeMessage(envelope(hello))).toBe(
      `{"format":"converge-sync","version":1,"from":"phone","to":"laptop","kind":"hello","digest":"${DIGEST}"}`,
    );
    expect(decodeMessage(encodeMessage(envelope(hello)))).toEqual({ ok: true, envelope: envelope(hello) });
    for (const message of marked) {
      const { rosterDigest: _mark, ...bare } = message as SyncMessage & { rosterDigest?: string };
      expect(encodeMessage(envelope(bare as SyncMessage))).not.toContain("rosterDigest");
    }
  });

  it.each(marked.map((message) => [message.kind, message] as const))("is refused on a %s unless it is 14 hex digits", (_kind, message) => {
    const bad = "rosterDigest must be 14 hex digits";
    expect(refusal(withKey(message, { rosterDigest: "0123456789ABCD" }))).toBe(bad);
    expect(refusal(withKey(message, { rosterDigest: "0123456789abc" }))).toBe(bad);
    expect(refusal(withKey(message, { rosterDigest: "0123456789abcde" }))).toBe(bad);
    expect(refusal(withKey(message, { rosterDigest: 12345678901234 }))).toBe(bad);
    expect(refusal(withKey(message, { rosterDigest: null }))).toBe(bad);
    expect(refusal(withKey(message, { rosterDigest: MARK }))).toBe("accepted");
  });

  it("is refused on a message that has no use for it: a refusal, or a roster", () => {
    const refused: SyncMessage = { kind: "refused", aheadBy: 10, limit: 5 };
    const roster: SyncMessage = { kind: "roster", roster: new Set(["phone"]), reply: false };
    expect(refusal(withKey(refused, { rosterDigest: MARK }))).toBe("unexpected rosterDigest");
    expect(refusal(withKey(roster, { rosterDigest: MARK }))).toBe("unexpected rosterDigest");
  });

  it("is judged after the rest of the message, so a bad message is refused for what is wrong with it first", () => {
    expect(refusal(withKey(marked[0]!, { digest: "nope", rosterDigest: "also nope" }))).toBe("digest must be 14 hex digits");
  });

  it("does not change what a message with some other key is refused for", () => {
    expect(refusal(withKey(marked[0]!, { tags: [] }))).toBe("unexpected tags");
  });
});
