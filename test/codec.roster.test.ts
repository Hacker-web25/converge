import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, removeItem, setDone, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { ROSTER_VERSION, SAVED_VERSION, VERSION, decodeChecklist, encodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { emptyFrontier, frontierOf, observe, sameFrontier } from "../src/frontier";
import type { Hlc } from "../src/hlc";
import {
  MAX_MEMBER_NAME_LENGTH,
  MAX_MEMBERS,
  admitDevice,
  emptyRoster,
  isUnmanaged,
  sameMembership,
  unmanaged,
  type Membership,
} from "../src/roster";
import { simulateChecklist } from "./helpers/checklist-sim";
import { V1_MILK, V1_TWO_DEVICES } from "./helpers/v1-documents";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });
const managed = (...names: string[]): Membership => ({ roster: new Set(names), joining: false });
const joining: Membership = { roster: emptyRoster(), joining: true };

/** Two devices' items, so the frontier has two entries. */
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

type Doc = any;

function parsed(text: string): Doc {
  return JSON.parse(text);
}

function decoded(text: string) {
  const result = decodeChecklist(text);
  if (!result.ok) throw new Error(result.error);
  return result;
}

function errorOf(text: string): string {
  const result = decodeChecklist(text);
  if (result.ok) throw new Error("expected the text to be refused");
  return result.error;
}

/** A real version 3 document of the sample list for a managed device, hand-edited by `change`. */
function edited(change: (doc: Doc) => void, membership: Membership = managed("laptop", "phone")): string {
  const doc = parsed(encodeSaved(sample(), frontierOf(sample()), membership));
  change(doc);
  return JSON.stringify(doc);
}

describe("the versions", () => {
  it("are 1 for a checklist on its own, 2 for what a device that is not managed saves, and 3 for one that is managed or joining", () => {
    expect(VERSION).toBe(1);
    expect(SAVED_VERSION).toBe(2);
    expect(ROSTER_VERSION).toBe(3);
  });
});

