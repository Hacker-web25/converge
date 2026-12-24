import { describe, expect, it } from "vitest";
import { MAX_CONTROL_PAYLOAD, Opcode, encodeFrame, isControl } from "../src/server/frames";

const bytes = (...values: number[]): Buffer => Buffer.from(values);
const text = (value: string): Buffer => Buffer.from(value, "utf8");

describe("encodeFrame", () => {
  it("writes the examples in RFC 6455 section 5.7 that a server sends", () => {
    // a single-frame text message, "Hello"
    expect(encodeFrame(Opcode.text, text("Hello"))).toEqual(bytes(0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f));
    // the same text in two fragments, "Hel" and "lo"
    expect(encodeFrame(Opcode.text, text("Hel"), false)).toEqual(bytes(0x01, 0x03, 0x48, 0x65, 0x6c));
    expect(encodeFrame(Opcode.continuation, text("lo"))).toEqual(bytes(0x80, 0x02, 0x6c, 0x6f));
    // a ping with "Hello"
    expect(encodeFrame(Opcode.ping, text("Hello"))).toEqual(bytes(0x89, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f));
  });

  it("writes a frame with nothing in it as two bytes", () => {
    expect(encodeFrame(Opcode.text)).toEqual(bytes(0x81, 0x00));
    expect(encodeFrame(Opcode.pong)).toEqual(bytes(0x8a, 0x00));
    expect(encodeFrame(Opcode.close)).toEqual(bytes(0x88, 0x00));
  });

  it("never sets the mask bit, because a server does not mask", () => {
    for (const length of [0, 5, 125, 126, 70_000]) {
      const frame = encodeFrame(Opcode.binary, Buffer.alloc(length));
      expect(frame[1]! & 0x80, `length ${length}`).toBe(0);
    }
  });

  it("puts the length in the first byte up to 125 bytes", () => {
    const frame = encodeFrame(Opcode.binary, Buffer.alloc(125, 7));
    expect(frame.subarray(0, 2)).toEqual(bytes(0x82, 125));
    expect(frame).toHaveLength(2 + 125);
  });

  it("uses two more bytes for 126 up to 65535 bytes", () => {
    const small = encodeFrame(Opcode.binary, Buffer.alloc(126));
    expect(small.subarray(0, 4)).toEqual(bytes(0x82, 126, 0x00, 126));
    expect(small).toHaveLength(4 + 126);
    // the RFC's 256-byte example
    expect(encodeFrame(Opcode.binary, Buffer.alloc(256)).subarray(0, 4)).toEqual(bytes(0x82, 0x7e, 0x01, 0x00));
    const large = encodeFrame(Opcode.binary, Buffer.alloc(0xffff));
    expect(large.subarray(0, 4)).toEqual(bytes(0x82, 126, 0xff, 0xff));
    expect(large).toHaveLength(4 + 0xffff);
  });

  it("uses eight more bytes from 65536 bytes", () => {
    // the RFC's 64 KiB example
    const frame = encodeFrame(Opcode.binary, Buffer.alloc(65_536));
    expect(frame.subarray(0, 10)).toEqual(bytes(0x82, 0x7f, 0, 0, 0, 0, 0, 0x01, 0x00, 0x00));
    expect(frame).toHaveLength(10 + 65_536);
  });

  it("copies the payload after the header unchanged", () => {
    const payload = Buffer.from(Array.from({ length: 300 }, (_, index) => index % 251));
    const frame = encodeFrame(Opcode.binary, payload);
    expect(frame.subarray(4)).toEqual(payload);
  });

  it("sets the fin bit unless told the message goes on", () => {
    expect(encodeFrame(Opcode.text, text("a"))[0]! & 0x80).toBe(0x80);
    expect(encodeFrame(Opcode.text, text("a"), false)[0]! & 0x80).toBe(0);
    expect(encodeFrame(Opcode.continuation, text("a"), false)[0]).toBe(0x00);
  });

  it("carries a control frame of 125 bytes but not one of 126, and never in fragments", () => {
    expect(MAX_CONTROL_PAYLOAD).toBe(125);
    expect(() => encodeFrame(Opcode.ping, Buffer.alloc(125))).not.toThrow();
    for (const opcode of [Opcode.ping, Opcode.pong, Opcode.close]) {
      expect(() => encodeFrame(opcode, Buffer.alloc(126)), String(opcode)).toThrow(RangeError);
      expect(() => encodeFrame(opcode, Buffer.alloc(0), false), String(opcode)).toThrow(RangeError);
    }
  });
});

describe("isControl", () => {
  it("is true for close, ping and pong and false for data frames", () => {
    expect([Opcode.close, Opcode.ping, Opcode.pong].map(isControl)).toEqual([true, true, true]);
    expect([Opcode.continuation, Opcode.text, Opcode.binary].map(isControl)).toEqual([false, false, false]);
  });
});
