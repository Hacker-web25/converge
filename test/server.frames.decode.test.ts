import { describe, expect, it } from "vitest";
import { Opcode, decodeFrame, encodeFrame } from "../src/server/frames";
import { clientFrame } from "./helpers/ws-frames";

const bytes = (...values: number[]): Buffer => Buffer.from(values);
const text = (value: string): Buffer => Buffer.from(value, "utf8");

describe("decodeFrame", () => {
  it("reads the masked examples in RFC 6455 section 5.7", () => {
    const hello = decodeFrame(bytes(0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58));
    expect(hello).toEqual({ frame: { fin: true, opcode: Opcode.text, payload: text("Hello") }, used: 11 });
    const ping = decodeFrame(bytes(0x89, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58));
    expect(ping?.frame).toEqual({ fin: true, opcode: Opcode.ping, payload: text("Hello") });
  });

  it("reads an unmasked frame as it is", () => {
    expect(decodeFrame(bytes(0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f))).toEqual({
      frame: { fin: true, opcode: Opcode.text, payload: text("Hello") },
      used: 7,
    });
  });

  it("reads the fin bit and the opcode of a fragment", () => {
    const first = decodeFrame(bytes(0x01, 0x03, 0x48, 0x65, 0x6c));
    expect(first?.frame).toEqual({ fin: false, opcode: Opcode.text, payload: text("Hel") });
    const last = decodeFrame(bytes(0x80, 0x02, 0x6c, 0x6f));
    expect(last?.frame).toEqual({ fin: true, opcode: Opcode.continuation, payload: text("lo") });
  });

  it("reads a frame with nothing in it", () => {
    expect(decodeFrame(bytes(0x88, 0x00))).toEqual({
      frame: { fin: true, opcode: Opcode.close, payload: Buffer.alloc(0) },
      used: 2,
    });
  });

  it("reads each form of length, at the edges of each", () => {
    for (const length of [0, 1, 125, 126, 127, 255, 256, 65_535, 65_536, 70_000]) {
      const payload = Buffer.from(Array.from({ length }, (_, index) => (index * 7) % 256));
      const read = decodeFrame(clientFrame(Opcode.binary, payload));
      expect(read?.frame.payload, `length ${length}`).toEqual(payload);
      expect(read?.used, `length ${length}`).toBe(clientFrame(Opcode.binary, payload).length);
    }
  });

  it("unmasks with each of the four key bytes in turn", () => {
    const payload = text("abcdefghij");
    const key = [0x01, 0x02, 0x04, 0x08];
    expect(decodeFrame(clientFrame(Opcode.text, payload, { key }))?.frame.payload).toEqual(payload);
    // a key of all ones flips every bit, which would show a key byte used for the wrong position
    const flipped = decodeFrame(clientFrame(Opcode.text, payload, { key: [0xff, 0x00, 0xff, 0x00] }));
    expect(flipped?.frame.payload).toEqual(payload);
  });

  it("reads back what the writer wrote, for the sizes that change the header", () => {
    for (const length of [0, 5, 125, 126, 65_535, 65_536]) {
      const payload = Buffer.alloc(length, 0x5a);
      const written = encodeFrame(Opcode.binary, payload);
      expect(decodeFrame(written), `length ${length}`).toEqual({
        frame: { fin: true, opcode: Opcode.binary, payload },
        used: written.length,
      });
    }
  });

  it("returns nothing until the whole frame is there, however it is cut", () => {
    for (const length of [5, 200, 70_000]) {
      const whole = clientFrame(Opcode.text, Buffer.alloc(length, 0x41));
      const cuts = [0, 1, 2, 3, 5, 9, 10, 11, whole.length - 1];
      for (const cut of cuts.filter((at) => at < whole.length)) {
        expect(decodeFrame(whole.subarray(0, cut)), `length ${length} cut at ${cut}`).toBeUndefined();
      }
      expect(decodeFrame(whole)).toBeDefined();
    }
  });

  it("says how much it used, so the next frame can be read from what follows", () => {
    const one = clientFrame(Opcode.text, text("one"));
    const two = clientFrame(Opcode.text, text("two"), { key: [9, 8, 7, 6] });
    const both = Buffer.concat([one, two]);
    const first = decodeFrame(both)!;
    expect(first.frame.payload).toEqual(text("one"));
    expect(first.used).toBe(one.length);
    expect(decodeFrame(both.subarray(first.used))?.frame.payload).toEqual(text("two"));
  });

  it("does not change the bytes it was given", () => {
    const wire = clientFrame(Opcode.text, text("untouched"));
    const copy = Buffer.from(wire);
    decodeFrame(wire);
    expect(wire).toEqual(copy);
  });

  it("reads a frame from a view into a larger buffer", () => {
    const wire = clientFrame(Opcode.text, text("inside"));
    const larger = Buffer.concat([Buffer.alloc(13, 0xee), wire, Buffer.alloc(9, 0xee)]);
    const read = decodeFrame(larger.subarray(13, 13 + wire.length));
    expect(read?.frame.payload).toEqual(text("inside"));
  });
});