describe("encodeSaved with a membership", () => {
  it("writes version 2 for a device that is not managed, whether or not it is given the membership", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const plain = encodeSaved(state, frontier);
    expect(parsed(plain).version).toBe(2);
    expect(encodeSaved(state, frontier, unmanaged())).toBe(plain);
    expect(parsed(plain)).not.toHaveProperty("roster");
    expect(parsed(plain)).not.toHaveProperty("joining");
  });

  it("writes version 3 for a device with a roster, and for one that is joining", () => {
    const state = sample();
    const frontier = frontierOf(state);
    expect(parsed(encodeSaved(state, frontier, managed("phone"))).version).toBe(3);
    expect(parsed(encodeSaved(state, frontier, joining)).version).toBe(3);
  });

  it("writes an empty list for a device that is joining and has been given nothing, as the pinned text of version 3", () => {
    expect(encodeSaved(emptyChecklist(), emptyFrontier(), joining)).toBe(
      '{"format":"converge-checklist","version":3,"adds":[],"removed":[],"fields":[],' +
        '"frontier":[],"roster":[],"joining":true,"digest":"0cbf4789c78c1d"}',
    );
  });

  it("writes a managed device's list, frontier and roster as the pinned text of version 3", () => {
    // Stored data has to stay readable, so the exact text is pinned. Up to the frontier it is the text
    // that version 2 pins for the same item.
    const state = milk();
    expect(encodeSaved(state, frontierOf(state), managed("phone", "laptop"))).toBe(
      '{"format":"converge-checklist","version":3,' +
        '"adds":[["1000:3:phone","1000:0:phone"]],"removed":[],' +
        '"fields":[["1000:0:phone",{' +
        '"text":{"value":"milk","stamp":{"wall":1000,"counter":1,"node":"phone"}},' +
        '"done":{"value":false,"stamp":{"wall":1000,"counter":2,"node":"phone"}}}]],' +
        '"frontier":[{"wall":1000,"counter":3,"node":"phone"}],' +
        '"roster":["laptop","phone"],"joining":false,"digest":"07696785dc1f2f"}',
    );
  });

  it("writes the checklist and the frontier exactly as version 2 does, so only the version, the membership and the digest differ", () => {
    const state = removeItem(sample(), [...sample().items.adds.values()][0] as string);
    const frontier = observe(frontierOf(state), stamp("tablet", 9_000, 1));
    const two = parsed(encodeSaved(state, frontier));
    const three = parsed(encodeSaved(state, frontier, managed("laptop", "phone")));
    for (const key of ["format", "adds", "removed", "fields", "frontier"]) expect(three[key], key).toEqual(two[key]);
    expect(three.version).toBe(3);
    expect(two.version).toBe(2);
    expect(three.digest).not.toBe(two.digest);
  });

  it("writes the roster in code unit order, whatever order the devices were admitted in", () => {
    let roster = emptyRoster();
    for (const name of ["phone", "Zed", "laptop", "a:b", "tab-1"]) roster = admitDevice(roster, name);
    const doc = parsed(encodeSaved(milk(), frontierOf(milk()), { roster, joining: false }));
    expect(doc.roster).toEqual(["Zed", "a:b", "laptop", "phone", "tab-1"]);
    expect(doc.joining).toBe(false);
  });

  it("gives the same text for the same membership however it was built", () => {
    const state = milk();
    const frontier = frontierOf(state);
    expect(encodeSaved(state, frontier, managed("b", "a", "c"))).toBe(encodeSaved(state, frontier, managed("c", "b", "a")));
  });

  it("changes the digest when the roster changes and when the device is joining, so the digest covers the membership", () => {
    const state = milk();
    const frontier = frontierOf(state);
    const digests = [managed("a"), managed("a", "b"), managed("a", "c"), joining].map(
      (membership) => parsed(encodeSaved(state, frontier, membership)).digest,
    );
    expect(new Set(digests).size).toBe(4);
  });

  it("refuses a membership that cannot be a device's, as the reader would", () => {
    const state = milk();
    const frontier = frontierOf(state);
    expect(() => encodeSaved(state, frontier, { roster: new Set(["a"]), joining: true })).toThrow(RangeError);
    expect(() => encodeSaved(state, frontier, managed("a", ""))).toThrow(RangeError);
    expect(() => encodeSaved(state, frontier, managed("*"))).toThrow(RangeError);
    expect(() => encodeSaved(state, frontier, managed("x".repeat(MAX_MEMBER_NAME_LENGTH + 1)))).toThrow(RangeError);
    const names = (count: number) => Array.from({ length: count }, (_, i) => `device-${i}`);
    expect(() => encodeSaved(state, frontier, managed(...names(MAX_MEMBERS + 1)))).toThrow(/at most 100/);
    expect(() => encodeSaved(state, frontier, managed(...names(MAX_MEMBERS)))).not.toThrow();
  });

  it("still refuses a frontier that is behind the checklist, with a membership as without one", () => {
    expect(() => encodeSaved(milk(), emptyFrontier(), managed("phone"))).toThrow(/frontier is behind/);
  });
});

