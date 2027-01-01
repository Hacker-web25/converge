import { FINGERPRINT_LENGTH, MAX_BUCKETS } from "../buckets";
import { decodeChecklist, encodeChecklist } from "../codec";
import { byCode } from "../order";
import { isTag } from "../orset";
import { MAX_NOTICE_TAGS, type SyncMessage } from "../peer";
import { membersOf, membershipProblem, readMembers } from "../roster";

/** Names the kind of text, so something else is not mistaken for a sync message. */
export const WIRE_FORMAT = "converge-sync";

/**
 * Version of the layout below. A reader that meets a version it does not know
 * must refuse the message rather than guess at it: another tab may be running
 * an older or newer copy of the page.
 */
export const WIRE_VERSION = 1;

/** The address of a message meant for every device that hears it. */
export const EVERYONE = "*";

/**
 * The longest text a device will read. A checklist cannot be larger than what a
 * browser lets one page keep in its storage, a few million characters, so a longer
 * text is not a message from a device. It is refused before it is parsed.
 */
export const MAX_MESSAGE_LENGTH = 2_500_000;

/** The longest a device's name may be. */
export const MAX_NAME_LENGTH = 100;

/** A message with the names of who sent it and who it is for. */
export interface Envelope {
  readonly from: string;
  /** A device's name, or `EVERYONE`. */
  readonly to: string;
  readonly message: SyncMessage;
}

/**
 * Write a message as text that can be sent between tabs.
 *
 * Layout, version 1, for a greeting:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "hello", "digest": "14 hex digits" }
 *
 * for a checklist, or a part of one:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "state", "reply": true or false, "state": text }
 *
 * for the fingerprints of the groups a long list is sorted into:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "summary", "digest": "14 hex digits", "count": groups,
 *     "digests": "14 hex digits for each group" }
 *
 * and for the items of the groups that differ:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "slice", "count": groups, "buckets": [group numbers], "state": text }
 *
 * and, to say that what a device sent was not taken because its clock is too far ahead
 * of the receiver's:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "refused", "aheadBy": milliseconds, "limit": milliseconds }
 *
 * and, to say that a device held removals and has forgotten them, with the tags in order:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "cleared", "tags": [tag, ...] }
 *
 * and, to say which devices the sender counts, with the names in order:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "roster", "reply": true or false, "members": [name, ...] }
 *
 * and, when some of the devices it counts out were retired, the retired ones after the members, again in order:
 *
 *   { ..., "kind": "roster", "reply": true or false, "members": [name, ...], "retired": [name, ...] }
 *
 * `retired` is left off when nobody was retired and is never empty when it is there, so a roster that retires no
 * device is the text it was before devices could be retired, and a name in it is one of the members. A page from
 * before it existed refuses the message for an unexpected key, and goes on with the roster it has.
 *
 * A device that has a roster adds `"rosterDigest": "14 hex digits"` to a hello, state, summary, slice or cleared,
 * the fingerprint of the roster it counts. A device that has none leaves it off, and so a message
 * from a device that is not managed is the text it has always been. A page from before it existed refuses
 * a message that has it, for an unexpected key, which is only seen between a device that has a roster
 * and a page that cannot have one.
 *
 * where `state` is the checklist as `encodeChecklist` writes it, so it is read
 * back, and checked, by the same code that reads a saved copy. A page from before
 * `summary` and `slice` existed refuses them as an unknown kind, and goes on
 * answering greetings with whole checklists; a page from before `refused` existed
 * does the same with that one, and the device that sent it is simply not told. A page from
 * before `cleared` existed does nothing with it either, and a device that is sent removals
 * by such a page never hears that they were forgotten, so it goes on holding them. A page from
 * before `roster` existed counts it as an unknown kind, and goes on with no roster.
 */
