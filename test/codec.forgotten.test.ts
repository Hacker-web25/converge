import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, setDone, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { FORGOTTEN_VERSION, decodeChecklist, encodeChecklist, encodeSaved } from "../src/codec";
import { digestOf, fingerprintOf } from "../src/digest";
import { canonicalFrontier, frontierOf, sameFrontier, type Frontier } from "../src/frontier";
import { canonicalForgotten, forgottenList, sameForgotten, type Forgotten } from "../src/forgotten";
import { tagOf } from "../src/orset";
import { canonicalMembership, retiredOf, sameMembership, type Membership } from "../src/roster";

const tag = (wall: number, counter = 0, node = "phone") => tagOf({ wall, counter, node });
const forgot = (...tags: string[]): Forgotten => new Set(tags);

function sample(): ChecklistState {
  const phone = new HybridClock("phone", () => 5_000);
  const laptop = new HybridClock("laptop", () => 6_000);
  const milk = addItem(emptyChecklist(), phone, "milk");
  const eggs = addItem(emptyChecklist(), laptop, "eggs");
  return setDone(mergeChecklists(milk.state, eggs.state), phone, milk.id, true);
}

type Doc = any;

const managed = (names: string[], retired: string[] = []): Membership => ({
  roster: new Set(names),
  joining: false,
  ...(retired.length === 0 ? {} : { retired: new Set(retired) }),
});

/**
 * The digest of a version 5 document, worked out here from what the format says, so that the documents
 * below are made by hand and not by the writer: the checklist's digest, the frontier, the membership and the
 * forgotten tags, each in its canonical text, joined by colons.
 */
function digestFor(state: ChecklistState, frontier: Frontier, membership: Membership, forgotten: Forgotten): string {
  return fingerprintOf(
    [digestOf(state), canonicalFrontier(frontier), canonicalMembership(membership), canonicalForgotten(forgotten)].join(":"),
  );
}

/** A version 5 document made by hand: the sample list, the roster laptop and phone, nobody retired, and two forgotten tags. */
function document(
  membership: Membership = managed(["laptop", "phone"]),
  forgotten: Forgotten = forgot(tag(100), tag(200, 1, "laptop")),
): Doc {
  const state = sample();
  const frontier = frontierOf(state);
  const base = JSON.parse(encodeSaved(state, frontier, managed(["laptop", "phone"])));
  const { digest: _digest, ...rest } = base;
  return {
    ...rest,
    version: FORGOTTEN_VERSION,
    roster: [...membership.roster].sort(),
    joining: membership.joining,
    retired: [...retiredOf(membership)].sort(),
    cleared: forgottenList(forgotten),
    digest: digestFor(state, frontier, membership, forgotten),
  };
}

function decoded(doc: unknown) {
  const result = decodeChecklist(JSON.stringify(doc));
  if (!result.ok) throw new Error(result.error);
  return result;
}

function errorOf(doc: unknown): string {
  const result = decodeChecklist(typeof doc === "string" ? doc : JSON.stringify(doc));
  if (result.ok) throw new Error("expected the text to be refused");
  return result.error;
}

describe("version 5", () => {
  it("is the version after 4", () => {
    expect(FORGOTTEN_VERSION).toBe(5);
  });
});

describe("decodeChecklist on a version 5 document", () => {
  it("gives back the list, the frontier, the membership, the forgotten tags and the version", () => {
    const result = decoded(document());
    expect(result.version).toBe(5);
    expect(result.state.items.adds.size).toBe(2);
    expect(sameFrontier(result.frontier, frontierOf(sample()))).toBe(true);
    expect(sameMembership(result.membership, managed(["laptop", "phone"]))).toBe(true);
    expect(sameForgotten(result.forgotten, forgot(tag(100), tag(200, 1, "laptop")))).toBe(true);
  });

  it("reads the retired devices, and leaves the key off the membership when nobody was retired", () => {
    const retired = decoded(document(managed(["laptop", "phone", "tablet"], ["tablet"])));
    expect(sameMembership(retired.membership, managed(["laptop", "phone", "tablet"], ["tablet"]))).toBe(true);
    expect(decoded(document()).membership).not.toHaveProperty("retired");
  });

  it("reads a device that is not managed, with no roster and not joining, since a device can forget on a roster its caller gave it", () => {
    const result = decoded(document({ roster: new Set(), joining: false }));
    expect(result.membership.roster.size).toBe(0);
    expect(result.membership.joining).toBe(false);
    expect(result.forgotten.size).toBe(2);
  });

  it("reads a device that is still joining", () => {
    const result = decoded(document({ roster: new Set(), joining: true }));
    expect(result.membership.joining).toBe(true);
  });
});

