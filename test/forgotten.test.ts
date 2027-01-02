import { describe, expect, it } from "vitest";
import {
  canonicalForgotten,
  compareTags,
  emptyForgotten,
  forgottenList,
  mergeForgotten,
  newestForgotten,
  readForgotten,
  sameForgotten,
  type Forgotten,
} from "../src/forgotten";
import { tagOf } from "../src/orset";
import { mulberry32, randomInt } from "./helpers/prng";

const tag = (wall: number, counter = 0, node = "phone") => tagOf({ wall, counter, node });
const set = (...tags: string[]): Forgotten => new Set(tags);

describe("emptyForgotten", () => {
  it("holds nothing, and is a new set each time so that one cannot be changed through another", () => {
    expect(emptyForgotten().size).toBe(0);
    expect(emptyForgotten()).not.toBe(emptyForgotten());
  });
});

describe("compareTags", () => {
  it("orders by wall time, then counter, then device name, not by the characters of the text", () => {
    // As text "10000:0:a" comes before "9000:0:a"; as stamps 9000 is the older.
    expect(compareTags(tag(9_000), tag(10_000))).toBeLessThan(0);
    expect(compareTags(tag(5, 2), tag(5, 10))).toBeLessThan(0);
    expect(compareTags(tag(5, 2, "laptop"), tag(5, 2, "phone"))).toBeLessThan(0);
    expect(compareTags(tag(5, 2, "phone"), tag(5, 2, "phone"))).toBe(0);
  });

  it("puts a text that is not a tag before every tag made after time 0, and orders two of them by their characters", () => {
    expect(compareTags("not a tag", tag(1, 0, ""))).toBeLessThan(0);
    expect(compareTags(tag(1, 0, ""), "not a tag")).toBeGreaterThan(0);
    expect(compareTags("a", "b")).toBeLessThan(0);
    expect(compareTags("b", "a")).toBeGreaterThan(0);
  });
});

describe("mergeForgotten", () => {
  it("holds every tag either has, and changes neither", () => {
    const a = set(tag(1), tag(2));
    const b = set(tag(2), tag(3));
    const merged = mergeForgotten(a, b);
    expect([...merged].sort()).toEqual([tag(1), tag(2), tag(3)].sort());
    expect(a.size).toBe(2);
    expect(b.size).toBe(2);
  });

  it("gives back the first set itself when the second adds nothing, even if it is empty or the same", () => {
    const a = set(tag(1), tag(2));
    expect(mergeForgotten(a, set(tag(2)))).toBe(a);
    expect(mergeForgotten(a, emptyForgotten())).toBe(a);
    expect(mergeForgotten(a, a)).toBe(a);
  });

  it("takes any list of tags, so what a device has just forgotten can be added without making a set of it first", () => {
    expect([...mergeForgotten(emptyForgotten(), [tag(4), tag(4), tag(5)])]).toEqual([tag(4), tag(5)]);
  });
});

describe("sameForgotten", () => {
  it("is true for the same tags in any order, and false when one has a tag the other lacks", () => {
    expect(sameForgotten(set(tag(1), tag(2)), set(tag(2), tag(1)))).toBe(true);
    expect(sameForgotten(set(tag(1), tag(2)), set(tag(1)))).toBe(false);
    expect(sameForgotten(set(tag(1)), set(tag(1), tag(2)))).toBe(false);
    expect(sameForgotten(set(tag(1), tag(2)), set(tag(1), tag(3)))).toBe(false);
    expect(sameForgotten(emptyForgotten(), emptyForgotten())).toBe(true);
  });
});

describe("forgottenList", () => {
  it("lists the tags oldest first, whatever order they went in", () => {
    const list = forgottenList(set(tag(30), tag(10), tag(20, 5), tag(20, 1)));
    expect(list).toEqual([tag(10), tag(20, 1), tag(20, 5), tag(30)]);
  });

  it("gives back the same list for the same set, so saving after every change does not sort again", () => {
    const forgotten = set(tag(2), tag(1));
    expect(forgottenList(forgotten)).toBe(forgottenList(forgotten));
    expect(forgottenList(emptyForgotten())).toEqual([]);
  });
});

describe("newestForgotten", () => {
  it("keeps the newest tags by stamp and lets go of the oldest", () => {
    const kept = newestForgotten(set(tag(5), tag(1), tag(4), tag(2), tag(3)), 3);
    expect(forgottenList(kept)).toEqual([tag(3), tag(4), tag(5)]);
  });

  it("chooses by stamp and not by the order the tags were put in", () => {
    const newerFirst = newestForgotten(set(tag(9), tag(8), tag(1), tag(2)), 2);
    const olderFirst = newestForgotten(set(tag(1), tag(2), tag(8), tag(9)), 2);
    expect(forgottenList(newerFirst)).toEqual([tag(8), tag(9)]);
    expect(sameForgotten(newerFirst, olderFirst)).toBe(true);
  });

  it("gives back the set itself when it is no more than the limit, and nothing when the limit is 0", () => {
    const forgotten = set(tag(1), tag(2));
    expect(newestForgotten(forgotten, 2)).toBe(forgotten);
    expect(newestForgotten(forgotten, 100)).toBe(forgotten);
    expect(newestForgotten(forgotten, 1).size).toBe(1);
    expect(newestForgotten(forgotten, 0).size).toBe(0);
    expect(forgotten.size).toBe(2);
  });
});

