import { describe, expect, it } from "vitest";
import {
  CloseCode,
  DEFAULT_MAX_PAYLOAD,
  Opcode,
  ProtocolError,
  decodeFrame,
  encodeFrame,
} from "../src/server/frames";
import { clientFrame } from "./helpers/ws-frames";

const bytes = (...values: number[]): Buffer => Buffer.from(values);

function refusal(run: () => unknown): ProtocolError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    return error as ProtocolError;
  }
  throw new Error("expected a ProtocolError, but nothing was thrown");
}

describe("decodeFrame refuses what no honest client sends", () => {
  it("refuses any reserved bit, with close code 1002", () => {
    for (const reserved of [1, 2, 4, 7]) {
      const error = refusal(() => decodeFrame(clientFrame(Opcode.text, Buffer.from("x"), { reserved })));
      expect(error.code, `reserved ${reserved}`).toBe(CloseCode.protocolError);
      expect(error.message).toMatch(/reserved/);
    }
  });

  it("refuses the opcodes that are not in use, and reads the ones that are", () => {
    for (const opcode of [3, 4, 5, 6, 7, 0xb, 0xc, 0xd, 0xe, 0xf]) {
      const error = refusal(() => decodeFrame(clientFrame(opcode)));
      expect(error.code, `opcode ${opcode}`).toBe(CloseCode.protocolError);
    }
    for (const opcode of [0, 1, 2, 8, 9, 0xa]) {
      expect(decodeFrame(clientFrame(opcode))?.frame.opcode).toBe(opcode);
    }
  });

  it("refuses a split control frame and one of more than 125 bytes", () => {
    for (const opcode of [Opcode.close, Opcode.ping, Opcode.pong]) {
      refusal(() => decodeFrame(clientFrame(opcode, Buffer.alloc(0), { fin: false })));
      refusal(() => decodeFrame(clientFrame(opcode, Buffer.alloc(126))));
      expect(decodeFrame(clientFrame(opcode, Buffer.alloc(125)))?.frame.payload).toHaveLength(125);
    }
  });

  it("refuses a control frame from its header alone, without waiting for the rest", () => {
    // a ping that says it is 126 bytes long, with none of them sent yet
    refusal(() => decodeFrame(bytes(0x89, 0x80 | 126)));
    // a split ping, with nothing after the first two bytes
    refusal(() => decodeFrame(bytes(0x09, 0x80)));
  });

  it("refuses an unmasked frame only when told to", () => {
    const unmasked = encodeFrame(Opcode.text, Buffer.from("hi"));
    expect(decodeFrame(unmasked)?.frame.payload).toEqual(Buffer.from("hi"));
    expect(decodeFrame(unmasked, { requireMask: false })?.frame.payload).toEqual(Buffer.from("hi"));
    const error = refusal(() => decodeFrame(unmasked, { requireMask: true }));
    expect(error.code).toBe(CloseCode.protocolError);
    expect(decodeFrame(clientFrame(Opcode.text, Buffer.from("hi")), { requireMask: true })).toBeDefined();
  });

  it("refuses a 64-bit length with its top bit set, which cannot be a length", () => {
    const header = bytes(0x82, 0x80 | 127, 0x80, 0, 0, 0, 0, 0, 0, 1);
    expect(refusal(() => decodeFrame(header)).message).toMatch(/top bit/);
    const justBelow = bytes(0x82, 0x80 | 127, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);
    // that is a legal 63-bit number, so it is the size limit that stops it
    expect(refusal(() => decodeFrame(justBelow)).code).toBe(CloseCode.tooBig);
  });
});

describe("decodeFrame and the size limit", () => {
  it("allows a payload of exactly the limit and refuses one byte more, with code 1009", () => {
    const atLimit = clientFrame(Opcode.binary, Buffer.alloc(300));
    expect(decodeFrame(atLimit, { maxPayload: 300 })?.frame.payload).toHaveLength(300);
    const error = refusal(() => decodeFrame(clientFrame(Opcode.binary, Buffer.alloc(301)), { maxPayload: 300 }));
    expect(error.code).toBe(CloseCode.tooBig);
    expect(error.message).toMatch(/301/);
  });

  it("refuses from the header, before the payload has arrived", () => {
    // a frame that claims 5,000,000 bytes, with only its header and key sent
    const claim = bytes(0x82, 0x80 | 127, 0, 0, 0, 0, 0, 0x4c, 0x4b, 0x40, 1, 2, 3, 4);
    expect(refusal(() => decodeFrame(claim)).code).toBe(CloseCode.tooBig);
    expect(refusal(() => decodeFrame(claim, { maxPayload: 4_000_000 })).code).toBe(CloseCode.tooBig);
    // under a limit that allows it, the same bytes are just an incomplete frame
    expect(decodeFrame(claim, { maxPayload: 6_000_000 })).toBeUndefined();
  });

  it("is one mebibyte unless told otherwise", () => {
    expect(DEFAULT_MAX_PAYLOAD).toBe(1_048_576);
    expect(decodeFrame(clientFrame(Opcode.binary, Buffer.alloc(DEFAULT_MAX_PAYLOAD)))).toBeDefined();
    expect(refusal(() => decodeFrame(clientFrame(Opcode.binary, Buffer.alloc(DEFAULT_MAX_PAYLOAD + 1)))).code).toBe(
      CloseCode.tooBig,
    );
  });

  it("applies the limit to the 16-bit and 7-bit forms too", () => {
    expect(refusal(() => decodeFrame(clientFrame(Opcode.text, Buffer.alloc(100)), { maxPayload: 99 })).code).toBe(
      CloseCode.tooBig,
    );
    expect(refusal(() => decodeFrame(clientFrame(Opcode.text, Buffer.alloc(1000)), { maxPayload: 999 })).code).toBe(
      CloseCode.tooBig,
    );
  });
});

describe("ProtocolError", () => {
  it("is an Error with a name and a code that defaults to 1002", () => {
    const error = new ProtocolError("why");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ProtocolError");
    expect(error.message).toBe("why");
    expect(error.code).toBe(1002);
    expect(new ProtocolError("big", CloseCode.tooBig).code).toBe(1009);
  });

  it("has the close codes of RFC 6455", () => {
    expect(CloseCode).toEqual({
      normal: 1000,
      goingAway: 1001,
      protocolError: 1002,
      unsupportedData: 1003,
      invalidPayload: 1007,
      policyViolation: 1008,
      tooBig: 1009,
      internalError: 1011,
    });
  });
});
