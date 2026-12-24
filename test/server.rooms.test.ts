import { describe, expect, it } from "vitest";
import { Rooms } from "../src/server/rooms";

describe("Rooms", () => {
  it("starts with no rooms", () => {
    const rooms = new Rooms<string>();
    expect(rooms.roomCount).toBe(0);
    expect(rooms.memberCount).toBe(0);
    expect(rooms.size("home")).toBe(0);
    expect(rooms.others("home", "a")).toEqual([]);
  });

  it("makes a room when the first member joins, and counts members", () => {
    const rooms = new Rooms<string>();
    expect(rooms.join("home", "a")).toBe("joined");
    expect(rooms.join("home", "b")).toBe("joined");
    expect(rooms.join("work", "c")).toBe("joined");
    expect(rooms.size("home")).toBe(2);
    expect(rooms.size("work")).toBe(1);
    expect(rooms.roomCount).toBe(2);
    expect(rooms.memberCount).toBe(3);
  });

  it("lists the others, not the one asking, and only in that room", () => {
    const rooms = new Rooms<string>();
    for (const member of ["a", "b", "c"]) rooms.join("home", member);
    rooms.join("work", "d");
    expect(rooms.others("home", "a").sort()).toEqual(["b", "c"]);
    expect(rooms.others("home", "z").sort()).toEqual(["a", "b", "c"]);
    expect(rooms.others("work", "d")).toEqual([]);
  });

  it("gives a copy of the others, so leaving while sending to them is safe", () => {
    const rooms = new Rooms<string>();
    for (const member of ["a", "b", "c"]) rooms.join("home", member);
    const others = rooms.others("home", "a");
    rooms.leave("home", "b");
    expect(others.sort()).toEqual(["b", "c"]);
    expect(rooms.others("home", "a")).toEqual(["c"]);
  });

  it("does not let the same member join a room twice, but lets it be in two rooms", () => {
    const rooms = new Rooms<string>();
    expect(rooms.join("home", "a")).toBe("joined");
    expect(rooms.join("home", "a")).toBe("already-there");
    expect(rooms.size("home")).toBe(1);
    expect(rooms.join("work", "a")).toBe("joined");
  });

  it("compares members by identity", () => {
    const rooms = new Rooms<{ id: number }>();
    const one = { id: 1 };
    expect(rooms.join("home", one)).toBe("joined");
    expect(rooms.join("home", { id: 1 })).toBe("joined");
    expect(rooms.size("home")).toBe(2);
  });

  it("drops a room when its last member leaves", () => {
    const rooms = new Rooms<string>();
    rooms.join("home", "a");
    rooms.join("home", "b");
    rooms.leave("home", "a");
    expect(rooms.roomCount).toBe(1);
    rooms.leave("home", "b");
    expect(rooms.roomCount).toBe(0);
    expect(rooms.size("home")).toBe(0);
  });

  it("does nothing when someone leaves a room they were not in", () => {
    const rooms = new Rooms<string>();
    rooms.join("home", "a");
    rooms.leave("home", "z");
    rooms.leave("nowhere", "a");
    expect(rooms.size("home")).toBe(1);
  });

  it("refuses a member over the limit of the room, and takes one again after someone leaves", () => {
    const rooms = new Rooms<string>({ maxPerRoom: 2 });
    expect(rooms.join("home", "a")).toBe("joined");
    expect(rooms.join("home", "b")).toBe("joined");
    expect(rooms.join("home", "c")).toBe("room-full");
    expect(rooms.size("home")).toBe(2);
    expect(rooms.join("work", "c")).toBe("joined");
    rooms.leave("home", "a");
    expect(rooms.join("home", "c")).toBe("joined");
  });

  it("reports a member who is already there before it reports the room as full", () => {
    const rooms = new Rooms<string>({ maxPerRoom: 1 });
    rooms.join("home", "a");
    expect(rooms.join("home", "a")).toBe("already-there");
  });

  it("refuses a new room over the limit, but still lets people join the rooms there are", () => {
    const rooms = new Rooms<string>({ maxRooms: 2 });
    expect(rooms.join("one", "a")).toBe("joined");
    expect(rooms.join("two", "b")).toBe("joined");
    expect(rooms.join("three", "c")).toBe("too-many-rooms");
    expect(rooms.roomCount).toBe(2);
    expect(rooms.join("one", "d")).toBe("joined");
    rooms.leave("two", "b");
    expect(rooms.join("three", "c")).toBe("joined");
  });

  it("allows 50 in a room and 1000 rooms unless told otherwise", () => {
    const rooms = new Rooms<number>();
    for (let member = 0; member < 50; member += 1) expect(rooms.join("big", member)).toBe("joined");
    expect(rooms.join("big", 50)).toBe("room-full");
    const many = new Rooms<number>();
    for (let room = 0; room < 1000; room += 1) expect(many.join(`r${room}`, room)).toBe("joined");
    expect(many.join("one-more", 1000)).toBe("too-many-rooms");
  });
});
