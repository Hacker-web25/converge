// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/web/main";
import type { StorageLike } from "../src/web/storage-store";
import { FakeStorage } from "./helpers/fake-storage";
import { addOnPage, listed } from "./helpers/page";

afterEach(() => {
  document.body.replaceChildren();
});

function rootElement(): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
}

const notice = (root: HTMLElement) => root.querySelector(".notice");

describe("starting the page", () => {
  it("puts the two devices on the page", () => {
    const root = rootElement();
    start(root, () => new FakeStorage());
    expect(root.querySelectorAll(".device")).toHaveLength(2);
    expect(notice(root)).toBeNull();
  });

  it("brings back what was saved the last time", () => {
    const storage = new FakeStorage();
    const first = rootElement();
    const mounted = start(first, () => storage);
    addOnPage(first, "phone", "milk");
    mounted.unmount();
    const second = rootElement();
    start(second, () => storage);
    expect(listed(second, "phone")).toEqual(["milk"]);
  });

  it("leaves nothing behind in the storage from checking that it works", () => {
    const storage = new FakeStorage();
    start(rootElement(), () => storage);
    expect([...storage.items.keys()]).toEqual([]);
  });

  it("runs without saving, and says so, if the browser has no storage", () => {
    const root = rootElement();
    start(root, () => undefined);
    expect(notice(root)?.textContent).toContain("not letting the page save");
    addOnPage(root, "phone", "milk");
    expect(listed(root, "phone")).toEqual(["milk"]);
  });

  it("runs without saving, and says so, if asking for the storage throws", () => {
    const root = rootElement();
    start(root, () => {
      throw new Error("SecurityError");
    });
    expect(notice(root)).not.toBeNull();
    expect(root.querySelectorAll(".device")).toHaveLength(2);
  });

  it("runs without saving, and says so, if the storage refuses writes", () => {
    const storage = new FakeStorage();
    storage.quota = 0;
    const root = rootElement();
    start(root, () => storage);
    expect(notice(root)).not.toBeNull();
    addOnPage(root, "phone", "milk");
    expect(listed(root, "phone")).toEqual(["milk"]); // in memory, so it works
    expect(storage.items.size).toBe(0);
  });

  it("runs without saving, and says so, if the saved lists cannot be read", () => {
    const readsFail: StorageLike = {
      getItem() {
        throw new Error("SecurityError: access denied");
      },
      setItem() {},
      removeItem() {},
    };
    const root = rootElement();
    start(root, () => readsFail);
    expect(notice(root)).not.toBeNull();
    addOnPage(root, "phone", "milk");
    expect(listed(root, "phone")).toEqual(["milk"]);
  });

  it("puts the notice above the demo", () => {
    const root = rootElement();
    start(root, () => undefined);
    expect(root.firstElementChild).toBe(notice(root));
  });

  it("can be taken down", () => {
    const root = rootElement();
    const mounted = start(root, () => new FakeStorage());
    mounted.unmount();
    expect(root.childElementCount).toBe(0);
  });
});