describe("the other versions say nothing was forgotten", () => {
  it("gives an empty set for version 1, 2, 3 and 4", () => {
    const state = sample();
    const frontier = frontierOf(state);
    const texts = [
      encodeChecklist(state),
      encodeSaved(state, frontier),
      encodeSaved(state, frontier, managed(["laptop", "phone"])),
      encodeSaved(state, frontier, managed(["laptop", "phone"], ["phone"])),
    ];
    const versions = texts.map((text) => {
      const result = decodeChecklist(text);
      if (!result.ok) throw new Error(result.error);
      expect(result.forgotten.size).toBe(0);
      return result.version;
    });
    expect(versions).toEqual([1, 2, 3, 4]);
  });
});

describe("what a version 5 document must be", () => {
  it("has exactly the keys of version 5: none missing and none extra", () => {
    for (const key of ["cleared", "retired", "roster", "joining", "frontier"]) {
      const doc = document();
      delete doc[key];
      expect(errorOf(doc), key).toBe(`$: missing key "${key}"`);
    }
    expect(errorOf({ ...document(), extra: 1 })).toBe('$: unexpected key "extra"');
  });

  it("names at least one forgotten tag, since a device that forgot nothing writes an older version", () => {
    expect(errorOf({ ...document(), cleared: [], digest: digestFor(sample(), frontierOf(sample()), managed(["laptop", "phone"]), forgot()) })).toBe(
      "$.cleared: is empty, so version 5 has nothing to say about it",
    );
  });

  it("refuses forgotten tags that are not a list of tags in order, and says where", () => {
    expect(errorOf({ ...document(), cleared: "a" })).toBe("$.cleared: cleared must be a list of tags");
    expect(errorOf({ ...document(), cleared: [tag(1), 5] })).toBe("$.cleared: cleared[1] is not a tag as this program writes them");
    expect(errorOf({ ...document(), cleared: [tag(1), "01:0:phone"] })).toBe("$.cleared: cleared[1] is not a tag as this program writes them");
    expect(errorOf({ ...document(), cleared: [tag(5), tag(4)] })).toBe(
      "$.cleared: cleared[1] is not after the one before it, so it is out of order or appears twice",
    );
    expect(errorOf({ ...document(), cleared: [tag(5), tag(5)] })).toContain("cleared[1]");
  });

  it("holds the same rules for the roster as version 3 does, except that it may be empty", () => {
    expect(errorOf({ ...document(), roster: ["phone", "laptop"] })).toContain("$.roster:");
    expect(errorOf({ ...document(), joining: "no" })).toBe("$.joining: must be true or false");
    expect(errorOf({ ...document(), joining: true })).toBe("$.joining: is true although the device holds a roster, so it is not joining");
  });

  it("refuses a device that is joining and holds a roster of a single name, as it does one of many", () => {
    expect(errorOf({ ...document(managed(["phone"])), joining: true })).toBe(
      "$.joining: is true although the device holds a roster, so it is not joining",
    );
  });

  it("holds the same rules for the retired devices as version 4 does, except that there may be none", () => {
    expect(errorOf({ ...document(), retired: ["tablet"] })).toBe("$.retired: tablet is retired, and only a device on the roster can be");
    expect(errorOf({ ...document(managed(["a", "b", "c"], ["b", "c"])), retired: ["c", "b"] })).toContain("$.retired:");
    expect(errorOf({ ...document(), retired: "phone" })).toContain("$.retired:");
  });

  it("is refused by the digest alone when the forgotten tags were changed to others that fit", () => {
    expect(errorOf({ ...document(), cleared: [tag(100), tag(201, 1, "laptop")] })).toBe(
      "$.digest: does not match the content, so the copy is damaged",
    );
    expect(errorOf({ ...document(), cleared: [tag(100)] })).toBe("$.digest: does not match the content, so the copy is damaged");
  });

  it("is refused by the digest alone when the roster, the flag or the retired devices were changed to others that fit", () => {
    expect(errorOf({ ...document(), roster: ["laptop", "phone", "tablet"] })).toBe("$.digest: does not match the content, so the copy is damaged");
    expect(errorOf({ ...document(managed(["laptop", "phone", "tablet"], ["tablet"])), retired: [] })).toBe(
      "$.digest: does not match the content, so the copy is damaged",
    );
  });

  it("is refused for a frontier that is behind the list, as every saved version is", () => {
    expect(errorOf({ ...document(), frontier: [] })).toContain("$.frontier");
  });
});

describe("the versions it does not know", () => {
  it("names the ones it does, and version 6 is not one of them", () => {
    expect(errorOf({ ...document(), version: 6 })).toBe('$: unexpected key "frontier"');
    const one = JSON.parse(encodeChecklist(sample()));
    one.version = 6;
    expect(errorOf(one)).toBe("$.version: unsupported version 6, this reader knows 1, 2, 3, 4 and 5");
  });

  it("holds a document of version 4 to the keys of version 4, so one that has the forgotten tags is refused", () => {
    expect(errorOf({ ...document(), version: 4 })).toBe('$: unexpected key "cleared"');
    expect(errorOf({ ...document(), version: 3 })).toBe('$: unexpected key "retired"');
  });
});
