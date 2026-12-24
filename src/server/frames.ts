// Node only: frames are `Buffer`s. Nothing in the browser bundles imports this directory.

/**
 * The kinds of frame a WebSocket carries (RFC 6455, section 5.2).
 *
 * A message is one or more frames: the first says what the message is (`text` or
 * `binary`), the rest are `continuation`, and the last has its `fin` bit set. The
 * other three are control frames, which can come between the frames of a message.
 */
export const Opcode = {
  continuation: 0x0,
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
} as const;

export type Opcode = (typeof Opcode)[keyof typeof Opcode];

/** A control frame is one whose opcode has the high bit of its four set. */
export function isControl(opcode: number): boolean {
  return (opcode & 0x8) !== 0;
}

/** The most a control frame may carry. Its length has to fit in the first length byte. */
export const MAX_CONTROL_PAYLOAD = 125;

/** The codes a close frame can give for why the connection is ending (RFC 6455, section 7.4.1). */
export const CloseCode = {
  normal: 1000,
  goingAway: 1001,
  protocolError: 1002,
  unsupportedData: 1003,
  invalidPayload: 1007,
  policyViolation: 1008,
  tooBig: 1009,
  internalError: 1011,
} as const;

/**
 * The other end broke a rule of the protocol. `code` is the close code to answer with, so a
 * caller can end the connection with the right one and no more thought.
 */