export function encodeMessage(envelope: Envelope): string {
  const { from, to, message } = envelope;
  const head = { format: WIRE_FORMAT, version: WIRE_VERSION, from, to };
  // A device that has no roster leaves the fingerprint off, so what it writes is what it always wrote.
  const mark = "rosterDigest" in message && message.rosterDigest !== undefined ? { rosterDigest: message.rosterDigest } : {};
  switch (message.kind) {
    case "hello":
      return JSON.stringify({ ...head, kind: "hello", digest: message.digest, ...mark });
    case "state":
      return JSON.stringify({ ...head, kind: "state", reply: message.reply, state: encodeChecklist(message.state), ...mark });
    case "summary":
      return JSON.stringify({
        ...head,
        kind: "summary",
        digest: message.digest,
        count: message.count,
        digests: message.digests,
        ...mark,
      });
    case "slice":
      return JSON.stringify({
        ...head,
        kind: "slice",
        count: message.count,
        buckets: message.buckets,
        state: encodeChecklist(message.state),
        ...mark,
      });
    case "refused":
      return JSON.stringify({ ...head, kind: "refused", aheadBy: message.aheadBy, limit: message.limit });
    case "cleared":
      return JSON.stringify({ ...head, kind: "cleared", tags: message.tags, ...mark });
    case "roster":
      return JSON.stringify({
        ...head,
        kind: "roster",
        reply: message.reply,
        members: membersOf(message.roster),
        // Left off when nobody was retired, so that the text of a roster that retires no one did not change.
        ...(message.retired === undefined || message.retired.size === 0 ? {} : { retired: membersOf(message.retired) }),
      });
  }
}

/** What `decodeMessage` gives back: the message, or the first thing wrong with the text. */
export type DecodedMessage =
  | { readonly ok: true; readonly envelope: Envelope }
  | { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const HELLO_KEYS = ["format", "version", "from", "to", "kind", "digest"];
const STATE_KEYS = ["format", "version", "from", "to", "kind", "reply", "state"];
const SUMMARY_KEYS = ["format", "version", "from", "to", "kind", "digest", "count", "digests"];
const SLICE_KEYS = ["format", "version", "from", "to", "kind", "count", "buckets", "state"];
const REFUSED_KEYS = ["format", "version", "from", "to", "kind", "aheadBy", "limit"];
const CLEARED_KEYS = ["format", "version", "from", "to", "kind", "tags"];
const ROSTER_KEYS = ["format", "version", "from", "to", "kind", "reply", "members"];

/** The kinds of message that can carry `rosterDigest`: the ones that can show another device that the sender holds something. */
const MARKED: ReadonlySet<string> = new Set(["hello", "state", "summary", "slice", "cleared"]);

const KEYS: Readonly<Record<SyncMessage["kind"], readonly string[]>> = {
  hello: HELLO_KEYS,
  state: STATE_KEYS,
  summary: SUMMARY_KEYS,
  slice: SLICE_KEYS,
  refused: REFUSED_KEYS,
  cleared: CLEARED_KEYS,
  roster: ROSTER_KEYS,
};

/** The first key that is missing or extra, as a reason, or undefined when the keys are exactly these. */
function keyProblem(data: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    if (!Object.hasOwn(data, key)) return `${key} is missing`;
  }
  for (const key of Object.keys(data)) {
    if (!keys.includes(key)) return `unexpected ${key}`;
  }
  return undefined;
}

/** A device's name: text, not empty, not too long. */
function nameProblem(name: string, what: string): string | undefined {
  if (name === "") return `${what} must not be empty`;
  if (name.length > MAX_NAME_LENGTH) return `${what} is too long`;
  return undefined;
}

/** A digest as `digestOf` writes it: 14 hex digits. */
const DIGEST = /^[0-9a-f]{14}$/;

/**
 * Read text that another tab sent. The text is not trusted: it may come from an
 * older or newer copy of the page, or from something else on the same origin. The
 * reader never throws; it returns the message, or a short reason it was refused.
 */
