import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, setDone, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { RETIRED_VERSION, ROSTER_VERSION, decodeChecklist, encodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { frontierOf, sameFrontier } from "../src/frontier";
import {
  MAX_MEMBERS,
  admitDevice,
  emptyRoster,
  membersOf,
  retireDevice,
  retiredOf,
  sameMembership,
  type Membership,
  type Roster,
} from "../src/roster";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const roster = (...names: string[]): Roster => new Set(names);

/** A membership of a roster with some of its devices retired. */
function retiring(names: string[], retired: string[]): Membership {
  return { roster: roster(...names), joining: false, ...(retired.length === 0 ? {} : { retired: roster(...retired) }) };
}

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

const parsed = (text: string): Doc => JSON.parse(text);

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

/** A real version 4 document of the sample list, with the roster laptop, phone and tablet and the tablet retired, hand-edited by `change`. */
function edited(change: (doc: Doc) => void): string {
  const doc = parsed(encodeSaved(sample(), frontierOf(sample()), retiring(["laptop", "phone", "tablet"], ["tablet"])));
  change(doc);
  return JSON.stringify(doc);
}

describe("the versions", () => {
  it("add 4, for a device that is managed and has retired a device", () => {
    expect(RETIRED_VERSION).toBe(4);
    expect(ROSTER_VERSION).toBe(3);
  });
});

describe("encodeSaved with retired devices", () => {
  it("writes version 4 when a device was retired, and version 3 when none was, with the key left out or the set empty", () => {
    const state = sample();
    const frontier = frontierOf(state);
    expect(parsed(encodeSaved(state, frontier, retiring(["laptop", "phone"], ["phone"]))).version).toBe(4);
    const without = encodeSaved(state, frontier, retiring(["laptop", "phone"], []));
    expect(parsed(without).version).toBe(3);
    expect(parsed(without)).not.toHaveProperty("retired");
    expect(encodeSaved(state, frontier, { roster: roster("laptop", "phone"), joining: false, retired: emptyRoster() })).toBe(without);
  });

  it("writes a managed device that retired one as the pinned text of version 4", () => {
    // Stored data has to stay readable, so the exact text is pinned.
    const state = milk();
    expect(encodeSaved(state, frontierOf(state), retiring(["phone", "laptop"], ["laptop"]))).toBe(
      '{"format":"converge-checklist","version":4,' +
        '"adds":[["1000:3:phone","1000:0:phone"]],"removed":[],' +
        '"fields":[["1000:0:phone",{' +
        '"text":{"value":"milk","stamp":{"wall":1000,"counter":1,"node":"phone"}},' +
        '"done":{"value":false,"stamp":{"wall":1000,"counter":2,"node":"phone"}}}]],' +
        '"frontier":[{"wall":1000,"counter":3,"node":"phone"}],' +
        '"roster":["laptop","phone"],"joining":false,"retired":["laptop"],"digest":"0fc4968301f363"}',
    );
  });

  it("writes everything but the version, the retired devices and the digest exactly as version 3 does", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const three = parsed(encodeSaved(state, frontier, retiring(["laptop", "phone", "tablet"], [])));
    const four = parsed(encodeSaved(state, frontier, retiring(["laptop", "phone", "tablet"], ["tablet"])));
    for (const key of ["format", "adds", "removed", "fields", "frontier", "roster", "joining"]) {
      expect(four[key], key).toEqual(three[key]);
    }
    expect(four.version).toBe(4);
    expect(four.retired).toEqual(["tablet"]);
    expect(four.digest).not.toBe(three.digest);
  });

  it("writes the retired devices in code unit order, whatever order they were retired in", () => {
    let names = emptyRoster();
    for (const name of ["phone", "Zed", "laptop", "a:b", "tab-1"]) names = admitDevice(names, name);
    let retired = emptyRoster();
    for (const name of ["tab-1", "Zed", "a:b"]) retired = retireDevice(names, retired, name);
    const doc = parsed(encodeSaved(milk(), frontierOf(milk()), { roster: names, joining: false, retired }));
    expect(doc.retired).toEqual(["Zed", "a:b", "tab-1"]);
  });

  it("changes the digest when a different device is retired, so the digest covers who was", () => {
    const state = milk();
    const frontier = frontierOf(state);
    const digests = [["a"], ["b"], ["a", "b"], []].map(
      (retired) => parsed(encodeSaved(state, frontier, retiring(["a", "b", "c"], retired))).digest,
    );
    expect(new Set(digests).size).toBe(4);
  });

  it("gives the same text for the same retired devices however they were put together", () => {
    const state = milk();
    const frontier = frontierOf(state);
    expect(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["c", "a"]))).toBe(
      encodeSaved(state, frontier, retiring(["c", "b", "a"], ["a", "c"])),
    );
  });

  it("writes a roster in which every device was retired", () => {
    const text = encodeSaved(milk(), frontierOf(milk()), retiring(["a", "b"], ["a", "b"]));
    expect(parsed(text).retired).toEqual(["a", "b"]);
    expect(decoded(text).membership.retired?.size).toBe(2);
  });

  it("refuses a retired device that is not on the roster, as the reader would", () => {
    const state = milk();
    const frontier = frontierOf(state);
    expect(() => encodeSaved(state, frontier, retiring(["a", "b"], ["z"]))).toThrow(RangeError);
    expect(() => encodeSaved(state, frontier, retiring(["a", "b"], ["z"]))).toThrow(/z is retired/);
    expect(() => encodeSaved(state, frontier, { roster: emptyRoster(), joining: true, retired: roster("a") })).toThrow(RangeError);
  });
});

