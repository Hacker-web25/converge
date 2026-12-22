import { describe, expect, it } from "vitest";
import { copyKey, copyKeys, parseCopyKey, storedDevices } from "../src/web/keys";
import { MemoryStorage } from "../src/web/storage-store";
import { FakeStorage } from "./helpers/fake-storage";

describe("reading a key back", () => {
  it("finds the device and the copy a key was made from", () => {
    expect(parseCopyKey("converge", copyKey("converge", "phone", 0))).toEqual({ device: "phone", copy: 0 });
    expect(parseCopyKey("converge", copyKey("converge", "phone", 1))).toEqual({ device: "phone", copy: 1 });
  });

  it("gives back names with a colon, a slash, a percent sign or a letter that is not ASCII", () => {
    for (const device of ["a:b", "a/b", "100%", "%41", "caf\u00e9", "tab-abc123", "", "a b"]) {
      for (const copy of [0, 1]) {
        expect(parseCopyKey("converge-tabs", copyKey("converge-tabs", device, copy)), device).toEqual({ device, copy });
      }
    }
  });

  it("refuses a key from another namespace, or one that only starts like this one", () => {
    expect(parseCopyKey("converge", "other:phone:0")).toBeUndefined();
    expect(parseCopyKey("converge", "converge2:phone:0")).toBeUndefined();
    expect(parseCopyKey("converge", "converge:probe")).toBeUndefined();
    expect(parseCopyKey("converge", "phone:0")).toBeUndefined();
    expect(parseCopyKey("converge", "")).toBeUndefined();
  });

  it("refuses a key with the wrong number of parts", () => {
    expect(parseCopyKey("converge", "converge:phone")).toBeUndefined();
    expect(parseCopyKey("converge", "converge:phone:0:1")).toBeUndefined();
    expect(parseCopyKey("converge", "converge:a:b:0")).toBeUndefined(); // a colon in a name is always escaped
  });

  it("refuses a copy number that copyKey would not make", () => {
    for (const copy of ["2", "9", "-1", "", "x", "00", "01", "1.0", "1e0", " 1", "1 "]) {
      expect(parseCopyKey("converge", `converge:phone:${copy}`), JSON.stringify(copy)).toBeUndefined();
    }
  });

  it("refuses a name that is escaped in a way copyKey would not escape it", () => {
    expect(parseCopyKey("converge", "converge:%70hone:0")).toBeUndefined(); // %70 is p
    expect(parseCopyKey("converge", "converge:a%3ab:0")).toBeUndefined(); // lower case hex is not what encodeURIComponent writes
    expect(parseCopyKey("converge", "converge:a%3Ab:0")).toEqual({ device: "a:b", copy: 0 }); // upper case is
  });

  it("refuses a key whose escape is broken", () => {
    expect(parseCopyKey("converge", "converge:100%:0")).toBeUndefined();
    expect(parseCopyKey("converge", "converge:%E0%A4%A:0")).toBeUndefined();
  });
});

describe("listing the devices that saved something", () => {
  it("lists each device once, however many copies it has", () => {
    const storage = new MemoryStorage();
    for (const key of [...copyKeys("converge", "phone"), ...copyKeys("converge", "laptop")]) storage.setItem(key, "x");
    expect(storedDevices(storage, "converge").sort()).toEqual(["laptop", "phone"]);
  });

  it("lists a device that has only one copy", () => {
    const storage = new FakeStorage();
    storage.setItem(copyKey("converge", "phone", 1), "x");
    expect(storedDevices(storage, "converge")).toEqual(["phone"]);
  });

  it("leaves out other namespaces, other keys and lookalikes", () => {
    const storage = new FakeStorage();
    storage.setItem(copyKey("converge", "phone", 0), "x");
    storage.setItem(copyKey("converge-tabs", "tab-abc123", 0), "x");
    storage.setItem("converge:probe", "1");
    storage.setItem("unrelated", "y");
    storage.setItem("converge:phone:7", "z");
    expect(storedDevices(storage, "converge")).toEqual(["phone"]);
    expect(storedDevices(storage, "converge-tabs")).toEqual(["tab-abc123"]);
  });

  it("is empty for empty storage", () => {
    expect(storedDevices(new MemoryStorage(), "converge")).toEqual([]);
  });

  it("lets a storage that fails be heard", () => {
    const storage = new FakeStorage();
    storage.broken = new Error("storage is off");
    expect(() => storedDevices(storage, "converge")).toThrow("storage is off");
  });
});

describe("a memory storage that can be listed", () => {
  it("counts its keys and gives them by position, and null past the end", () => {
    const storage = new MemoryStorage();
    expect(storage.length).toBe(0);
    expect(storage.key(0)).toBeNull();
    storage.setItem("a", "1");
    storage.setItem("b", "2");
    expect(storage.length).toBe(2);
    expect([storage.key(0), storage.key(1), storage.key(2)]).toEqual(["a", "b", null]);
    storage.removeItem("a");
    expect([storage.length, storage.key(0)]).toEqual([1, "b"]);
  });
});
