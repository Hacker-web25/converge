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

/** How many rooms a relay keeps and how many may be in one. */
export interface RoomLimits {
  /** Most rooms at once. A room goes away when its last member leaves. Default 1000. */
  readonly maxRooms?: number;
  /** Most members in one room. Default 50. */
  readonly maxPerRoom?: number;
}

/** What happened to a request to join a room. */
export type JoinResult = "joined" | "already-there" | "room-full" | "too-many-rooms";

/**
 * The rooms of a relay and who is in each. A member is whatever the relay sends to (a
 * connection); the registry only keeps them, compares them by identity, and never looks inside.
 *
 * A room exists while someone is in it, so no one has to clean up after the last member leaves,
 * and a name that nobody uses costs nothing.
 */
export class Rooms<Member> {
  private readonly rooms = new Map<string, Set<Member>>();
  private readonly maxRooms: number;
  private readonly maxPerRoom: number;

  constructor(limits: RoomLimits = {}) {
    this.maxRooms = limits.maxRooms ?? 1000;
    this.maxPerRoom = limits.maxPerRoom ?? 50;
  }

  join(room: string, member: Member): JoinResult {
    const members = this.rooms.get(room);
    if (members === undefined) {
      if (this.rooms.size >= this.maxRooms) return "too-many-rooms";
      this.rooms.set(room, new Set([member]));
      return "joined";
    }
    if (members.has(member)) return "already-there";
    if (members.size >= this.maxPerRoom) return "room-full";
    members.add(member);
    return "joined";
  }

  /** Take a member out of a room. Does nothing if it was not there. An emptied room is dropped. */
  leave(room: string, member: Member): void {
    const members = this.rooms.get(room);
    if (members === undefined) return;
    members.delete(member);
    if (members.size === 0) this.rooms.delete(room);
  }

  /** Everyone in the room except `member`, as a copy that stays the same if people come and go while it is used. */
  others(room: string, member: Member): Member[] {
    const members = this.rooms.get(room);
    return members === undefined ? [] : [...members].filter((other) => other !== member);
  }

  /** How many are in the room. */
  size(room: string): number {
    return this.rooms.get(room)?.size ?? 0;
  }

  /** How many rooms have someone in them. */
  get roomCount(): number {
    return this.rooms.size;
  }

  /** How many members there are in all rooms. */
  get memberCount(): number {
    let total = 0;
    for (const members of this.rooms.values()) total += members.size;
    return total;
  }
}