describe("decodeChecklist: reading version 4", () => {
  it("gives back the checklist, the frontier, the roster, the retired devices and the version", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const result = decoded(encodeSaved(state, frontier, retiring(["laptop", "phone", "tablet"], ["tablet", "laptop"])));
    expect(result.version).toBe(4);
    expect(canonicalForm(result.state)).toBe(canonicalForm(state));
    expect(sameFrontier(result.frontier, frontier)).toBe(true);
    expect(membersOf(result.membership.roster)).toEqual(["laptop", "phone", "tablet"]);
    expect(membersOf(retiredOf(result.membership))).toEqual(["laptop", "tablet"]);
    expect(result.membership.joining).toBe(false);
  });

  it("reads a version 3 document as a device that retired nobody, with no retired key in what it gives back", () => {
    const result = decoded(encodeSaved(sample(), frontierOf(sample()), retiring(["laptop", "phone"], [])));
    expect(result.version).toBe(3);
    expect(result.membership.retired).toBeUndefined();
    expect("retired" in result.membership).toBe(false);
  });

  it("reads a roster of exactly the most devices with all of them retired", () => {
    const names = Array.from({ length: MAX_MEMBERS }, (_, i) => `device-${String(i).padStart(3, "0")}`);
    const result = decoded(encodeSaved(milk(), frontierOf(milk()), retiring(names, names)));
    expect(result.membership.retired?.size).toBe(MAX_MEMBERS);
  });

  it("gives back a membership that says what was written, for every snapshot of 100 random histories", () => {
    for (let seed = 0; seed < 100; seed++) {
      const random = mulberry32(seed);
      for (const state of simulateChecklist(seed, 25).snapshots) {
        let names = emptyRoster();
        for (let i = 1 + randomInt(random, 5); i > 0; i--) names = admitDevice(names, pick(random, ["a", "b", "c", "phone", "tab-9", "x,y"]));
        let retired = emptyRoster();
        for (let i = randomInt(random, 4); i > 0; i--) retired = retireDevice(names, retired, pick(random, [...names]));
        const membership: Membership = retired.size === 0 ? { roster: names, joining: false } : { roster: names, joining: false, retired };
        const result = decoded(encodeSaved(state, frontierOf(state), membership));
        expect(result.version, `seed ${seed}`).toBe(retired.size === 0 ? 3 : 4);
        expect(canonicalForm(result.state), `seed ${seed}`).toBe(canonicalForm(state));
        expect(sameMembership(result.membership, membership), `seed ${seed}`).toBe(true);
      }
    }
  });
});

describe("decodeChecklist: a version 4 document that is wrong", () => {
  it("refuses a missing retired, and names the key", () => {
    expect(errorOf(edited((doc) => delete doc.retired))).toBe('$: missing key "retired"');
  });

  it("refuses a key that version 4 does not have", () => {
    expect(errorOf(edited((doc) => (doc.gone = [])))).toBe('$: unexpected key "gone"');
  });

  it("refuses retired in a version 3, version 2 or version 1 document", () => {
    const three = parsed(encodeSaved(sample(), frontierOf(sample()), retiring(["laptop", "phone"], [])));
    three.retired = ["phone"];
    expect(errorOf(JSON.stringify(three))).toBe('$: unexpected key "retired"');
    const two = parsed(encodeSaved(sample(), frontierOf(sample())));
    two.retired = [];
    expect(errorOf(JSON.stringify(two))).toBe('$: unexpected key "retired"');
    expect(errorOf(edited((doc) => (doc.version = 3)))).toBe('$: unexpected key "retired"');
  });

  it("refuses a version 4 document that retires nobody, since version 3 says that", () => {
    expect(errorOf(edited((doc) => (doc.retired = [])))).toBe("$.retired: is empty, so version 4 has nothing to say about it");
  });

  it("refuses a retired device that is not on the roster", () => {
    expect(errorOf(edited((doc) => (doc.retired = ["zed"])))).toBe("$.retired: zed is retired, and only a device on the roster can be");
  });

  it("refuses names out of order or twice, names that a device cannot have, and what is not a list of names", () => {
    expect(errorOf(edited((doc) => (doc.retired = ["phone", "laptop"])))).toMatch(/^\$\.retired: retired must be in order/);
    expect(errorOf(edited((doc) => (doc.retired = ["laptop", "laptop"])))).toMatch(/^\$\.retired: retired must be in order/);
    expect(errorOf(edited((doc) => (doc.retired = [""])))).toMatch(/^\$\.retired: retired: a device's name must not be empty/);
    expect(errorOf(edited((doc) => (doc.retired = [7])))).toMatch(/^\$\.retired: retired must be names/);
    expect(errorOf(edited((doc) => (doc.retired = "tablet")))).toMatch(/^\$\.retired: retired must be a list of names/);
    expect(errorOf(edited((doc) => (doc.retired = { tablet: true })))).toMatch(/^\$\.retired: retired must be a list of names/);
  });

  it("refuses a retired list that was changed to another that fits, by the digest alone", () => {
    expect(errorOf(edited((doc) => (doc.retired = ["phone"])))).toBe("$.digest: does not match the content, so the copy is damaged");
    expect(errorOf(edited((doc) => (doc.retired = ["laptop", "tablet"])))).toBe("$.digest: does not match the content, so the copy is damaged");
  });

  it("refuses a version it does not know, and says which versions it knows", () => {
    const one = parsed(encodeChecklist(sample()));
    one.version = 6;
    expect(errorOf(JSON.stringify(one))).toBe("$.version: unsupported version 6, this reader knows 1, 2, 3, 4 and 5");
    // A version it does not know is held to the keys of version 1, so a document that has the keys of version 4 fails on the first extra one.
    expect(errorOf(edited((doc) => (doc.version = 6)))).toBe('$: unexpected key "frontier"');
  });
});
