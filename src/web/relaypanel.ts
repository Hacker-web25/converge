import { h, setAttr, setText } from "./dom";
import { makeRoomName, parseRelayUrl, parseRoom, type RelaySettings } from "./relay-settings";
import type { RelayStatus } from "./relay-link";

/** What the page says about where the connection to the relay stands. */
export function relayStatusMessage(status: RelayStatus | undefined): string {
  switch (status) {
    case "open":
      return "Connected. Changes made on the other devices in this room reach this list.";
    case "connecting":
      return "Connecting to the relay.";
    case "waiting":
      return "The relay cannot be reached. Trying again. This list still works, and catches up once it is back.";
    default:
      return "Not connected.";
  }
}

/** What the panel needs from the page around it. Each is a function, so a test can stand in for it. */
export interface RelayPanelOptions {
  /** The relay and room this tab was opened with, or `undefined` if it was opened without one. */
  readonly settings: RelaySettings | undefined;
  /** Where the connection stands now, if this tab has one. */
  readonly status: () => RelayStatus | undefined;
  /** Call `handler` whenever `status` changes. Returns a function that stops it. */
  readonly listenStatus: (handler: () => void) => () => void;
  /** Whether the page is on https, which decides whether a ws:// address can be used. */
  readonly secure: boolean;
  /** Where a made-up room name comes from. */
  readonly random: () => number;
  /** Remember the settings. Says whether it could. */
  readonly save: (settings: RelaySettings) => boolean;
  /** Forget the settings. */
  readonly forget: () => void;
  /** Load the page again, which is how a tab takes on or drops a relay. */
  readonly reload: () => void;
}

const EXPLANATION =
  "Devices that use the same relay and room share one list. Anyone who knows both can read and change it, so keep the room name to yourself.";

/**
 * Put the panel for sharing with other devices inside `parent`.
 *
 * A tab takes its relay from what was saved when it opened, so connecting or disconnecting saves
 * the choice and loads the page again: the tab keeps its name and its list through that, and
 * simply opens on the new channel. Other tabs of the same browser that are already open take on
 * the relay when they are loaded again.
 */
export function mountRelayPanel(parent: HTMLElement, options: RelayPanelOptions): { unmount(): void } {
  const heading = h("h2", {}, "Share with other devices");
  const section = h("section", { class: "relay", "aria-label": "Share with other devices" }, heading);
  parent.append(section);
  let stopStatus: (() => void) | undefined;

  if (options.settings === undefined) {
    const url = h("input", {
      type: "text",
      name: "url",
      placeholder: "wss://relay.example.com",
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Relay address",
    });
    const room = h("input", {
      type: "text",
      name: "room",
      value: makeRoomName(options.random),
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Room name",
    });
    const problem = h("p", { class: "error", role: "alert", hidden: true });
    const form = h(
      "form",
      { class: "relay-form", "data-action": "relay-connect" },
      h("label", {}, "Relay address ", url),
      h("label", {}, "Room ", room),
      h("button", { type: "submit" }, "Connect"),
      problem,
    );
    section.append(h("p", { class: "relay-note" }, EXPLANATION), form);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const address = parseRelayUrl(url.value, { secure: options.secure });
      const name = parseRoom(room.value);
      const wrong = !address.ok ? address.message : !name.ok ? name.message : undefined;
      if (wrong !== undefined || !address.ok || !name.ok) {
        setAttr(problem, "hidden", false);
        setText(problem, wrong ?? "");
        return;
      }
      if (!options.save({ url: address.value, room: name.value })) {
        setAttr(problem, "hidden", false);
        setText(problem, "This browser is not letting the page save anything, so the relay cannot be used.");
        return;
      }
      options.reload();
    });
  } else {
    const status = h("p", { class: "relay-status", role: "status" });
    const disconnect = h("button", { type: "button", "data-action": "relay-disconnect" }, "Disconnect");
    section.append(
      status,
      h("p", { class: "relay-where" }, "Relay ", h("code", {}, options.settings.url), ", room ", h("code", {}, options.settings.room), "."),
      h("p", { class: "relay-note" }, EXPLANATION),
      disconnect,
    );
    const draw = (): void => {
      const now = options.status();
      setAttr(section, "data-state", now ?? "closed");
      setText(status, relayStatusMessage(now));
    };
    draw();
    stopStatus = options.listenStatus(draw);
    disconnect.addEventListener("click", () => {
      options.forget();
      options.reload();
    });
  }

  return {
    unmount() {
      stopStatus?.();
      section.remove();
    },
  };
}
