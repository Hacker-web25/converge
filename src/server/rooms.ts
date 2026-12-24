/** The longest a room's name may be. */
export const MAX_ROOM_NAME = 64;

const ROOM_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * Whether `name` may name a room: 1 to 64 letters, digits, dots, dashes and underscores, and
 * not only dots, which a URL would read as "this folder" or "the folder above". Names are
 * compared exactly, so `Home` and `home` are two rooms.
 */
export function isRoomName(name: string): boolean {
  return name.length >= 1 && name.length <= MAX_ROOM_NAME && ROOM_NAME.test(name) && !/^\.+$/.test(name);
}

/**
 * The room a request asks for, from its URL: `/room/<name>`, with a query string ignored.
 * Returns `undefined` for any other path or a name `isRoomName` refuses. A name is taken as it
 * is written, never decoded, so `%2e%2e` is not a way to write `..`.
 */
export function roomFromUrl(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const path = url.split("?", 1)[0]!.split("#", 1)[0]!;
  const prefix = "/room/";
  if (!path.startsWith(prefix)) return undefined;
  const name = path.slice(prefix.length);
  return isRoomName(name) ? name : undefined;
}
