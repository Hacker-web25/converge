import { describe, expect, it } from "vitest";
import { CloseCode, Opcode, ProtocolError, readHeader } from "../src/server/frames";
import { clientFrame } from "./helpers/ws-frames";

const bytes = (...values: number[]): Buffer => Buffer.from(values);

describe("readHeader", () => {
  it("says what a frame is and how long, from the start of it alone", () => {
    expect(readHeader(bytes(0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d))).toEqual({
      fin: true,
      opcode: Opcode.text,
      masked: true,
      length: 5,
      size: 6,
    });
    expect(readHeader(bytes(0x01, 0x03))).toEqual({
      fin: false,
      opcode: Opcode.text,
      masked: false,
      length: 3,
      size: 2,
    });
  });

  it("counts the length bytes and the key in the size of the header", () => {
    const sizes = (length: number, masked: boolean): number | undefined =>
      readHeader(
        masked
          ? clientFrame(Opcode.binary, Buffer.alloc(length))
          : Buffer.concat([Buffer.from([0x82]), lengthBytes(length)]),
      )?.size;
    expect(sizes(125, false)).toBe(2);
    expect(sizes(126, false)).toBe(4);
    expect(sizes(65_535, false)).toBe(4);
    expect(sizes(65_536, false)).toBe(10);
    expect(sizes(125, true)).toBe(6);
    expect(sizes(126, true)).toBe(8);
    expect(sizes(65_536, true)).toBe(14);
  });

  it("knows the length of a frame whose payload has not come", () => {
    const header = readHeader(clientFrame(Opcode.binary, Buffer.alloc(70_000)).subarray(0, 14));
    expect(header).toMatchObject({ length: 70_000, size: 14 });
  });

  it("returns nothing while the bytes that give the length are missing", () => {
    expect(readHeader(bytes())).toBeUndefined();
    expect(readHeader(bytes(0x82))).toBeUndefined();
    expect(readHeader(bytes(0x82, 126))).toBeUndefined();
    expect(readHeader(bytes(0x82, 126, 1))).toBeUndefined();
    expect(readHeader(bytes(0x82, 127, 0, 0, 0, 0, 0, 0, 1))).toBeUndefined();
    expect(readHeader(bytes(0x82, 126, 1, 0))).toMatchObject({ length: 256 });
  });

  it("applies the rules and the limit, as decodeFrame does", () => {
    expect(() => readHeader(bytes(0xc1, 0x00))).toThrow(ProtocolError);
    expect(() => readHeader(bytes(0x83, 0x00))).toThrow(ProtocolError);
    expect(() => readHeader(bytes(0x82, 0x00), { requireMask: true })).toThrow(ProtocolError);
    try {
      readHeader(bytes(0x82, 126, 1, 0), { maxPayload: 255 });
      throw new Error("not refused");
    } catch (error) {
      expect((error as ProtocolError).code).toBe(CloseCode.tooBig);
    }
  });
});

describe("readHeader and very long lengths", () => {
  it("counts the top half of a 64-bit length, so 2^32 plus five is far over the limit and not five", () => {
    const header = Buffer.concat([Buffer.from([0x82, 0xff]), Buffer.from([0, 0, 0, 1, 0, 0, 0, 5])]);
    let caught: unknown;
    try {
      readHeader(header);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProtocolError);
    expect((caught as ProtocolError).code).toBe(CloseCode.tooBig);
    expect((caught as ProtocolError).message).toMatch(/4294967301/);
  });

  it("gives the length of a header whose 64-bit length has a top half, when the limit allows it", () => {
    const header = Buffer.concat([Buffer.from([0x82, 0xff]), Buffer.from([0, 0, 0, 1, 0, 0, 0, 5])]);
    expect(readHeader(header, { maxPayload: 2 ** 33 })?.length).toBe(2 ** 32 + 5);
  });
});

function lengthBytes(length: number): Buffer {
  if (length < 126) return Buffer.from([length]);
  if (length <= 0xffff) return Buffer.from([126, length >> 8, length & 0xff]);
  const out = Buffer.alloc(9);
  out[0] = 127;
  out.writeUInt32BE(Math.floor(length / 0x100000000), 1);
  out.writeUInt32BE(length >>> 0, 5);
  return out;
}