export class ProtocolError extends Error {
  constructor(
    message: string,
    readonly code: number = CloseCode.protocolError,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

/** The most one frame's payload may be unless the caller says otherwise: one mebibyte. */
export const DEFAULT_MAX_PAYLOAD = 1_048_576;

/**
 * Write one frame to send from the server to a client.
 *
 * A server never masks what it sends, so a frame is two bytes of header, an extended
 * length if the payload is 126 bytes or more (2 bytes up to 65535, otherwise 8), and then
 * the payload as it is. The shortest length that fits is always the one used.
 *
 * A control frame is never split and never longer than 125 bytes. Asking for one that is
 * is a mistake in the caller, so it throws instead of writing something a client would
 * close the connection over.
 */
export function encodeFrame(opcode: Opcode, payload: Uint8Array = new Uint8Array(0), fin = true): Buffer {
  if (isControl(opcode)) {
    if (!fin) throw new RangeError("a control frame cannot be split into fragments");
    if (payload.length > MAX_CONTROL_PAYLOAD) {
      throw new RangeError(`a control frame carries at most ${MAX_CONTROL_PAYLOAD} bytes, got ${payload.length}`);
    }
  }
  const length = payload.length;
  const headerLength = length < 126 ? 2 : length <= 0xffff ? 4 : 10;
  const frame = Buffer.allocUnsafe(headerLength + length);
  frame[0] = (fin ? 0x80 : 0) | opcode;
  if (length < 126) {
    frame[1] = length;
  } else if (length <= 0xffff) {
    frame[1] = 126;
    frame.writeUInt16BE(length, 2);
  } else {
    frame[1] = 127;
    frame.writeUInt32BE(Math.floor(length / 0x100000000), 2);
    frame.writeUInt32BE(length >>> 0, 6);
  }
  frame.set(payload, headerLength);
  return frame;
}

/** One frame as it came off the wire, with its payload already unmasked. */
export interface Frame {
  /** True on the last frame of a message. A control frame always has it. */
  readonly fin: boolean;
  readonly opcode: number;
  readonly payload: Buffer;
}

/** A frame that was read, and how many bytes of the input it took up. */
export interface Decoded {
  readonly frame: Frame;
  readonly used: number;
}

/** What a reader insists on. */
export interface DecodeOptions {
  /** The most a single frame may carry. Longer is refused as soon as its length is known. Default one mebibyte. */
  readonly maxPayload?: number;
  /** Refuse a frame that is not masked. A server sets this, because every frame a client sends is. Default false. */
  readonly requireMask?: boolean;
}

/** The opcodes of RFC 6455. The others, 3 to 7 and 11 to 15, are reserved for later and not understood. */
const KNOWN_OPCODES: ReadonlySet<number> = new Set(Object.values(Opcode));

/** What a frame's first bytes say about it, before its payload has arrived. */
export interface FrameHeader {
  readonly fin: boolean;
  readonly opcode: number;
  readonly masked: boolean;
  /** How many bytes of payload follow the header. */
  readonly length: number;
  /** How many bytes the header takes, the mask key included. The payload starts here. */
  readonly size: number;
}

/**
 * Read the start of a frame, and refuse a frame that no honest peer sends as soon as the
 * start shows it, without waiting for the payload: a reserved bit set, an opcode that
 * means nothing, a control frame that is split or longer than 125 bytes, a frame that is
 * not masked when `requireMask` says it must be, a 64-bit length with its top bit set, and
 * a payload longer than `maxPayload` (which gets close code 1009, not 1002).
 *
 * Returns `undefined` while `data` is too short to say how long the frame is. The frame is
 * `size + length` bytes in all, which lets a caller that is collecting bytes know how many
 * it is waiting for.
 */
export function readHeader(data: Uint8Array, options: DecodeOptions = {}): FrameHeader | undefined {
  const maxPayload = options.maxPayload ?? DEFAULT_MAX_PAYLOAD;
  if (data.length < 2) return undefined;
  const first = data[0]!;
  const second = data[1]!;
  const opcode = first & 0x0f;
  const fin = (first & 0x80) !== 0;
  const masked = (second & 0x80) !== 0;
  if ((first & 0x70) !== 0) throw new ProtocolError("a reserved bit is set");
  if (!KNOWN_OPCODES.has(opcode)) throw new ProtocolError(`opcode ${opcode} is not one that is used`);
  if (options.requireMask && !masked) throw new ProtocolError("a client frame is not masked");
  let length = second & 0x7f;
  if (isControl(opcode)) {
    if (!fin) throw new ProtocolError("a control frame is split into fragments");
    if (length > MAX_CONTROL_PAYLOAD) throw new ProtocolError("a control frame is longer than 125 bytes");
  }
  let offset = 2;
  if (length === 126) {
    if (data.length < offset + 2) return undefined;
    length = (data[offset]! << 8) | data[offset + 1]!;
    offset += 2;
  } else if (length === 127) {
    if (data.length < offset + 8) return undefined;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const high = view.getUint32(offset);
    if (high >= 0x80000000) throw new ProtocolError("a frame's length has its top bit set");
    length = high * 0x100000000 + view.getUint32(offset + 4);
    offset += 8;
  }
  if (length > maxPayload) {
    throw new ProtocolError(`a frame carries ${length} bytes, more than the ${maxPayload} allowed`, CloseCode.tooBig);
  }
  return { fin, opcode, masked, length, size: offset + (masked ? 4 : 0) };
}

/**
 * Read one frame from the start of `data`.
 *
 * Returns `undefined` while `data` does not yet hold a whole frame, which is the usual
 * case for a socket: bytes arrive in whatever pieces the network cuts them into. When
 * it does, the result says how many bytes the frame took, so the caller can drop them
 * and read the next. When the mask bit is set, the four bytes before the payload are a key
 * and every payload byte is XORed with the key byte at its position modulo four.
 *
 * It throws what `readHeader` throws.
 */
export function decodeFrame(data: Uint8Array, options: DecodeOptions = {}): Decoded | undefined {
  const header = readHeader(data, options);
  if (!header) return undefined;
  const used = header.size + header.length;
  if (data.length < used) return undefined;
  const payload = Buffer.from(data.subarray(header.size, used));
  if (header.masked) {
    const key = data.subarray(header.size - 4, header.size);
    for (let index = 0; index < payload.length; index += 1) payload[index]! ^= key[index % 4]!;
  }
  return { frame: { fin: header.fin, opcode: header.opcode, payload }, used };
}

/**
 * Turns the bytes a socket delivers into frames.
 *
 * A socket cuts the stream wherever it likes: one chunk can hold half a header, three whole
 * frames, or the middle of a long payload. `push` takes a chunk and returns every frame that
 * it completes, keeping what is left for the next chunk. The reader joins what it holds only
 * when it has all the bytes of what it is waiting for, so a long frame that arrives a byte at
 * a time is copied once, not once per byte.
 *
 * The reader keeps the bytes it is given and does not copy them, so a caller must not change
 * them afterwards. A frame that breaks a rule ends the reader: `push` throws the same
 * `ProtocolError` from then on, because after a bad frame nothing in the stream can be trusted.
 */
export class FrameReader {
  private chunks: Buffer[] = [];
  private held = 0;
  private needed = 2;
  private failure: ProtocolError | undefined;

  constructor(private readonly options: DecodeOptions = {}) {}

  /** How many bytes are held back, waiting for the rest of a frame. */
  get buffered(): number {
    return this.held;
  }

  push(chunk: Uint8Array): Frame[] {
    if (this.failure) throw this.failure;
    if (chunk.length > 0) {
      this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      this.held += chunk.length;
    }
    const frames: Frame[] = [];
    try {
      while (this.held >= this.needed) {
        const data = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.held);
        this.chunks = [data];
        const header = readHeader(data, this.options);
        if (!header) {
          this.needed = this.held + 1;
          break;
        }
        const total = header.size + header.length;
        if (this.held < total) {
          this.needed = total;
          break;
        }
        const decoded = decodeFrame(data, this.options)!;
        frames.push(decoded.frame);
        const rest = data.subarray(decoded.used);
        this.chunks = rest.length > 0 ? [rest] : [];
        this.held = rest.length;
        this.needed = 2;
      }
    } catch (error) {
      if (error instanceof ProtocolError) this.failure = error;
      throw error;
    }
    return frames;
  }
}
