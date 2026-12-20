import { describe, expect, it } from "vitest";
import { COPIES, copyKey, copyKeys, deviceCopies, forgetDevice } from "../src/web/keys";
import { FakeStorage } from "./helpers/fake-storage";

describe("storage keys", () => {
  it("gives each copy of each device its own key", () => {
    const keys = new Set([...copyKeys("converge", "phone"), ...copyKeys("converge", "laptop")]);
    expect(keys.size).toBe(2 * COPIES);
  });

  it("writes the keys in a readable layout", () => {
    expect(copyKeys("converge", "phone")).toEqual(["converge:phone:0", "converge:phone:1"]);
    expect(copyKey("lists", "laptop", 1)).toBe("lists:laptop:1");
  });

  it("keeps names that contain colons or slashes from running into the other parts", () => {
    const keys = [
      ...copyKeys("app", "a:0"),
      ...copyKeys("app", "a"),
      ...copyKeys("app", "a/b"),
      ...copyKeys("app", ""),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps two namespaces apart", () => {
    expect(copyKeys("one", "phone")).not.toEqual(copyKeys("two", "phone"));
  });

  it("builds stores that write to those keys, and no others", () => {
    const storage = new FakeStorage();
    for (const store of deviceCopies(storage, "converge", "phone")) store.write("x");
    expect([...storage.items.keys()]).toEqual(copyKeys("converge", "phone"));
  });

  it("forgets only the one device", () => {
    const storage = new FakeStorage();
    for (const device of ["phone", "laptop"]) {
      for (const store of deviceCopies(storage, "converge", device)) store.write("x");
    }
    storage.items.set("somebody-elses-key", "keep me");
    forgetDevice(storage, "converge", "phone");
    expect([...storage.items.keys()].sort()).toEqual([...copyKeys("converge", "laptop"), "somebody-elses-key"].sort());
  });

  it("can forget a device that saved nothing", () => {
    expect(() => forgetDevice(new FakeStorage(), "converge", "phone")).not.toThrow();
  });
});
