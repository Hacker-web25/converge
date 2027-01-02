import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, setDone, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { FORGOTTEN_VERSION, decodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm, digestOf, fingerprintOf } from "../src/digest";
import { canonicalForgotten, forgottenList, sameForgotten, type Forgotten } from "../src/forgotten";
import { canonicalFrontier, frontierOf, sameFrontier } from "../src/frontier";
import { tagOf } from "../src/orset";
import { admitDevice, canonicalMembership, emptyRoster, retireDevice, sameMembership, type Membership } from "../src/roster";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const tag = (wall: number, counter = 0, node = "phone") => tagOf({ wall, counter, node });
const forgot = (...tags: string[]): Forgotten => new Set(tags);

function sample(): ChecklistState {
  const phone = new HybridClock("phone", () => 5_000);
  const laptop = new HybridClock("laptop", () => 6_000);
  const milk = addItem(emptyChecklist(), phone, "milk");
  const eggs = addItem(emptyChecklist(), laptop, "eggs");
  return setDone(mergeChecklists(milk.state, eggs.state), phone, milk.id, true);
}

function milk(): ChecklistState {
  return addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "milk").state;
}

const managed = (names: string[], retired: string[] = []): Membership => ({
  roster: new Set(names),
  joining: false,
  ...(retired.length === 0 ? {} : { retired: new Set(retired) }),
});

const parsed = (text: string): any => JSON.parse(text);

function decoded(text: string) {
  const result = decodeChecklist(text);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe("encodeSaved with forgotten tags", () => {
  it("writes version 5 when a device forgot something, and the version it always did when it did not", () => {
    const state = sample();
    const frontier = frontierOf(state);
    for (const [membership, version] of [
      [undefined, 2],
      [{ roster: new Set<string>(), joining: true }, 3],
      [managed(["laptop", "phone"]), 3],
      [managed(["laptop", "phone"], ["phone"]), 4],
    ] as const) {
      const without = encodeSaved(state, frontier, membership);
      expect(parsed(without).version).toBe(version);
      // An empty set of forgotten tags writes exactly what it wrote before there was one.
      expect(encodeSaved(state, frontier, membership, forgot())).toBe(without);
      const forgetting = encodeSaved(state, frontier, membership, forgot(tag(100)));
      expect(parsed(forgetting).version).toBe(FORGOTTEN_VERSION);
    }
  });

  it("writes the pinned text of version 5", () => {
    // Stored data has to stay readable, so the exact text is pinned.
    const state = milk();
    expect(encodeSaved(state, frontierOf(state), managed(["laptop", "phone"], ["laptop"]), forgot(tag(900, 2, "laptop"), tag(40)))).toBe(
      '{"format":"converge-checklist","version":5,' +
        '"adds":[["1000:3:phone","1000:0:phone"]],"removed":[],' +
        '"fields":[["1000:0:phone",{' +
        '"text":{"value":"milk","stamp":{"wall":1000,"counter":1,"node":"phone"}},' +
        '"done":{"value":false,"stamp":{"wall":1000,"counter":2,"node":"phone"}}}]],' +
        '"frontier":[{"wall":1000,"counter":3,"node":"phone"}],' +
        '"roster":["laptop","phone"],"joining":false,"retired":["laptop"],' +
        '"cleared":["40:0:phone","900:2:laptop"],"digest":"099ec50d22c6f6"}',
    );
  });

  it("writes as its digest a fingerprint of the list's digest, the frontier, the membership and the tags, each as canonical text", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const membership = managed(["laptop", "phone"], ["laptop"]);
    const forgotten = forgot(tag(5), tag(60, 1, "laptop"));
    const expected = fingerprintOf(
      [digestOf(state), canonicalFrontier(frontier), canonicalMembership(membership), canonicalForgotten(forgotten)].join(":"),
    );
    expect(parsed(encodeSaved(state, frontier, membership, forgotten)).digest).toBe(expected);
  });

  it("writes everything but the version, the new keys and the digest exactly as version 4 does", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const membership = managed(["laptop", "phone", "tablet"], ["tablet"]);
    const four = parsed(encodeSaved(state, frontier, membership));
    const five = parsed(encodeSaved(state, frontier, membership, forgot(tag(7))));
    for (const key of ["format", "adds", "removed", "fields", "frontier", "roster", "joining", "retired"]) {
      expect(five[key], key).toEqual(four[key]);
    }
    expect(five.version).toBe(5);
    expect(five.cleared).toEqual([tag(7)]);
    expect(five.digest).not.toBe(four.digest);
  });

  it("always writes the roster and the retired devices, and they may be empty", () => {
    const state = milk();
    const frontier = frontierOf(state);
    const notManaged = parsed(encodeSaved(state, frontier, undefined, forgot(tag(1))));
    expect(notManaged.roster).toEqual([]);
    expect(notManaged.joining).toBe(false);
    expect(notManaged.retired).toEqual([]);
    const joining = parsed(encodeSaved(state, frontier, { roster: new Set(), joining: true }, forgot(tag(1))));
    expect(joining.joining).toBe(true);
    const nobodyRetired = parsed(encodeSaved(state, frontier, managed(["a", "b"]), forgot(tag(1))));
    expect(nobodyRetired.retired).toEqual([]);
  });

  it("writes the tags in the order they are kept in, by stamp, and not in the order they were forgotten in", () => {
    const state = milk();
    const frontier = frontierOf(state);
    const text = encodeSaved(state, frontier, undefined, forgot(tag(30), tag(9), tag(100), tag(9, 1)));
    // As text "100:0:phone" comes before "9:0:phone"; as stamps it is the newer.
    expect(parsed(text).cleared).toEqual([tag(9), tag(9, 1), tag(30), tag(100)]);
  });

  it("gives the same text for the same tags however the set was filled in", () => {
    const state = milk();
    const frontier = frontierOf(state);
    const a = encodeSaved(state, frontier, managed(["a"]), forgot(tag(1), tag(2), tag(3)));
    const b = encodeSaved(state, frontier, managed(["a"]), forgot(tag(3), tag(1), tag(2)));
    expect(a).toBe(b);
  });

  it("changes the digest when a tag is added or changed, so the digest covers what was forgotten", () => {
    const state = milk();
    const frontier = frontierOf(state);
    const digests = [[tag(1)], [tag(2)], [tag(1), tag(2)], [tag(1, 1)]].map(
      (tags) => parsed(encodeSaved(state, frontier, undefined, forgot(...tags))).digest,
    );
    expect(new Set(digests).size).toBe(4);
  });

  it("refuses a tag that is not written as this program writes tags, as the reader would", () => {
    const state = milk();
    const frontier = frontierOf(state);
    for (const bad of ["", "phone", "01:0:phone", "1:0", `${2 ** 53}:0:phone`]) {
      expect(() => encodeSaved(state, frontier, undefined, forgot(bad)), bad).toThrow(RangeError);
    }
  });

  it("refuses a membership that cannot be a device's, with or without forgotten tags", () => {
    const state = milk();
    const frontier = frontierOf(state);
    expect(() => encodeSaved(state, frontier, managed(["a"], ["z"]), forgot(tag(1)))).toThrow(/z is retired/);
    expect(() => encodeSaved(state, frontier, { roster: new Set(["a"]), joining: true }, forgot(tag(1)))).toThrow(RangeError);
  });

  it("stays a reasonable size for the most a device remembers by default: about 25 characters for each of 10,000 tags", () => {
    const state = milk();
    const tags = Array.from({ length: 10_000 }, (_, i) => tag(1_700_000_000_000 + i * 37, i % 5, i % 2 === 0 ? "phone" : "laptop"));
    const without = encodeSaved(state, frontierOf(state)).length;
    const text = encodeSaved(state, frontierOf(state), undefined, forgot(...tags));
    const extra = text.length - without;
    expect(extra).toBeGreaterThan(10_000 * 20);
    expect(extra).toBeLessThan(10_000 * 40);
    expect(decoded(text).forgotten.size).toBe(10_000);
  });
});