export function decodeMessage(text: string): DecodedMessage {
  if (text.length > MAX_MESSAGE_LENGTH) return { ok: false, error: "too long" };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  if (!isRecord(data)) return { ok: false, error: "not an object" };
  if (data.format !== WIRE_FORMAT) return { ok: false, error: "not a converge sync message" };
  if (data.version !== WIRE_VERSION) return { ok: false, error: `unknown version ${String(data.version)}` };
  if (typeof data.kind !== "string" || !Object.hasOwn(KEYS, data.kind)) {
    return { ok: false, error: `unknown kind ${String(data.kind)}` };
  }
  const kind = data.kind as SyncMessage["kind"];
  const marked = MARKED.has(kind) && Object.hasOwn(data, "rosterDigest");
  const retiring = kind === "roster" && Object.hasOwn(data, "retired");
  const extra = keyProblem(data, [...KEYS[kind], ...(marked ? ["rosterDigest"] : []), ...(retiring ? ["retired"] : [])]);
  if (extra !== undefined) return { ok: false, error: extra };
  const { from, to } = data;
  if (typeof from !== "string") return { ok: false, error: "from must be text" };
  if (typeof to !== "string") return { ok: false, error: "to must be text" };
  const named = nameProblem(from, "from") ?? nameProblem(to, "to");
  if (named !== undefined) return { ok: false, error: named };
  // A message comes from one device. "*" is how a message is addressed to all of them.
  if (from === EVERYONE) return { ok: false, error: "from must be a device" };

  const decoded = decodeBody(kind, data, from, to);
  if (!decoded.ok || !marked) return decoded;
  // The fingerprint of the roster the sender counts, which is on the message of a device that has one.
  const rosterDigest = data.rosterDigest;
  if (typeof rosterDigest !== "string" || !DIGEST.test(rosterDigest)) {
    return { ok: false, error: "rosterDigest must be 14 hex digits" };
  }
  return { ok: true, envelope: { ...decoded.envelope, message: { ...decoded.envelope.message, rosterDigest } as SyncMessage } };
}

/** Read what is particular to each kind of message, once the parts every message has have been checked. */
function decodeBody(kind: SyncMessage["kind"], data: Record<string, unknown>, from: string, to: string): DecodedMessage {
  if (kind === "hello") {
    if (typeof data.digest !== "string" || !DIGEST.test(data.digest)) {
      return { ok: false, error: "digest must be 14 hex digits" };
    }
    return { ok: true, envelope: { from, to, message: { kind: "hello", digest: data.digest } } };
  }
  if (kind === "refused") return decodeRefused(data, from, to);
  if (kind === "cleared") return decodeCleared(data, from, to);
  if (kind === "roster") return decodeRoster(data, from, to);
  if (kind === "summary" || kind === "slice") return decodeGroups(kind, data, from, to);
  if (typeof data.reply !== "boolean") return { ok: false, error: "reply must be true or false" };
  if (typeof data.state !== "string") return { ok: false, error: "state must be text" };
  const state = decodeChecklist(data.state);
  if (!state.ok) return { ok: false, error: `state: ${state.error}` };
  return { ok: true, envelope: { from, to, message: { kind: "state", state: state.state, reply: data.reply } } };
}

/** A length of time in a `refused` message: a finite number of milliseconds, not negative. */
function isMilliseconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Read what is particular to a `refused` message. It only makes sense when the stamp was further ahead than the limit. */
function decodeRefused(data: Record<string, unknown>, from: string, to: string): DecodedMessage {
  if (!isMilliseconds(data.aheadBy)) return { ok: false, error: "aheadBy must be a length of time in milliseconds" };
  if (!isMilliseconds(data.limit)) return { ok: false, error: "limit must be a length of time in milliseconds" };
  if (data.aheadBy <= data.limit) return { ok: false, error: "aheadBy must be more than limit" };
  return { ok: true, envelope: { from, to, message: { kind: "refused", aheadBy: data.aheadBy, limit: data.limit } } };
}

