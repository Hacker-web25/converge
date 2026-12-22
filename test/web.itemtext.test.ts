import { describe, expect, it } from "vitest";
import { MAX_TEXT_LENGTH, checkItemText, lengthOf, tooLongMessage } from "../src/web/itemtext";
import { MAX_TEXT_LENGTH as FROM_PLAYGROUND } from "../src/web/playground";
import { readFileSync } from "node:fs";

describe("checkItemText", () => {
  it("takes the spaces off both ends and keeps the rest as it is", () => {
    expect(checkItemText("  milk and  eggs \n")).toEqual({ ok: true, text: "milk and  eggs" });
  });

  it("refuses an empty text and one that is only spaces", () => {
    for (const typed of ["", "   ", "\t\n"]) {
      const check = checkItemText(typed);
      expect(check.ok).toBe(false);
      if (!check.ok) expect(check.problem).toBe("empty");
    }
  });

  it("allows exactly the longest text and refuses one more", () => {
    expect(checkItemText("x".repeat(MAX_TEXT_LENGTH)).ok).toBe(true);
    const check = checkItemText("x".repeat(MAX_TEXT_LENGTH + 1));
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.problem).toBe("too-long");
      expect(check.message).toBe(tooLongMessage(MAX_TEXT_LENGTH + 1));
    }
  });

  it("counts characters as a person does, so an emoji is one", () => {
    expect(lengthOf("🥛".repeat(3))).toBe(3);
    expect(checkItemText("🥛".repeat(MAX_TEXT_LENGTH)).ok).toBe(true);
    expect(checkItemText("🥛".repeat(MAX_TEXT_LENGTH + 1)).ok).toBe(false);
  });

  it("measures the text after trimming, not before", () => {
    expect(checkItemText(` ${"x".repeat(MAX_TEXT_LENGTH)} `).ok).toBe(true);
  });

  it("says how long the text was and how long it may be", () => {
    const message = tooLongMessage(250);
    expect(message).toContain("250");
    expect(message).toContain(String(MAX_TEXT_LENGTH));
  });

  it("is the same limit the demo page uses", () => {
    expect(FROM_PLAYGROUND).toBe(MAX_TEXT_LENGTH);
  });
});

describe("the module", () => {
  it("does not touch the page", () => {
    const code = readFileSync(new URL("../src/web/itemtext.ts", import.meta.url), "utf8");
    expect(code).not.toMatch(/\b(document|window|localStorage|process)\b/);
  });
});
