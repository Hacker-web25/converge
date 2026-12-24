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

/**
 * Read one frame from the start of `data`.
 *
 * Returns `undefined` while `data` does not yet hold a whole frame, which is the usual
 * case for a socket: bytes arrive in whatever pieces the network cuts them into. When
 * it does, the result says how many bytes the frame took, so the caller can drop them
 * and read the next. The header is read as the RFC lays it out: the first byte holds the
 * `fin` bit, three reserved bits and the opcode; the second holds the mask bit and a
 * length of up to 125, or 126 or 127 to say that the real length follows in 2 or 8 bytes.
 * When the mask bit is set, four bytes of key come next and every payload byte is
 * XORed with the key byte at its position modulo four.
 */
export function decodeFrame(data: Uint8Array): Decoded | undefined {
  if (data.length < 2) return undefined;
  const first = data[0]!;
  const second = data[1]!;
  const masked = (second & 0x80) !== 0;
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (data.length < offset + 2) return undefined;
    length = (data[offset]! << 8) | data[offset + 1]!;
    offset += 2;
  } else if (length === 127) {
    if (data.length < offset + 8) return undefined;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    length = view.getUint32(offset) * 0x100000000 + view.getUint32(offset + 4);
    offset += 8;
  }
  const keyLength = masked ? 4 : 0;
  if (data.length < offset + keyLength + length) return undefined;
  const key = data.subarray(offset, offset + keyLength);
  offset += keyLength;
  const payload = Buffer.from(data.subarray(offset, offset + length));
  if (masked) {
    for (let index = 0; index < payload.length; index += 1) payload[index]! ^= key[index % 4]!;
  }
  return {
    frame: { fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload },
    used: offset + length,
  };
}