/** Read what is particular to a `cleared` message: a list of tags, each as this program writes them, in order and none twice. */
function decodeCleared(data: Record<string, unknown>, from: string, to: string): DecodedMessage {
  const tags = data.tags;
  if (!Array.isArray(tags) || tags.length === 0) return { ok: false, error: "tags must be a list of at least one tag" };
  if (tags.length > MAX_NOTICE_TAGS) return { ok: false, error: `tags must name no more than ${MAX_NOTICE_TAGS}` };
  let last: string | undefined;
  for (const tag of tags) {
    if (typeof tag !== "string" || !isTag(tag)) return { ok: false, error: "tags must be tags as this program writes them" };
    if (last !== undefined && byCode(last, tag) >= 0) {
      return { ok: false, error: "tags must be in order, each after the one before" };
    }
    last = tag;
  }
  return { ok: true, envelope: { from, to, message: { kind: "cleared", tags: tags as string[] } } };
}

/**
 * Read what is particular to a `roster` message: whether the sender wants one back, the names it counts, and, when
 * the key is there, the ones among them that were retired. The key is only there when it names someone, and it
 * names only devices on the roster, which is the rule a saved roster is held to.
 */
function decodeRoster(data: Record<string, unknown>, from: string, to: string): DecodedMessage {
  if (typeof data.reply !== "boolean") return { ok: false, error: "reply must be true or false" };
  const read = readMembers(data.members);
  if (!read.ok) return { ok: false, error: read.error };
  if (!Object.hasOwn(data, "retired")) {
    return { ok: true, envelope: { from, to, message: { kind: "roster", roster: read.roster, reply: data.reply } } };
  }
  const retired = readMembers(data.retired, "retired");
  if (!retired.ok) return { ok: false, error: retired.error };
  if (retired.roster.size === 0) return { ok: false, error: "retired is empty, so it is left off" };
  const problem = membershipProblem({ roster: read.roster, joining: false, retired: retired.roster });
  if (problem !== undefined) return { ok: false, error: problem };
  return { ok: true, envelope: { from, to, message: { kind: "roster", roster: read.roster, reply: data.reply, retired: retired.roster } } };
}

/** The number of groups in a summary or a slice: a whole number from 1 up to the most. */
function countProblem(count: unknown): string | undefined {
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1 || count > MAX_BUCKETS) {
    return `count must be a whole number from 1 to ${MAX_BUCKETS}`;
  }
  return undefined;
}

/** Read what is particular to a summary or a slice, once the parts every message has have been checked. */
function decodeGroups(
  kind: "summary" | "slice",
  data: Record<string, unknown>,
  from: string,
  to: string,
): DecodedMessage {
  const count = data.count;
  const bad = countProblem(count);
  if (bad !== undefined || typeof count !== "number") return { ok: false, error: bad ?? "count must be a number" };

  if (kind === "summary") {
    if (typeof data.digest !== "string" || !DIGEST.test(data.digest)) {
      return { ok: false, error: "digest must be 14 hex digits" };
    }
    const digests = data.digests;
    if (typeof digests !== "string" || digests.length !== count * FINGERPRINT_LENGTH || !/^[0-9a-f]*$/.test(digests)) {
      return { ok: false, error: `digests must be ${FINGERPRINT_LENGTH} hex digits for each of the ${count} groups` };
    }
    return { ok: true, envelope: { from, to, message: { kind: "summary", digest: data.digest, count, digests } } };
  }

  const buckets = data.buckets;
  if (!Array.isArray(buckets) || buckets.length === 0 || buckets.length > count) {
    return { ok: false, error: "buckets must be a list of group numbers, at least one and no more than the groups there are" };
  }
  let last = -1;
  for (const bucket of buckets) {
    if (typeof bucket !== "number" || !Number.isSafeInteger(bucket) || bucket <= last || bucket >= count) {
      return { ok: false, error: "buckets must be whole numbers below count, each larger than the one before" };
    }
    last = bucket;
  }
  if (typeof data.state !== "string") return { ok: false, error: "state must be text" };
  const state = decodeChecklist(data.state);
  if (!state.ok) return { ok: false, error: `state: ${state.error}` };
  return { ok: true, envelope: { from, to, message: { kind: "slice", count, buckets: buckets as number[], state: state.state } } };
}