describe("decodeChecklist of what encodeSaved wrote", () => {
  it("gives back the list, the frontier, the membership and the tags that were written", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const membership = managed(["laptop", "phone", "tablet"], ["tablet"]);
    const forgotten = forgot(tag(100), tag(200, 1, "laptop"), tag(3));
    const result = decoded(encodeSaved(state, frontier, membership, forgotten));
    expect(result.version).toBe(5);
    expect(canonicalForm(result.state)).toBe(canonicalForm(state));
    expect(sameFrontier(result.frontier, frontier)).toBe(true);
    expect(sameMembership(result.membership, membership)).toBe(true);
    expect(sameForgotten(result.forgotten, forgotten)).toBe(true);
    expect(forgottenList(result.forgotten)).toEqual([tag(3), tag(100), tag(200, 1, "laptop")]);
  });

  it("gives back what was written, for every snapshot of 100 random histories with random memberships and tags", () => {
    for (let seed = 0; seed < 100; seed++) {
      const random = mulberry32(seed);
      for (const state of simulateChecklist(seed, 25).snapshots) {
        let names = emptyRoster();
        for (let i = randomInt(random, 5); i > 0; i--) names = admitDevice(names, pick(random, ["a", "b", "c", "phone", "tab-9", "x,y"]));
        let retired = emptyRoster();
        if (names.size > 0) for (let i = randomInt(random, 3); i > 0; i--) retired = retireDevice(names, retired, pick(random, [...names]));
        const membership: Membership = retired.size === 0 ? { roster: names, joining: false } : { roster: names, joining: false, retired };
        const tags = new Set<string>();
        for (let i = 1 + randomInt(random, 8); i > 0; i--) {
          tags.add(tag(1 + randomInt(random, 5_000), randomInt(random, 4), pick(random, ["phone", "laptop", "a:b", "tab-9"])));
        }
        const result = decoded(encodeSaved(state, frontierOf(state), membership, tags));
        expect(result.version, `seed ${seed}`).toBe(5);
        expect(canonicalForm(result.state), `seed ${seed}`).toBe(canonicalForm(state));
        expect(sameMembership(result.membership, membership), `seed ${seed}`).toBe(true);
        expect(sameForgotten(result.forgotten, tags), `seed ${seed}`).toBe(true);
      }
    }
  });
});
