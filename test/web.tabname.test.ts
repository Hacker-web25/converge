import { describe, expect, it } from "vitest";
import { isTabName, makeTabName, TAB_PREFIX } from "../src/web/tabname";
import { decodeMessage, encodeMessage } from "../src/web/wire";
import { mulberry32 } from "./helpers/prng";

describe("making a tab name", () => {
  it("begins with the prefix and has six letters or digits after it", () => {
    const name = makeTabName(mulberry32(1));
    expect(name.startsWith(TAB_PREFIX)).toBe(true);
    expect(name).toMatch(/^tab-[a-z0-9]{6}$/);
  });

  it("gives the same name for the same random numbers, and others for others", () => {
    expect(makeTabName(mulberry32(7))).toBe(makeTabName(mulberry32(7)));
    const names = new Set(Array.from({ length: 200 }, (_, seed) => makeTabName(mulberry32(seed))));
    expect(names.size).toBe(200);
  });

  it("uses the whole alphabet: 0 gives the first character and just under 1 the last", () => {
    expect(makeTabName(() => 0)).toBe("tab-aaaaaa");
    expect(makeTabName(() => 0.999999)).toBe("tab-999999");
  });

  it("reaches every letter and digit", () => {
    const random = mulberry32(3);
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) for (const char of makeTabName(random).slice(TAB_PREFIX.length)) seen.add(char);
    expect(seen.size).toBe(36);
  });

  it("stays a valid name even when the generator strays outside 0 to 1", () => {
    for (const value of [1, 1.5, 100, -0.5, -3]) expect(isTabName(makeTabName(() => value)), String(value)).toBe(true);
  });

  it("always makes a name that isTabName accepts", () => {
    const random = mulberry32(99);
    for (let i = 0; i < 1000; i++) expect(isTabName(makeTabName(random))).toBe(true);
  });

  it("makes names the wire format carries", () => {
    const name = makeTabName(mulberry32(5));
    const text = encodeMessage({ from: name, to: "*", message: { kind: "hello", digest: "0123456789abcd" } });
    const decoded = decodeMessage(text);
    expect(decoded.ok && decoded.envelope.from).toBe(name);
  });
});

describe("telling whether text is a tab name", () => {
  it("accepts a name that has the right shape", () => {
    expect(isTabName("tab-abc123")).toBe(true);
    expect(isTabName("tab-000000")).toBe(true);
    expect(isTabName("tab-zzzzzz")).toBe(true);
  });

  it("refuses anything else", () => {
    for (const text of [
      "",
      "tab-",
      "tab-abcde", // one short
      "tab-abcdefg", // one long
      "tab-ABCDEF", // upper case
      "tab-abc12!",
      "tab_abc123",
      "tab-abc 12",
      " tab-abc123",
      "tab-abc123 ",
      "tab-abc123\n",
      "xtab-abc123",
      "phone",
      "laptop",
      "*",
    ]) {
      expect(isTabName(text), JSON.stringify(text)).toBe(false);
    }
  });

  it("refuses what is not text", () => {
    for (const value of [undefined, null, 0, 123456, {}, [], ["tab-abc123"], true]) expect(isTabName(value)).toBe(false);
  });
});