describe("decodeChecklist: reading version 3", () => {
  it("gives back the checklist, the frontier, the roster, that the device is not joining, and the version", () => {
    const state = sample();
    const frontier = observe(frontierOf(state), stamp("tablet", 9_000));
    const result = decoded(encodeSaved(state, frontier, managed("tablet", "phone", "laptop")));
    expect(result.version).toBe(3);
    expect(canonicalForm(result.state)).toBe(canonicalForm(state));
    expect(sameFrontier(result.frontier, frontier)).toBe(true);
    expect([...result.membership.roster].sort()).toEqual(["laptop", "phone", "tablet"]);
    expect(result.membership.joining).toBe(false);
  });

  it("gives back a device that is joining, with an empty roster", () => {
    const result = decoded(encodeSaved(emptyChecklist(), emptyFrontier(), joining));
    expect(result.version).toBe(3);
    expect(result.membership.roster.size).toBe(0);
    expect(result.membership.joining).toBe(true);
    expect(result.state.fields.size).toBe(0);
  });

  it("reads a roster of exactly the most devices, and a name of exactly the longest length", () => {
    const names = Array.from({ length: MAX_MEMBERS - 1 }, (_, i) => `device-${String(i).padStart(3, "0")}`);
    names.push("x".repeat(MAX_MEMBER_NAME_LENGTH));
    const result = decoded(encodeSaved(milk(), frontierOf(milk()), managed(...names)));
    expect(result.membership.roster.size).toBe(MAX_MEMBERS);
  });

  it("gives back a membership that says what was written, for every snapshot of 100 random histories", () => {
    for (let seed = 0; seed < 100; seed++) {
      const random = mulberry32(seed);
      for (const state of simulateChecklist(seed, 25).snapshots) {
        let frontier = frontierOf(state);
        if (random() < 0.5) frontier = observe(frontier, stamp(pick(random, ["a", "z", "x:y"]), 2_000_000 + randomInt(random, 1_000), 1));
        let membership: Membership = joining;
        if (random() < 0.7) {
          let roster = emptyRoster();
          for (let i = 1 + randomInt(random, 5); i > 0; i--) roster = admitDevice(roster, pick(random, ["a", "b", "c", "phone", "tab-9", "x,y"]));
          membership = { roster, joining: false };
        }
        const result = decoded(encodeSaved(state, frontier, membership));
        expect(result.version, `seed ${seed}`).toBe(3);
        expect(canonicalForm(result.state), `seed ${seed}`).toBe(canonicalForm(state));
        expect(sameFrontier(result.frontier, frontier), `seed ${seed}`).toBe(true);
        expect(sameMembership(result.membership, membership), `seed ${seed}`).toBe(true);
      }
    }
  });
});

describe("decodeChecklist: the older versions have no membership", () => {
  it("reads a version 2 document as a device that is not managed", () => {
    const state = sample();
    const result = decoded(encodeSaved(state, frontierOf(state)));
    expect(result.version).toBe(2);
    expect(isUnmanaged(result.membership)).toBe(true);
  });

  it("reads literal version 1 documents as a device that is not managed", () => {
    for (const text of [V1_MILK, V1_TWO_DEVICES]) {
      const result = decoded(text);
      expect(result.version).toBe(1);
      expect(isUnmanaged(result.membership)).toBe(true);
    }
    expect(isUnmanaged(decoded(encodeChecklist(sample())).membership)).toBe(true);
  });

  it("gives a new membership each time, so one reader's answer cannot be changed by another's", () => {
    const text = encodeSaved(milk(), frontierOf(milk()));
    expect(decoded(text).membership).not.toBe(decoded(text).membership);
  });
});

