import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const srcDir = new URL("../src/", import.meta.url);
const sources = readdirSync(srcDir).filter((name) => name.endsWith(".ts"));

describe("the package can be used outside Node", () => {
  it("finds the source files", () => {
    expect(sources).toContain("index.ts");
    expect(sources).toContain("file-store.ts");
  });

  it("keeps Node's own modules inside file-store.ts", () => {
    for (const name of sources) {
      if (name === "file-store.ts") continue;
      const text = readFileSync(new URL(name, srcDir), "utf8");
      expect(text, name).not.toMatch(/from\s+["'](node:|fs["']|path["']|os["'])/);
      expect(text, name).not.toMatch(/\bprocess\.|\bBuffer\b|require\(/);
    }
  });

  it("does not export the file store from the main entry point", () => {
    const index = readFileSync(new URL("index.ts", srcDir), "utf8");
    expect(index).not.toMatch(/file-store/);
  });
});
