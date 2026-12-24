import { describe, expect, it, vi } from "vitest";
import { CloseCode, FrameReader, Opcode, ProtocolError, type Frame } from "../src/server/frames";
import { mulberry32, randomInt } from "./helpers/prng";
import { clientFrame } from "./helpers/ws-frames";

const text = (value: string): Buffer => Buffer.from(value, "utf8");

function samples(): Buffer[] {
  return [
    clientFrame(Opcode.text, text("first")),
    clientFrame(Opcode.binary, Buffer.alloc(300, 0x61), { key: [1, 2, 3, 4] }),
    clientFrame(Opcode.ping, text("p")),
    clientFrame(Opcode.text, Buffer.alloc(0)),
    clientFrame(Opcode.binary, Buffer.alloc(70_000, 0x62), { key: [9, 9, 9, 8] }),
    clientFrame(Opcode.text, text("last"), { fin: false }),
  ];
}

describe("FrameReader", () => {
  it("returns the frames in a chunk that holds several whole ones", () => {
    const reader = new FrameReader();
    const frames = reader.push(Buffer.concat([clientFrame(Opcode.text, text("a")), clientFrame(Opcode.ping, text("b"))]));
    expect(frames.map((frame) => [frame.opcode, frame.payload.toString()])).toEqual([
      [Opcode.text, "a"],
      [Opcode.ping, "b"],
    ]);
    expect(reader.buffered).toBe(0);
  });

  it("holds half a frame until the other half comes", () => {
    const reader = new FrameReader();
    const whole = clientFrame(Opcode.text, text("in two parts"));
    expect(reader.push(whole.subarray(0, 7))).toEqual([]);
    expect(reader.buffered).toBe(7);
    const frames = reader.push(whole.subarray(7));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.payload.toString()).toBe("in two parts");
    expect(reader.buffered).toBe(0);
  });

  it("keeps the start of the next frame that came with the end of this one", () => {
    const reader = new FrameReader();
    const one = clientFrame(Opcode.text, text("one"));
    const two = clientFrame(Opcode.text, text("two"));
    const wire = Buffer.concat([one, two]);
    const frames = reader.push(wire.subarray(0, one.length + 3));
    expect(frames.map((frame) => frame.payload.toString())).toEqual(["one"]);
    expect(reader.buffered).toBe(3);
    expect(reader.push(wire.subarray(one.length + 3)).map((frame) => frame.payload.toString())).toEqual(["two"]);
  });

  it("reads the same frames however the stream is cut", () => {
    const wire = Buffer.concat(samples());
    const expected = new FrameReader().push(wire);
    expect(expected).toHaveLength(6);
    for (let seed = 1; seed <= 40; seed += 1) {
      const random = mulberry32(seed);
      const reader = new FrameReader();
      const got: Frame[] = [];
      let at = 0;
      while (at < wire.length) {
        const size = 1 + randomInt(random, seed % 2 === 0 ? 20 : 5000);
        got.push(...reader.push(wire.subarray(at, at + size)));
        at += size;
      }
      expect(got, `seed ${seed}`).toEqual(expected);
      expect(reader.buffered).toBe(0);
    }
  });

  it("reads a stream delivered one byte at a time", () => {
    const wire = Buffer.concat(samples().slice(0, 4));
    const reader = new FrameReader();
    const got: Frame[] = [];
    for (const byte of wire) got.push(...reader.push(Buffer.from([byte])));
    expect(got).toEqual(new FrameReader().push(wire));
  });

  it("joins what it holds once per frame, not once per byte", () => {
    const concat = vi.spyOn(Buffer, "concat");
    try {
      const reader = new FrameReader();
      const wire = clientFrame(Opcode.binary, Buffer.alloc(70_000, 0x41));
      const got: Frame[] = [];
      for (const byte of wire) got.push(...reader.push(Buffer.from([byte])));
      expect(got).toHaveLength(1);
      expect(got[0]!.payload).toHaveLength(70_000);
      // a few joins while the header is still short, one when the whole frame is in
      expect(concat.mock.calls.length).toBeLessThan(30);
    } finally {
      concat.mockRestore();
    }
  });

  it("accepts a chunk with nothing in it", () => {
    const reader = new FrameReader();
    expect(reader.push(Buffer.alloc(0))).toEqual([]);
    expect(reader.buffered).toBe(0);
  });

  it("applies its options: unmasked frames and long frames are refused", () => {
    expect(() => new FrameReader({ requireMask: true }).push(Buffer.from([0x81, 0x00]))).toThrow(ProtocolError);
    const reader = new FrameReader({ maxPayload: 10 });
    try {
      reader.push(clientFrame(Opcode.text, Buffer.alloc(11)).subarray(0, 8));
      throw new Error("not refused");
    } catch (error) {
      expect((error as ProtocolError).code).toBe(CloseCode.tooBig);
    }
  });

  it("is finished after a bad frame, and says why every time", () => {
    const reader = new FrameReader();
    const bad = Buffer.from([0xc1, 0x00]);
    let first: unknown;
    try {
      reader.push(bad);
    } catch (error) {
      first = error;
    }
    expect(first).toBeInstanceOf(ProtocolError);
    // a good frame after the bad one is not read: the stream cannot be trusted
    expect(() => reader.push(clientFrame(Opcode.text, text("ok")))).toThrow(first as Error);
    expect(() => reader.push(Buffer.alloc(0))).toThrow(first as Error);
  });

  it("hands over the frames of an earlier chunk and refuses the bad frame of the next", () => {
    const reader = new FrameReader();
    expect(reader.push(clientFrame(Opcode.text, text("fine")))).toHaveLength(1);
    expect(() => reader.push(Buffer.from([0xf3, 0x00]))).toThrow(ProtocolError);
  });
});

describe("FrameReader after a refusal", () => {
  it("keeps nothing more of what arrives after it has refused a frame", () => {
    const reader = new FrameReader({ requireMask: true });
    expect(() => reader.push(Buffer.from([0x81, 0x01, 0x78]))).toThrow(ProtocolError);
    const held = reader.buffered;
    for (let round = 0; round < 3; round += 1) {
      expect(() => reader.push(Buffer.alloc(1000, 0x41))).toThrow(ProtocolError);
    }
    expect(reader.buffered).toBe(held);
  });
});
