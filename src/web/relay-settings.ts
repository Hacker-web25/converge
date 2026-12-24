import type { StorageLike } from "./storage-store";

/** Where the page remembers which relay and room it uses. It is not a key that any device's copies use. */
export const RELAY_KEY = "converge-relay";

/** Which relay a tab talks to, and in which room. */
export interface RelaySettings {
  /** The relay's address without a path, such as `wss://relay.example.com` or `ws://localhost:8787`. */
  readonly url: string;
  /** The name of the room. Everyone who knows it, and the relay's address, can read and change the list. */
  readonly room: string;
}

/** Either what was asked for, in the form the page uses, or what to tell the person is wrong. */
export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

const ROOM_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Whether `name` may name a room. The relay applies the same rule, written separately because
 * the page must not load the server's code; a test checks that the two agree.
 */
export function isRoomName(name: string): boolean {
  return ROOM_NAME.test(name) && !/^\.+$/.test(name);
}

/** Room names are secrets in effect, so a made-up one has about 62 bits of chance in it. */
export function makeRoomName(random: () => number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let name = "room-";
  for (let index = 0; index < 12; index += 1) {
    const at = Math.floor(random() * alphabet.length);
    name += alphabet[Math.min(Math.max(at, 0), alphabet.length - 1)];
  }
  return name;
}

/** Check a room name typed by a person. */
export function parseRoom(text: string): Checked<string> {
  const room = text.trim();
  if (room === "") return { ok: false, message: "Choose a room name. Everyone who should share the list uses the same one." };
  if (!isRoomName(room)) {
    return { ok: false, message: "A room name has 1 to 64 letters, digits, dots, dashes or underscores, and no spaces." };
  }
  return { ok: true, value: room };
}

const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Check a relay address typed by a person, and write it the way the page uses it: the scheme,
 * host and port, with no path. Only `ws://` and `wss://` addresses are taken, with no sign-in
 * details, path, query or fragment. A page opened over https can only reach a relay over `wss://`,
 * except one on the same machine; pass `secure: true` for such a page, and the mistake is
 * explained here and not left to a connection that fails with no reason given.
 */
export function parseRelayUrl(text: string, options: { readonly secure?: boolean } = {}): Checked<string> {
  const typed = text.trim();
  if (typed === "") return { ok: false, message: "Enter the relay's address, such as wss://relay.example.com." };
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return { ok: false, message: "That is not an address. It should look like wss://relay.example.com." };
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    return { ok: false, message: "The address should start with wss:// (or ws:// for a relay on your own network)." };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, message: "Leave the user name and password out of the address." };
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    return { ok: false, message: "Give only the relay's address. The room is chosen separately." };
  }
  if (options.secure && url.protocol === "ws:" && !LOCAL_HOSTS.has(url.hostname)) {
    return { ok: false, message: "This page is on https, so it can only reach a relay over wss://." };
  }
  return { ok: true, value: `${url.protocol}//${url.host}` };
}

/** The address a link connects to. */
export function relayAddress(settings: RelaySettings): string {
  return `${settings.url}/room/${settings.room}`;
}

/** Save the settings. Says whether it could: some browsers refuse every write. */
export function saveRelaySettings(storage: StorageLike, settings: RelaySettings): boolean {
  try {
    storage.setItem(RELAY_KEY, JSON.stringify({ url: settings.url, room: settings.room }));
    return true;
  } catch {
    return false;
  }
}

/** Forget the settings. */
export function forgetRelaySettings(storage: StorageLike): void {
  try {
    storage.removeItem(RELAY_KEY);
  } catch {
    // nothing was saved that could be removed
  }
}

/**
 * The settings saved last time, or `undefined` if there are none or what is saved is not
 * something this page wrote. What is read is checked again, as a typed address is, because
 * storage can be changed by anything on the site and by older versions of the page.
 */
export function loadRelaySettings(storage: StorageLike, options: { readonly secure?: boolean } = {}): RelaySettings | undefined {
  let text: string | null;
  try {
    text = storage.getItem(RELAY_KEY);
  } catch {
    return undefined;
  }
  if (text === null) return undefined;
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof saved !== "object" || saved === null) return undefined;
  const { url, room } = saved as { url?: unknown; room?: unknown };
  if (typeof url !== "string" || typeof room !== "string") return undefined;
  const checkedUrl = parseRelayUrl(url, options);
  const checkedRoom = parseRoom(room);
  if (!checkedUrl.ok || !checkedRoom.ok || checkedUrl.value !== url || checkedRoom.value !== room) return undefined;
  return { url, room };
}
