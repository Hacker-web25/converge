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

/**
 * Read text that another tab sent. The text is not trusted: it may come from an
 * older or newer copy of the page, or from something else on the same origin. The
 * reader never throws; it returns the message, or a short reason it was refused.
 */
export function decodeMessage(text: string): DecodedMessage {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  if (!isRecord(data)) return { ok: false, error: "not an object" };
  if (data.format !== WIRE_FORMAT) return { ok: false, error: "not a converge sync message" };
  if (data.version !== WIRE_VERSION) return { ok: false, error: `unknown version ${String(data.version)}` };
  const { from, to } = data;
  if (typeof from !== "string") return { ok: false, error: "from must be text" };
  if (typeof to !== "string") return { ok: false, error: "to must be text" };

  if (data.kind === "hello") {
    if (typeof data.digest !== "string") return { ok: false, error: "digest must be text" };
    return { ok: true, envelope: { from, to, message: { kind: "hello", digest: data.digest } } };
  }
  if (data.kind === "state") {
    if (typeof data.reply !== "boolean") return { ok: false, error: "reply must be true or false" };
    if (typeof data.state !== "string") return { ok: false, error: "state must be text" };
    const state = decodeChecklist(data.state);
    if (!state.ok) return { ok: false, error: `state: ${state.error}` };
    return { ok: true, envelope: { from, to, message: { kind: "state", state: state.state, reply: data.reply } } };
  }
  return { ok: false, error: `unknown kind ${String(data.kind)}` };
}
