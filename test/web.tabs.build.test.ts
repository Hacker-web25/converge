import { readFileSync } from "node:fs";
import { build, type BuildOptions } from "esbuild";
import { JSDOM } from "jsdom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);
const html = readFileSync(new URL("web/tabs.html", root), "utf8");
const demo = readFileSync(new URL("web/index.html", root), "utf8");
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { scripts: Record<string, string> };

let code = "";
let minified = "";

beforeAll(async () => {
  const options: BuildOptions = {
    entryPoints: [new URL("src/web/tabs-main.ts", root).pathname],
    bundle: true,
    format: "iife",
    target: "es2022",
    write: false,
    logLevel: "silent",
  };
  code = (await build(options)).outputFiles![0]!.text;
  minified = (await build({ ...options, minify: true })).outputFiles![0]!.text;
});

const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

/** The page as a browser opens it, with the bundle run on it. jsdom has no locks and no channels, as an old browser has not. */
async function open(storage?: [string, string][]): Promise<JSDOM> {
  const dom = new JSDOM(html, { url: "http://localhost/tabs.html", runScripts: "outside-only" });
  windows.push(dom);
  for (const [key, value] of storage ?? []) dom.window.localStorage.setItem(key, value);
  dom.window.eval(code);
  await new Promise((resolve) => setTimeout(resolve, 20));
  return dom;
}

describe("the tab bundle", () => {
  it("builds from the tab page's entry point for a browser", () => {
    expect(code.length).toBeGreaterThan(10_000);
  });

  it("does not ask for Node, and does not carry the file store", () => {
    expect(code).not.toMatch(/FileStore|file-store/);
    expect(code).not.toMatch(/require\(|["'`]node:|\bprocess\.(?:env|cwd|argv)/);
  });

  it("stays small", () => {
    expect(minified.length).toBeLessThan(50_000);
  });

  it("is the file the tab page loads, and the file the build script writes", () => {
    expect(html).toContain('src="dist/tabs.js"');
    expect(html).not.toContain("dist/app.js");
    expect(pkg.scripts.build).toContain("--outfile=web/dist/tabs.js");
    expect(pkg.scripts.build).toContain("src/web/tabs-main.ts");
    expect(pkg.scripts.dev).toContain("tabs=src/web/tabs-main.ts");
  });

  it("keeps the demo's page and bundle as they were", () => {
    expect(demo).toContain('src="dist/app.js"');
    expect(pkg.scripts.build).toContain("--outfile=web/dist/app.js");
  });

  it("loads the stylesheet that is there, and has a title of its own", () => {
    expect(html).toContain('href="style.css"');
    expect(html).toContain("<title>converge: one list, every tab</title>");
  });
});

describe("the two pages", () => {
  const css = readFileSync(new URL("web/style.css", root), "utf8");

  it("link to each other", () => {
    expect(html).toContain('href="index.html"');
    expect(demo).toContain('href="tabs.html"');
  });

  it("keep their links outside the part of the page the script draws", () => {
    for (const page of [html, demo]) {
      const app = page.indexOf('<div id="app"></div>');
      expect(app).toBeGreaterThan(-1);
      expect(page.indexOf('class="elsewhere"')).toBeGreaterThan(app);
    }
  });

  it("have a style for each class the tab page puts on the screen", () => {
    for (const name of ["tab-device", "tab-id", "tab-count", "tab-app", "elsewhere", "name"]) {
      expect(css, name).toContain(`.${name}`);
    }
  });
});

describe("the tab page, as a browser runs it", () => {
  it("shows a tab with a name and an empty list", async () => {
    const { document } = (await open()).window;
    expect(document.querySelector(".name")!.textContent).toMatch(/^tab-[a-z0-9]{6}$/);
    expect(document.querySelectorAll(".items > li")).toHaveLength(0);
  });

  it("says that it cannot share between tabs where the browser has no channels", async () => {
    const { document } = (await open()).window;
    expect(document.querySelector("#app .notice")!.textContent).toContain("cannot share between tabs");
  });

  it("saves to the browser's localStorage under the tab's name, apart from the demo's keys", async () => {
    const first = await open();
    const form = first.window.document.querySelector<HTMLFormElement>("form.add")!;
    form.querySelector("input")!.value = "milk";
    form.dispatchEvent(new first.window.Event("submit", { bubbles: true, cancelable: true }));
    const name = first.window.document.querySelector(".name")!.textContent;
    const saved: [string, string][] = [...Array(first.window.localStorage.length).keys()].map((i) => {
      const key = first.window.localStorage.key(i)!;
      return [key, first.window.localStorage.getItem(key)!];
    });
    expect(saved.map(([key]) => key).sort()).toEqual([`converge-tabs:${name}:0`, `converge-tabs:${name}:1`]);
    expect(saved.every(([key]) => !key.startsWith("converge:"))).toBe(true); // the demo's keys are not touched
  });
});
