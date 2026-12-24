import type { Opcode } from "../../src/server/frames";

/**
 * Write a frame the way a browser does: with the mask bit set and a four-byte key, and
 * every payload byte XORed with the key. The writer in `src/server` never masks, so a test
 * that needs to play a client builds its frames here.
 */
export function clientFrame(
  opcode: Opcode | number,
  payload: Uint8Array = new Uint8Array(0),
  options: { readonly fin?: boolean; readonly key?: readonly number[]; readonly reserved?: number } = {},
): Buffer {
  const key = options.key ?? [0x37, 0xfa, 0x21, 0x3d];
  const length = payload.length;
  const lengthBytes =
    length < 126
      ? Buffer.from([0x80 | length])
      : length <= 0xffff
        ? Buffer.from([0x80 | 126, length >> 8, length & 0xff])
        : (() => {
            const bytes = Buffer.alloc(9);
            bytes[0] = 0x80 | 127;
            bytes.writeUInt32BE(Math.floor(length / 0x100000000), 1);
            bytes.writeUInt32BE(length >>> 0, 5);
            return bytes;
          })();
  const first = ((options.fin ?? true) ? 0x80 : 0) | ((options.reserved ?? 0) << 4) | opcode;
  const body = Buffer.from(payload);
  for (let index = 0; index < body.length; index += 1) body[index]! ^= key[index % 4]!;
  return Buffer.concat([Buffer.from([first]), lengthBytes, Buffer.from(key), body]);
}
