// Node only: payloads are `Buffer`s. Nothing in the browser bundles imports this directory.
import { CloseCode, MAX_CONTROL_PAYLOAD, Opcode, ProtocolError, isControl, type Frame } from "./frames";

/** Something the other end sent that is whole: a message, or a control frame. */
export type Incoming =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "binary"; readonly data: Buffer }
  | { readonly kind: "ping"; readonly payload: Buffer }
  | { readonly kind: "pong"; readonly payload: Buffer }
  | { readonly kind: "close"; readonly code: number | undefined; readonly reason: string };

/** What an assembler insists on. */
export interface AssemblerOptions {
  /** The most one message may carry, counting all its fragments. Default one mebibyte. */
  readonly maxMessage?: number;
}

const DEFAULT_MAX_MESSAGE = 1_048_576;

/**
 * Puts the frames of a stream together into the messages they carry.
 *
 * A message is one text or binary frame, or a first frame of either kind followed by
 * continuation frames up to one with its fin bit set. A ping or pong may come between the
 * fragments of a message and is handed over at once; it does not end the message in progress.
 *
 * It throws a `ProtocolError` when the sequence is wrong (a new message started before the
 * last one finished, a continuation with nothing to continue), when a message grows past
 * `maxMessage` (code 1009), or when a text message is not valid UTF-8 (code 1007). The text
 * is checked only once it is whole, because a character can be cut between two fragments.
 */
export class MessageAssembler {
  private readonly maxMessage: number;
  private kind: "text" | "binary" | undefined;
  private parts: Buffer[] = [];
  private size = 0;

  constructor(options: AssemblerOptions = {}) {
    this.maxMessage = options.maxMessage ?? DEFAULT_MAX_MESSAGE;
  }

  /** Take one frame. Returns what it completes, or `undefined` if it is a fragment with more to come. */
  accept(frame: Frame): Incoming | undefined {
    if (isControl(frame.opcode)) return this.control(frame);
    if (frame.opcode === Opcode.continuation) {
      if (this.kind === undefined) throw new ProtocolError("a continuation frame has nothing to continue");
    } else {
      if (this.kind !== undefined) throw new ProtocolError("a new message started before the last one ended");
      this.kind = frame.opcode === Opcode.text ? "text" : "binary";
    }
    this.size += frame.payload.length;
    if (this.size > this.maxMessage) {
      throw new ProtocolError(`a message is longer than the ${this.maxMessage} bytes allowed`, CloseCode.tooBig);
    }
    this.parts.push(frame.payload);
    if (!frame.fin) return undefined;
    const kind = this.kind;
    const data = this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts, this.size);
    this.kind = undefined;
    this.parts = [];
    this.size = 0;
    if (kind === "binary") return { kind: "binary", data };
    return { kind: "text", text: decodeUtf8(data) };
  }

  private control(frame: Frame): Incoming {
    if (frame.opcode === Opcode.ping) return { kind: "ping", payload: frame.payload };
    if (frame.opcode === Opcode.pong) return { kind: "pong", payload: frame.payload };
    return { kind: "close", ...parseClose(frame.payload) };
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Read UTF-8, refusing bytes that are not valid in it, which a peer sending text must not send. */
export function decodeUtf8(data: Uint8Array): string {
  try {
    return decoder.decode(data);
  } catch {
    throw new ProtocolError("a text message is not valid UTF-8", CloseCode.invalidPayload);
  }
}

/**
 * Whether a close code may appear in a close frame. The codes 1004, 1005, 1006 and 1015 are
 * for a program to say what happened and are never sent; 1012 and up to 2999 are not given
 * out for use; 3000 to 4999 belong to libraries and applications.
 */
export function isSendableCloseCode(code: number): boolean {
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1011) || (code >= 3000 && code <= 4999);
}

/**
 * Read what a close frame says: an optional code of two bytes, then an optional reason in UTF-8.
 * A frame with nothing in it is allowed and gives no code. One byte is not a code, and a code
 * that may not be sent is as bad as a reason that is not text.
 */
export function parseClose(payload: Buffer): { code: number | undefined; reason: string } {
  if (payload.length === 0) return { code: undefined, reason: "" };
  if (payload.length === 1) throw new ProtocolError("a close frame has one byte, not a code");
  const code = payload.readUInt16BE(0);
  if (!isSendableCloseCode(code)) throw new ProtocolError(`close code ${code} is not one that may be sent`);
  return { code, reason: decodeUtf8(payload.subarray(2)) };
}

/**
 * Write what goes in a close frame. A reason that does not fit in the 123 bytes a control frame
 * has left after the code is cut short, never in the middle of a character.
 */
export function closePayload(code: number, reason = ""): Buffer {
  if (!isSendableCloseCode(code)) throw new RangeError(`close code ${code} may not be sent`);
  const room = MAX_CONTROL_PAYLOAD - 2;
  let kept = Buffer.from(reason, "utf8");
  if (kept.length > room) {
    let end = room;
    while (end > 0 && (kept[end]! & 0xc0) === 0x80) end -= 1;
    kept = kept.subarray(0, end);
  }
  const out = Buffer.alloc(2 + kept.length);
  out.writeUInt16BE(code, 0);
  kept.copy(out, 2);
  return out;
}
