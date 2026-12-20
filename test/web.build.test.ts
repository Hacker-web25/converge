import { readFileSync } from "node:fs";
import { build, type BuildOptions } from "esbuild";
import { JSDOM } from "jsdom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);
const html = readFileSync(new URL("web/index.html", root), "utf8");
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { scripts: Record<string, string> };

let code = "";
let minified = "";

beforeAll(async () => {
  const options: BuildOptions = {
    entryPoints: [new URL("src/web/main.ts", root).pathname],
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

/** The page as a browser would open it, with the bundle run on it. */
function open(): JSDOM {
  const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
  windows.push(dom);
  dom.window.eval(code);
  return dom;
}

describe("the bundle", () => {
  it("builds from the page's entry point for a browser, so a stray Node import would fail the build", () => {
    expect(code.length).toBeGreaterThan(10_000);
  });

  it("does not contain the file store, or anything that asks for Node", () => {
    expect(code).not.toMatch(/FileStore|file-store/);
    expect(code).not.toMatch(/require\(|["'`]node:|\bprocess\.(?:env|cwd|argv)/);
  });

  it("stays small", () => {
    expect(minified.length).toBeLessThan(50_000);
  });

  it("is the file the page loads, and the file the build script writes", () => {
    expect(html).toContain('src="dist/app.js"');
    expect(pkg.scripts.build).toContain("--outfile=web/dist/app.js");
    expect(pkg.scripts.build).toContain("--format=iife"); // so the page also works from a file:// address
  });

  it("loads the stylesheet that is there", () => {
    expect(html).toContain('href="style.css"');
    expect(readFileSync(new URL("web/style.css", root), "utf8").length).toBeGreaterThan(0);
  });
});

describe("the page, as a browser runs it", () => {
  it("shows two devices", () => {
    const { document } = open().window;
    expect([...document.querySelectorAll(".device h2")].map((e) => e.textContent)).toEqual(["Phone", "Laptop"]);
  });

  it("saves to the browser's localStorage, and a reload brings it back", () => {
    const first = open();
    const form = first.window.document.querySelector<HTMLFormElement>("[data-device=phone] form.add")!;
    form.querySelector("input")!.value = "milk";
    form.dispatchEvent(new first.window.Event("submit", { bubbles: true, cancelable: true }));
    const saved = [...Array(first.window.localStorage.length).keys()].map((i) => first.window.localStorage.key(i));
    expect(saved.sort()).toEqual(["converge:phone:0", "converge:phone:1"]);

    // A reload: a new page over the same storage.
    const second = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
    windows.push(second);
    for (const key of saved) second.window.localStorage.setItem(key!, first.window.localStorage.getItem(key!)!);
    second.window.eval(code);
    const texts = [...second.window.document.querySelectorAll<HTMLInputElement>("[data-device=phone] .items .text")];
    expect(texts.map((input) => input.value)).toEqual(["milk"]);
  });

  it("has no notice about storage when the browser allows it", () => {
    expect(open().window.document.querySelector("#app .notice")).toBeNull();
  });
});
