// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "../src/web/app";
import { addOnPage, closePagesAndCheck, listed, page, track } from "./helpers/page";
import { playground } from "./helpers/playground";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  closePagesAndCheck();
  vi.useRealTimers();
});

describe("the page, over time", () => {
  it("lets a change on one device reach the other while the page is open", () => {
    const { root } = page();
    addOnPage(root, "phone", "milk");
    expect(listed(root, "laptop")).toEqual([]);
    vi.advanceTimersByTime(5_000);
    expect(listed(root, "laptop")).toEqual(["milk"]);
  });

  it("moves the devices' time on by as much as the page's", () => {
    const { app } = page();
    vi.advanceTimersByTime(2_000);
    app.add("phone", "milk");
    expect(app.view().log[0]!.time).toBe(2_000);
  });

  it("says syncing, then in sync, without anyone touching the page", () => {
    const { root } = page();
    const status = () => root.querySelector<HTMLElement>(".sync")!.dataset.state;
    addOnPage(root, "phone", "milk");
    expect(status()).toBe("syncing");
    vi.advanceTimersByTime(5_000);
    expect(status()).toBe("in-sync");
    expect(root.querySelector(".log li span")!.textContent).toBe("phone and laptop agree again");
  });

  it("shows a message that arrives while someone is typing, without losing what they typed", () => {
    const { root, app } = page();
    addOnPage(root, "laptop", "milk");
    vi.advanceTimersByTime(5_000);
    const input = root.querySelector<HTMLElement>("[data-device=laptop] .items .text") as HTMLInputElement;
    input.focus();
    input.value = "milk and bread";
    app.setText("phone", app.view().devices[0]!.items[0]!.id, "oat milk");
    vi.advanceTimersByTime(5_000);
    expect(listed(root, "phone")).toEqual(["oat milk"]);
    expect(input.value).toBe("milk and bread");
  });

  it("ticks at the interval it is given", () => {
    const made = playground();
    const root = document.createElement("div");
    document.body.append(root);
    const advance = vi.spyOn(made.app, "advance");
    track(mount(root, made.app, { tickMs: 250 }));
    vi.advanceTimersByTime(1_000);
    expect(advance).toHaveBeenCalledTimes(4);
    expect(advance).toHaveBeenCalledWith(250);
  });

  it("ticks every 100 ms by default", () => {
    const made = playground();
    const root = document.createElement("div");
    document.body.append(root);
    const advance = vi.spyOn(made.app, "advance");
    track(mount(root, made.app));
    vi.advanceTimersByTime(1_000);
    expect(advance).toHaveBeenCalledTimes(10);
    expect(advance).toHaveBeenCalledWith(100);
  });

  it("stops ticking when it is taken down", () => {
    const made = playground();
    const root = document.createElement("div");
    document.body.append(root);
    const advance = vi.spyOn(made.app, "advance");
    const mounted = track(mount(root, made.app));
    vi.advanceTimersByTime(300);
    mounted.unmount();
    advance.mockClear();
    vi.advanceTimersByTime(5_000);
    expect(advance).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps its timer to one, however often it is drawn", () => {
    const { mounted } = page();
    mounted.refresh();
    mounted.refresh();
    expect(vi.getTimerCount()).toBe(1);
  });
});
