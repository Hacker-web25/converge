import { describe, expect, it } from "vitest";
import { MAX_NOTICE_TAGS } from "../src/peer";
import { EVERYONE, decodeMessage, encodeMessage, type Envelope } from "../src/web/wire";

const sent: Envelope = {
  from: "laptop",
  to: "phone",
  message: { kind: "cleared", tags: ["1000:10:phone", "1000:3:phone", "2000:0:tablet"] },
};

function field(change: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(encodeMessage(sent)), ...change });
}

function refusal(text: string): string {
  const decoded = decodeMessage(text);
  return decoded.ok ? "accepted" : decoded.error;
}

describe("a notice that removals were forgotten, on the wire", () => {
  it("comes back as it was sent", () => {
    expect(decodeMessage(encodeMessage(sent))).toEqual({ ok: true, envelope: sent });
  });

  it("is text with the format, version and kind on it, and always the same text", () => {
    expect(encodeMessage(sent)).toBe(
      '{"format":"converge-sync","version":1,"from":"laptop","to":"phone","kind":"cleared","tags":["1000:10:phone","1000:3:phone","2000:0:tablet"]}',
    );
    expect(encodeMessage({ ...sent })).toBe(encodeMessage(sent));
  });

  it("can name one tag, and can be addressed to everyone", () => {
    const one: Envelope = { from: "a", to: EVERYONE, message: { kind: "cleared", tags: ["1:0:a"] } };
    expect(decodeMessage(encodeMessage(one))).toEqual({ ok: true, envelope: one });
  });

  it("can name a tag whose device name has colons in it", () => {
    const odd: Envelope = { from: "a", to: "b", message: { kind: "cleared", tags: ["5:7:tab:one:two"] } };
    expect(decodeMessage(encodeMessage(odd))).toEqual({ ok: true, envelope: odd });
  });

  it("is refused without tags, or with a key it does not have", () => {
    const { tags: _tags, ...noTags } = JSON.parse(encodeMessage(sent)) as Record<string, unknown>;
    expect(refusal(JSON.stringify(noTags))).toBe("tags is missing");
    expect(refusal(field({ reply: true }))).toBe("unexpected reply");
  });

  it("is refused when tags is not a list of at least one", () => {
    expect(refusal(field({ tags: "1000:3:phone" }))).toBe("tags must be a list of at least one tag");
    expect(refusal(field({ tags: null }))).toBe("tags must be a list of at least one tag");
    expect(refusal(field({ tags: [] }))).toBe("tags must be a list of at least one tag");
  });

  it(`is refused when it names more than ${MAX_NOTICE_TAGS} tags`, () => {
    const tags = Array.from({ length: MAX_NOTICE_TAGS + 1 }, (_, i) => `${1_000 + i}:0:a`);
    expect(refusal(field({ tags }))).toBe(`tags must name no more than ${MAX_NOTICE_TAGS}`);
    expect(refusal(field({ tags: tags.slice(0, MAX_NOTICE_TAGS) }))).toBe("accepted");
  });

  it("is refused when something in it is not a tag as this program writes them", () => {
    const message = "tags must be tags as this program writes them";
    expect(refusal(field({ tags: [3] }))).toBe(message);
    expect(refusal(field({ tags: ["milk"] }))).toBe(message);
    expect(refusal(field({ tags: ["01000:3:phone"] }))).toBe(message);
    expect(refusal(field({ tags: ["1000:03:phone"] }))).toBe(message);
    expect(refusal(field({ tags: ["9007199254740993:0:a"] }))).toBe(message);
    expect(refusal(field({ tags: [""] }))).toBe(message);
  });

  it("is refused when the tags are not in order or one is named twice, so one message has one text", () => {
    const message = "tags must be in order, each after the one before";
    expect(refusal(field({ tags: ["2000:0:tablet", "1000:3:phone"] }))).toBe(message);
    // The order is by character, as everywhere else in the format, so a tag with 10 comes before one with 3.
    expect(refusal(field({ tags: ["1000:3:phone", "1000:10:phone"] }))).toBe(message);
    expect(refusal(field({ tags: ["1000:3:phone", "1000:3:phone"] }))).toBe(message);
  });

  it("is refused from everyone, like every other message", () => {
    expect(refusal(JSON.stringify({ ...JSON.parse(encodeMessage(sent)), from: "*" }))).toBe("from must be a device");
  });
});
