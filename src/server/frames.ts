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
