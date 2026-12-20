// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { h, setAttr, setText } from "../src/web/dom";

describe("h", () => {
  it("makes an element of the given kind", () => {
    expect(h("section").tagName).toBe("SECTION");
  });

  it("sets attributes", () => {
    const el = h("a", { href: "#top", class: "link", tabindex: 3 });
    expect(el.getAttribute("href")).toBe("#top");
    expect(el.className).toBe("link");
    expect(el.getAttribute("tabindex")).toBe("3");
  });

  it("turns an attribute on with true, and leaves it off for false, null and undefined", () => {
    const el = h("button", { disabled: true, hidden: false, title: null, name: undefined });
    expect(el.hasAttribute("disabled")).toBe(true);
    expect(el.getAttribute("disabled")).toBe("");
    expect(el.hasAttribute("hidden")).toBe(false);
    expect(el.hasAttribute("title")).toBe(false);
    expect(el.hasAttribute("name")).toBe(false);
  });

  it("adds strings, numbers and elements as children, in order", () => {
    const el = h("p", {}, "one ", 2, " ", h("b", {}, "three"));
    expect(el.textContent).toBe("one 2 three");
    expect(el.children).toHaveLength(1);
  });

  it("skips false, null and undefined children, so a condition can decide", () => {
    const el = h("p", {}, "a", false, null, undefined, "b", 0 > 1 && h("i"));
    expect(el.textContent).toBe("ab");
    expect(el.children).toHaveLength(0);
  });

  it("keeps a zero", () => {
    expect(h("span", {}, 0).textContent).toBe("0");
  });

  it("makes text of a string, never markup", () => {
    const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const el = h("li", {}, evil);
    expect(el.textContent).toBe(evil);
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("script")).toBeNull();
  });

  it("refuses an attribute that runs code", () => {
    expect(() => h("button", { onclick: "alert(1)" })).toThrow(/listener/);
    expect(() => h("button", { onClick: "alert(1)" })).toThrow(/listener/);
    expect(() => h("img", { onerror: "alert(1)" })).toThrow(/listener/);
  });

  it("allows attributes that merely start with the letters 'on' later in the name", () => {
    expect(() => h("input", { autocomplete: "off", "aria-label": "x" })).not.toThrow();
  });
});

describe("setAttr", () => {
  it("adds, changes and removes an attribute", () => {
    const el = h("div");
    setAttr(el, "title", "a");
    expect(el.title).toBe("a");
    setAttr(el, "title", "b");
    expect(el.title).toBe("b");
    setAttr(el, "title", null);
    expect(el.hasAttribute("title")).toBe(false);
  });

  it("does not touch the page when nothing changes", () => {
    const el = h("div", { title: "a" });
    const set = vi.spyOn(el, "setAttribute");
    const remove = vi.spyOn(el, "removeAttribute");
    setAttr(el, "title", "a");
    setAttr(el, "hidden", false);
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("refuses an attribute that runs code, however it is written", () => {
    expect(() => setAttr(h("div"), "ONCLICK", "x")).toThrow();
  });
});

describe("setText", () => {
  it("changes what an element says", () => {
    const el = h("p", {}, "old");
    setText(el, "new");
    expect(el.textContent).toBe("new");
  });

  it("keeps the same text node when the text is the same", () => {
    const el = h("p", {}, "same");
    const node = el.firstChild;
    setText(el, "same");
    expect(el.firstChild).toBe(node);
  });
});
