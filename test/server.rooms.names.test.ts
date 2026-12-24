import { describe, expect, it } from "vitest";
import { MAX_ROOM_NAME, isRoomName, roomFromUrl } from "../src/server/rooms";

describe("isRoomName", () => {
  it("allows letters, digits, dots, dashes and underscores", () => {
    for (const name of ["home", "Home", "a", "list-2026", "my_list", "v1.2.3", "A.b-C_d9", "0"]) {
      expect(isRoomName(name), name).toBe(true);
    }
  });

  it("allows 64 characters and not 65", () => {
    expect(MAX_ROOM_NAME).toBe(64);
    expect(isRoomName("x".repeat(64))).toBe(true);
    expect(isRoomName("x".repeat(65))).toBe(false);
  });

  it("refuses an empty name", () => {
    expect(isRoomName("")).toBe(false);
  });

  it("refuses a name that is only dots, which a URL would read as a folder", () => {
    for (const name of [".", "..", "..."]) expect(isRoomName(name), name).toBe(false);
    expect(isRoomName(".hidden")).toBe(true);
    expect(isRoomName("a..b")).toBe(true);
  });

  it("refuses spaces, slashes, percent signs and anything outside ASCII letters", () => {
    for (const name of ["a b", "a/b", "../x", "a%20b", "a?b", "a#b", "é", "名前", "a\n", "a\0", "a:b", "*", "😀"]) {
      expect(isRoomName(name), JSON.stringify(name)).toBe(false);
    }
  });
});

describe("roomFromUrl", () => {
  it("reads the name from /room/<name>", () => {
    expect(roomFromUrl("/room/home")).toBe("home");
    expect(roomFromUrl("/room/List-2026_a.b")).toBe("List-2026_a.b");
  });

  it("ignores a query string and a fragment", () => {
    expect(roomFromUrl("/room/home?token=1")).toBe("home");
    expect(roomFromUrl("/room/home#top")).toBe("home");
    expect(roomFromUrl("/room/home?a=/room/other")).toBe("home");
  });

  it("gives nothing for any other path", () => {
    for (const url of ["/", "", "/room", "/room/", "/rooms/home", "/home", "room/home", "/x/room/home", "/ROOM/home"]) {
      expect(roomFromUrl(url), JSON.stringify(url)).toBeUndefined();
    }
  });

  it("gives nothing for a name that is not allowed, or for a path below the room", () => {
    for (const url of ["/room/a/b", "/room/a b", "/room/..", "/room/.", "/room/a%2fb", "/room/%2e%2e", `/room/${"x".repeat(65)}`]) {
      expect(roomFromUrl(url), url).toBeUndefined();
    }
  });

  it("gives nothing when there is no URL", () => {
    expect(roomFromUrl(undefined)).toBeUndefined();
  });
});