describe("decodeChecklist: a version 3 document that is wrong", () => {
  it("refuses a missing roster and a missing joining, and names the key", () => {
    expect(errorOf(edited((doc) => delete doc.roster))).toBe('$: missing key "roster"');
    expect(errorOf(edited((doc) => delete doc.joining))).toBe('$: missing key "joining"');
  });

  it("refuses a key that version 3 does not have", () => {
    expect(errorOf(edited((doc) => (doc.members = [])))).toBe('$: unexpected key "members"');
  });

  it("refuses the roster and the joining flag in a version 2 or version 1 document, and a version 3 one that lacks them", () => {
    const two = parsed(encodeSaved(sample(), frontierOf(sample())));
    two.roster = ["phone"];
    expect(errorOf(JSON.stringify(two))).toBe('$: unexpected key "roster"');
    const one = parsed(encodeChecklist(sample()));
    one.joining = true;
    expect(errorOf(JSON.stringify(one))).toBe('$: unexpected key "joining"');
    expect(errorOf(edited((doc) => (doc.version = 2)))).toBe('$: unexpected key "roster"');
    const noMembership = parsed(encodeSaved(sample(), frontierOf(sample())));
    noMembership.version = 3;
    expect(errorOf(JSON.stringify(noMembership))).toBe('$: missing key "roster"');
  });

  it.each([
    ["an object", {}],
    ["a string", "phone"],
    ["null", null],
    ["a number", 3],
  ])("refuses a roster that is %s and not a list", (_name, roster) => {
    expect(errorOf(edited((doc) => (doc.roster = roster)))).toBe("$.roster: members must be a list of names");
  });

  it("refuses a roster with something other than a name in it", () => {
    expect(errorOf(edited((doc) => (doc.roster = ["laptop", 7])))).toBe("$.roster: members must be names");
  });

  it("refuses a name that no device can have: empty, the one kept for everyone, or too long", () => {
    expect(errorOf(edited((doc) => (doc.roster = ["", "phone"])))).toMatch(/^\$\.roster: members: .*empty/);
    expect(errorOf(edited((doc) => (doc.roster = ["*"])))).toMatch(/^\$\.roster: members: .*"\*"/);
    expect(errorOf(edited((doc) => (doc.roster = ["x".repeat(MAX_MEMBER_NAME_LENGTH + 1)])))).toMatch(/^\$\.roster: members: /);
  });

  it("refuses a roster that is out of order, or names a device twice", () => {
    expect(errorOf(edited((doc) => (doc.roster = ["phone", "laptop"])))).toBe(
      "$.roster: members must be in order, each after the one before",
    );
    expect(errorOf(edited((doc) => (doc.roster = ["laptop", "laptop"])))).toBe(
      "$.roster: members must be in order, each after the one before",
    );
  });

  it("refuses a roster of more than the most devices", () => {
    const names = Array.from({ length: MAX_MEMBERS + 1 }, (_, i) => `device-${String(i).padStart(3, "0")}`);
    expect(errorOf(edited((doc) => (doc.roster = names)))).toBe(`$.roster: members must name no more than ${MAX_MEMBERS} devices`);
  });

  it.each([["the text \"true\"", "true"], ["1", 1], ["null", null], ["an object", {}]])("refuses joining that is %s and not true or false", (_name, value) => {
    expect(errorOf(edited((doc) => (doc.joining = value)))).toBe("$.joining: must be true or false");
  });

  it("refuses a device that is joining and holds a roster", () => {
    expect(errorOf(edited((doc) => (doc.joining = true)))).toBe(
      "$.joining: is true although the device holds a roster, so it is not joining",
    );
  });

  it("refuses a device that is joining and holds a roster of a single name, as it does one of many", () => {
    expect(errorOf(edited((doc) => ((doc.roster = ["phone"]), (doc.joining = true))))).toBe(
      "$.joining: is true although the device holds a roster, so it is not joining",
    );
  });

  it("refuses a device that holds no roster and is not joining, which version 3 has nothing to say about", () => {
    expect(errorOf(edited((doc) => ((doc.roster = []), (doc.joining = false))))).toBe(
      "$.roster: is empty and the device is not joining, so version 3 has nothing to say about it",
    );
  });

  it("refuses a roster that was changed to another that fits, by the digest alone", () => {
    expect(errorOf(edited((doc) => (doc.roster = ["laptop", "tablet"])))).toBe(
      "$.digest: does not match the content, so the copy is damaged",
    );
    expect(errorOf(edited((doc) => (doc.roster = ["laptop", "phone", "tablet"])))).toBe(
      "$.digest: does not match the content, so the copy is damaged",
    );
    expect(errorOf(edited((doc) => (doc.roster = ["laptop"])))).toBe(
      "$.digest: does not match the content, so the copy is damaged",
    );
  });

  it("refuses a roster put in a document that was saved as joining, by the digest, once the flag is made to fit", () => {
    const text = encodeSaved(emptyChecklist(), emptyFrontier(), joining);
    const doc = parsed(text);
    doc.roster = ["phone"];
    doc.joining = false;
    expect(errorOf(JSON.stringify(doc))).toBe("$.digest: does not match the content, so the copy is damaged");
  });

  it("refuses a frontier that is behind the checklist in a version 3 document as in version 2", () => {
    expect(errorOf(edited((doc) => (doc.frontier = [])))).toMatch(/^\$\.frontier: is behind/);
  });
});
