// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountRelayPanel, relayStatusMessage, type RelayPanelOptions } from "../src/web/relaypanel";
import type { RelayStatus } from "../src/web/relay-link";
import { mulberry32 } from "./helpers/prng";

afterEach(() => {
  document.body.replaceChildren();
});

function panel(over: Partial<RelayPanelOptions> = {}) {
  const parent = document.createElement("div");
  document.body.append(parent);
  let status: RelayStatus | undefined;
  const listeners = new Set<() => void>();
  const saved: unknown[] = [];
  const calls = { forget: 0, reload: 0 };
  const options: RelayPanelOptions = {
    settings: undefined,
    status: () => status,
    listenStatus: (handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    secure: false,
    random: mulberry32(5),
    save: (settings) => {
      saved.push(settings);
      return true;
    },
    forget: () => (calls.forget += 1),
    reload: () => (calls.reload += 1),
    ...over,
  };
  const mounted = mountRelayPanel(parent, options);
  return {
    parent,
    mounted,
    saved,
    calls,
    listeners,
    setStatus: (next: RelayStatus | undefined) => {
      status = next;
      for (const handler of [...listeners]) handler();
    },
    url: () => parent.querySelector<HTMLInputElement>('input[name="url"]')!,
    room: () => parent.querySelector<HTMLInputElement>('input[name="room"]')!,
    form: () => parent.querySelector<HTMLFormElement>("form")!,
    problem: () => parent.querySelector<HTMLElement>(".error")!,
    submit() {
      parent.querySelector<HTMLFormElement>("form")!.requestSubmit();
    },
  };
}

describe("relayStatusMessage", () => {
  it("says something different for each state", () => {
    const messages = (["connecting", "open", "waiting", "closed", undefined] as const).map(relayStatusMessage);
    expect(new Set(messages).size).toBe(4);
    expect(relayStatusMessage("closed")).toBe(relayStatusMessage(undefined));
    expect(relayStatusMessage("open")).toMatch(/Connected/);
    expect(relayStatusMessage("waiting")).toMatch(/cannot be reached/);
  });
});

describe("the panel for a tab with no relay", () => {
  it("shows a form with an address box and a room box that already holds a made-up name", () => {
    const p = panel();
    expect(p.parent.querySelector("h2")!.textContent).toBe("Share with other devices");
    expect(p.url().value).toBe("");
    expect(p.room().value).toMatch(/^room-[a-z0-9]{12}$/);
    expect(p.parent.querySelector("button[type=submit]")!.textContent).toBe("Connect");
    expect(p.problem().hidden).toBe(true);
    expect(p.parent.textContent).toMatch(/keep the room name to yourself/);
  });

  it("makes a different room name each time it is opened", () => {
    const random = mulberry32(5);
    const names = [panel({ random }), panel({ random })].map((p) => p.room().value);
    expect(names[0]).not.toBe(names[1]);
  });

  it("saves what was entered and loads the page again", () => {
    const p = panel();
    p.url().value = "  WSS://Relay.Example.com/  ";
    p.room().value = "family";
    p.submit();
    expect(p.saved).toEqual([{ url: "wss://relay.example.com", room: "family" }]);
    expect(p.calls.reload).toBe(1);
  });

  it("explains a wrong address and does not save or reload", () => {
    const p = panel();
    p.url().value = "https://relay.example.com";
    p.submit();
    expect(p.problem().hidden).toBe(false);
    expect(p.problem().textContent).toMatch(/wss:\/\//);
    expect(p.saved).toEqual([]);
    expect(p.calls.reload).toBe(0);
  });

  it("explains a wrong room, and an empty address first", () => {
    const p = panel();
    p.submit();
    expect(p.problem().textContent).toMatch(/Enter the relay's address/);
    p.url().value = "wss://relay.example.com";
    p.room().value = "has space";
    p.submit();
    expect(p.problem().textContent).toMatch(/1 to 64 letters/);
    expect(p.calls.reload).toBe(0);
  });

  it("clears the explanation once what is entered is right", () => {
    const p = panel();
    p.submit();
    expect(p.problem().hidden).toBe(false);
    p.url().value = "wss://relay.example.com";
    p.submit();
    expect(p.calls.reload).toBe(1);
  });

  it("on an https page, refuses a ws:// address and says why", () => {
    const p = panel({ secure: true });
    p.url().value = "ws://relay.example.com";
    p.submit();
    expect(p.problem().textContent).toMatch(/https/);
    p.url().value = "ws://localhost:8787";
    p.submit();
    expect(p.calls.reload).toBe(1);
  });

  it("says so when the browser will not save, and does not reload", () => {
    const p = panel({ save: () => false });
    p.url().value = "wss://relay.example.com";
    p.submit();
    expect(p.problem().textContent).toMatch(/not letting the page save/);
    expect(p.calls.reload).toBe(0);
  });

  it("puts nothing a person typed into the page as markup", () => {
    const p = panel();
    p.url().value = "<img src=x onerror=alert(1)>";
    p.submit();
    expect(p.parent.querySelector("img")).toBeNull();
  });
});

describe("the panel for a tab with a relay", () => {
  const settings = { url: "wss://relay.example.com", room: "family" };

  it("shows where it is connected, and the room to enter on the other devices", () => {
    const p = panel({ settings });
    expect(p.parent.querySelector("form")).toBeNull();
    expect(p.parent.querySelector(".relay-where")!.textContent).toBe("Relay wss://relay.example.com, room family.");
    expect(p.parent.querySelector("button")!.textContent).toBe("Disconnect");
  });

  it("follows the status of the connection, and marks it for the stylesheet", () => {
    const p = panel({ settings });
    const section = p.parent.querySelector<HTMLElement>(".relay")!;
    const status = p.parent.querySelector<HTMLElement>(".relay-status")!;
    expect(section.dataset.state).toBe("closed");
    for (const next of ["connecting", "open", "waiting"] as const) {
      p.setStatus(next);
      expect(section.dataset.state).toBe(next);
      expect(status.textContent).toBe(relayStatusMessage(next));
    }
  });

  it("does not let the browser submit the form to the page itself", () => {
    const p = panel();
    const event = new Event("submit", { cancelable: true, bubbles: true });
    p.form().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("forgets the relay and loads the page again when disconnect is pressed", () => {
    const p = panel({ settings });
    p.parent.querySelector<HTMLButtonElement>("[data-action=relay-disconnect]")!.click();
    expect(p.calls).toEqual({ forget: 1, reload: 1 });
  });

  it("stops following the status, and leaves the page, when unmounted", () => {
    const p = panel({ settings });
    expect(p.listeners.size).toBe(1);
    p.mounted.unmount();
    expect(p.listeners.size).toBe(0);
    expect(p.parent.querySelector(".relay")).toBeNull();
    const spy = vi.fn();
    p.setStatus("open");
    expect(spy).not.toHaveBeenCalled();
  });

  it("also leaves the page when the form was showing", () => {
    const p = panel();
    p.mounted.unmount();
    expect(p.parent.querySelector(".relay")).toBeNull();
  });
});
