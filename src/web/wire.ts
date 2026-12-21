import { decodeChecklist, encodeChecklist } from "../codec";
import type { SyncMessage } from "../peer";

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
 * and for a checklist:
 *
 *   { "format": "converge-sync", "version": 1, "from": id, "to": id or "*",
 *     "kind": "state", "reply": true or false, "state": text }
 *
 * where `state` is the checklist as `encodeChecklist` writes it, so it is read
 * back, and checked, by the same code that reads a saved copy.
 */
export function encodeMessage(envelope: Envelope): string {
  const { from, to, message } = envelope;
  const head = { format: WIRE_FORMAT, version: WIRE_VERSION, from, to };
  if (message.kind === "hello") {
    return JSON.stringify({ ...head, kind: "hello", digest: message.digest });
  }
  return JSON.stringify({ ...head, kind: "state", reply: message.reply, state: encodeChecklist(message.state) });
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
  if (data.kind !== "hello" && data.kind !== "state") return { ok: false, error: `unknown kind ${String(data.kind)}` };
  const extra = keyProblem(data, data.kind === "hello" ? HELLO_KEYS : STATE_KEYS);
  if (extra !== undefined) return { ok: false, error: extra };
  const { from, to } = data;
  if (typeof from !== "string") return { ok: false, error: "from must be text" };
  if (typeof to !== "string") return { ok: false, error: "to must be text" };
  const named = nameProblem(from, "from") ?? nameProblem(to, "to");
  if (named !== undefined) return { ok: false, error: named };
  // A message comes from one device. "*" is how a message is addressed to all of them.
  if (from === EVERYONE) return { ok: false, error: "from must be a device" };

  if (data.kind === "hello") {
    if (typeof data.digest !== "string" || !DIGEST.test(data.digest)) {
      return { ok: false, error: "digest must be 14 hex digits" };
    }
    return { ok: true, envelope: { from, to, message: { kind: "hello", digest: data.digest } } };
  }
  if (typeof data.reply !== "boolean") return { ok: false, error: "reply must be true or false" };
  if (typeof data.state !== "string") return { ok: false, error: "state must be text" };
  const state = decodeChecklist(data.state);
  if (!state.ok) return { ok: false, error: `state: ${state.error}` };
  return { ok: true, envelope: { from, to, message: { kind: "state", state: state.state, reply: data.reply } } };
}