describe("canonicalForgotten", () => {
  it("is the tags in the order they are kept in, as a list", () => {
    expect(canonicalForgotten(set(tag(20), tag(3, 1), tag(3, 0)))).toBe(JSON.stringify([tag(3, 0), tag(3, 1), tag(20)]));
    expect(canonicalForgotten(emptyForgotten())).toBe("[]");
  });

  it("is the same for the same tags in any order, and different when one tag differs", () => {
    expect(canonicalForgotten(set(tag(1), tag(2)))).toBe(canonicalForgotten(set(tag(2), tag(1))));
    expect(canonicalForgotten(set(tag(1), tag(2)))).not.toBe(canonicalForgotten(set(tag(1), tag(3))));
    expect(canonicalForgotten(set(tag(1)))).not.toBe(canonicalForgotten(set(tag(1), tag(2))));
  });

  it("does not run two tags together, even when a device's name has a comma or a quote in it", () => {
    const one = set(tag(1, 0, 'a","b'));
    const two = set(tag(1, 0, "a"), tag(1, 0, "b"));
    expect(canonicalForgotten(one)).not.toBe(canonicalForgotten(two));
    expect(JSON.parse(canonicalForgotten(one))).toEqual([tag(1, 0, 'a","b')]);
  });
});

describe("readForgotten", () => {
  const read = (value: unknown) => readForgotten(value);
  const reason = (value: unknown): string => {
    const result = read(value);
    if (result.ok) throw new Error("expected the list to be refused");
    return result.error;
  };

  it("reads a list of tags in order, and an empty list", () => {
    const result = read([tag(1), tag(2, 3), tag(10)]);
    expect(result.ok && [...result.forgotten]).toEqual([tag(1), tag(2, 3), tag(10)]);
    const empty = read([]);
    expect(empty.ok && empty.forgotten.size).toBe(0);
  });

  it("reads what forgottenList writes, for any set", () => {
    const forgotten = set(tag(7), tag(900, 2, "laptop"), tag(8, 1), tag(8, 0), tag(100));
    const result = read(forgottenList(forgotten));
    expect(result.ok && sameForgotten(result.forgotten, forgotten)).toBe(true);
  });

  it("refuses what is not a list", () => {
    for (const value of [undefined, null, 5, "a", {}, { length: 1, 0: tag(1) }, true]) {
      expect(reason(value)).toBe("forgotten must be a list of tags");
    }
  });

  it("refuses an item that is not a tag, and says where", () => {
    for (const item of [1, null, undefined, {}, [], "", "phone", "1:2", "01:0:phone", "1:00:phone", "1.5:0:phone", "-1:0:phone"]) {
      expect(reason([tag(1), item]), String(item)).toBe("forgotten[1] is not a tag as this program writes them");
    }
  });

  it("refuses a tag whose numbers are too big to hold exactly", () => {
    expect(reason([`${2 ** 53}:0:phone`])).toBe("forgotten[0] is not a tag as this program writes them");
    expect(read([`${2 ** 53 - 1}:0:phone`]).ok).toBe(true);
  });

  it("refuses tags out of order and a tag twice, and says where", () => {
    expect(reason([tag(2), tag(1)])).toBe("forgotten[1] is not after the one before it, so it is out of order or appears twice");
    expect(reason([tag(1), tag(1)])).toBe("forgotten[1] is not after the one before it, so it is out of order or appears twice");
    expect(reason([tag(1), tag(3), tag(2)])).toContain("forgotten[2]");
    // Order is by stamp and not by the characters: "10:0:a" is before "9:0:a" as text.
    expect(read([tag(9), tag(10)]).ok).toBe(true);
    expect(read([tag(10), tag(9)]).ok).toBe(false);
  });

  it("calls the list what it is told to, in the reason", () => {
    const result = readForgotten([tag(2), tag(1)], "$.cleared");
    expect(!result.ok && result.error).toContain("$.cleared[1]");
  });

  it("never throws, whatever it is given", () => {
    const random = mulberry32(404);
    const pieces: unknown[] = [null, 0, -1, 1.5, "", "x", tag(1), tag(5), tag(9, 9, "a:b"), [], {}, [tag(1)], true, undefined];
    for (let i = 0; i < 2_000; i++) {
      const list = Array.from({ length: randomInt(random, 6) }, () => pieces[randomInt(random, pieces.length)]);
      expect(() => read(random() < 0.2 ? pieces[randomInt(random, pieces.length)] : list)).not.toThrow();
    }
  });
});
