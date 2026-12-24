import { describe, expect, it } from "vitest";
import { CloseCode, Opcode, ProtocolError } from "../src/server/frames";
import { MessageAssembler, closePayload, isSendableCloseCode, parseClose } from "../src/server/messages";

function refusal(run: () => unknown): ProtocolError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    return error as ProtocolError;
  }
  throw new Error("expected a ProtocolError, but nothing was thrown");
}

describe("isSendableCloseCode", () => {
  it("allows the codes of the RFC and the range for applications", () => {
    for (const code of [1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 3000, 3999, 4000, 4999]) {
      expect(isSendableCloseCode(code), String(code)).toBe(true);
    }
  });

  it("refuses the codes that only a program may use, and the ones nobody has", () => {
    for (const code of [0, 999, 1004, 1005, 1006, 1012, 1014, 1015, 1016, 2000, 2999, 5000, 65_535]) {
      expect(isSendableCloseCode(code), String(code)).toBe(false);
    }
  });
});

describe("parseClose", () => {
  it("reads a frame with nothing in it as no code and no reason", () => {
    expect(parseClose(Buffer.alloc(0))).toEqual({ code: undefined, reason: "" });
  });

  it("reads a code, and a code with a reason", () => {
    expect(parseClose(Buffer.from([0x03, 0xe8]))).toEqual({ code: 1000, reason: "" });
    expect(parseClose(Buffer.concat([Buffer.from([0x03, 0xe9]), Buffer.from("bye é")]))).toEqual({
      code: 1001,
      reason: "bye é",
    });
  });

  it("refuses one byte, a code that may not be sent, and a reason that is not UTF-8", () => {
    expect(refusal(() => parseClose(Buffer.from([0x03]))).code).toBe(CloseCode.protocolError);
    expect(refusal(() => parseClose(Buffer.from([0x03, 0xec]))).code).toBe(CloseCode.protocolError); // 1004
    expect(refusal(() => parseClose(Buffer.from([0x03, 0xf7]))).code).toBe(CloseCode.protocolError); // 1015
    expect(refusal(() => parseClose(Buffer.from([0x03, 0xe8, 0xff]))).code).toBe(CloseCode.invalidPayload);
  });
});

describe("closePayload", () => {
  it("writes the code in two bytes, then the reason", () => {
    expect(closePayload(1000)).toEqual(Buffer.from([0x03, 0xe8]));
    expect(closePayload(1009, "too big")).toEqual(Buffer.concat([Buffer.from([0x03, 0xf1]), Buffer.from("too big")]));
  });

  it("is read back by parseClose", () => {
    for (const [code, reason] of [[1000, ""], [1002, "protocol error"], [4001, "é€😀"]] as const) {
      expect(parseClose(closePayload(code, reason))).toEqual({ code, reason });
    }
  });

  it("refuses a code that may not be sent", () => {
    expect(() => closePayload(1005)).toThrow(RangeError);
    expect(() => closePayload(999)).toThrow(RangeError);
  });

  it("cuts a long reason to fit in a control frame, never mid-character", () => {
    const plain = closePayload(1000, "x".repeat(500));
    expect(plain).toHaveLength(125);
    expect(parseClose(plain).reason).toBe("x".repeat(123));
    // 41 three-byte characters are 123 bytes and fit exactly; one more byte would split the next
    expect(parseClose(closePayload(1000, "€".repeat(60))).reason).toBe("€".repeat(41));
    const cut = closePayload(1000, "a" + "€".repeat(60));
    expect(cut.length).toBeLessThanOrEqual(125);
    expect(parseClose(cut).reason).toBe("a" + "€".repeat(40));
  });

  it("keeps a reason of exactly 123 bytes whole", () => {
    expect(parseClose(closePayload(1000, "y".repeat(123))).reason).toBe("y".repeat(123));
  });
});

describe("MessageAssembler with a close frame", () => {
  it("hands over what the close says", () => {
    const assembler = new MessageAssembler();
    expect(assembler.accept({ fin: true, opcode: Opcode.close, payload: closePayload(1001, "leaving") })).toEqual({
      kind: "close",
      code: 1001,
      reason: "leaving",
    });
    expect(assembler.accept({ fin: true, opcode: Opcode.close, payload: Buffer.alloc(0) })).toEqual({
      kind: "close",
      code: undefined,
      reason: "",
    });
  });

  it("refuses a close frame with a bad code", () => {
    const payload = Buffer.from([0x03, 0xed]); // 1005
    expect(() => new MessageAssembler().accept({ fin: true, opcode: Opcode.close, payload })).toThrow(ProtocolError);
  });
});
