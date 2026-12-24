import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const srcDir = new URL("../src/", import.meta.url);
const webDir = new URL("../src/web/", import.meta.url);

/** The only files that may touch the page. Everything else is logic and runs anywhere. */
const PAGE_FILES = new Set(["dom.ts", "render.ts", "app.ts", "main.ts", "tabpage.ts", "tabs-main.ts", "relaypanel.ts"]);

const coreFiles = readdirSync(srcDir)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name, url: new URL(name, srcDir) }));
const webFiles = readdirSync(webDir)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name: `web/${name}`, url: new URL(name, webDir), page: PAGE_FILES.has(name) }));

const PAGE_API = /\b(document|window|navigator|localStorage|sessionStorage|HTMLElement|HTMLInputElement|Element|Node|Event|MouseEvent|KeyboardEvent|setInterval|clearInterval|requestAnimationFrame)\b/;

/** Source with comments and string literals blanked out, so words in prose do not count. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, " ")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
}

describe("the page is kept out of the logic", () => {
  it("finds the source files", () => {
    expect(coreFiles.map((f) => f.name)).toContain("index.ts");
    expect(webFiles.map((f) => f.name)).toContain("web/playground.ts");
  });

  it("keeps the core free of anything a page provides", () => {
    for (const { name, url } of coreFiles) {
      expect(code(readFileSync(url, "utf8")), name).not.toMatch(PAGE_API);
    }
  });

  it("keeps the playground, keys and storage store free of anything a page provides", () => {
    for (const { name, url, page } of webFiles) {
      if (page) continue;
      expect(code(readFileSync(url, "utf8")), name).not.toMatch(PAGE_API);
    }
  });

  it("keeps Node's own modules out of the web layer", () => {
    for (const { name, url } of webFiles) {
      const text = readFileSync(url, "utf8");
      expect(text, name).not.toMatch(/from\s+["'](node:|fs["']|path["']|os["'])/);
      expect(text, name).not.toMatch(/\bprocess\.|\bBuffer\b|require\(/);
    }
  });

  it("does not let the main entry point reach into the page layer", () => {
    const index = readFileSync(new URL("index.ts", srcDir), "utf8");
    expect(index).not.toMatch(/web\//);
  });
});
