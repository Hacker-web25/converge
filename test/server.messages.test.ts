import { describe, expect, it } from "vitest";
import { CloseCode, Opcode, ProtocolError, type Frame } from "../src/server/frames";
import { MessageAssembler, decodeUtf8 } from "../src/server/messages";

const frame = (opcode: number, payload: Buffer | string, fin = true): Frame => ({
  fin,
  opcode,
  payload: typeof payload === "string" ? Buffer.from(payload, "utf8") : payload,
});

function refusal(run: () => unknown): ProtocolError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    return error as ProtocolError;
  }
  throw new Error("expected a ProtocolError, but nothing was thrown");
}

describe("MessageAssembler", () => {
  it("hands over a text message that came in one frame", () => {
    expect(new MessageAssembler().accept(frame(Opcode.text, "hello"))).toEqual({ kind: "text", text: "hello" });
  });

  it("hands over a binary message as bytes", () => {
    const data = Buffer.from([0, 1, 2, 255]);
    expect(new MessageAssembler().accept(frame(Opcode.binary, data))).toEqual({ kind: "binary", data });
  });

  it("holds the first fragments and hands over the message at the last", () => {
    const assembler = new MessageAssembler();
    expect(assembler.accept(frame(Opcode.text, "Hel", false))).toBeUndefined();
    expect(assembler.accept(frame(Opcode.continuation, "l", false))).toBeUndefined();
    expect(assembler.accept(frame(Opcode.continuation, "o", true))).toEqual({ kind: "text", text: "Hello" });
  });

  it("starts afresh after each message, of either kind", () => {
    const assembler = new MessageAssembler();
    assembler.accept(frame(Opcode.binary, "ab", false));
    expect(assembler.accept(frame(Opcode.continuation, "cd"))).toEqual({ kind: "binary", data: Buffer.from("abcd") });
    assembler.accept(frame(Opcode.text, "x", false));
    expect(assembler.accept(frame(Opcode.continuation, "y"))).toEqual({ kind: "text", text: "xy" });
    expect(assembler.accept(frame(Opcode.text, "z"))).toEqual({ kind: "text", text: "z" });
  });

  it("allows a frame with nothing in it as a whole message and as a fragment", () => {
    const assembler = new MessageAssembler();
    expect(assembler.accept(frame(Opcode.text, ""))).toEqual({ kind: "text", text: "" });
    assembler.accept(frame(Opcode.text, "", false));
    expect(assembler.accept(frame(Opcode.continuation, "end"))).toEqual({ kind: "text", text: "end" });
  });

  it("hands over a ping or pong at once, even between the fragments of a message", () => {
    const assembler = new MessageAssembler();
    assembler.accept(frame(Opcode.text, "ab", false));
    expect(assembler.accept(frame(Opcode.ping, "are you there"))).toEqual({
      kind: "ping",
      payload: Buffer.from("are you there"),
    });
    expect(assembler.accept(frame(Opcode.pong, "yes"))).toEqual({ kind: "pong", payload: Buffer.from("yes") });
    expect(assembler.accept(frame(Opcode.continuation, "cd"))).toEqual({ kind: "text", text: "abcd" });
  });

  it("refuses a continuation when no message is open", () => {
    expect(refusal(() => new MessageAssembler().accept(frame(Opcode.continuation, "x"))).code).toBe(
      CloseCode.protocolError,
    );
    const assembler = new MessageAssembler();
    assembler.accept(frame(Opcode.text, "whole"));
    refusal(() => assembler.accept(frame(Opcode.continuation, "late")));
  });

  it("refuses a new message while another is unfinished", () => {
    for (const opcode of [Opcode.text, Opcode.binary]) {
      const assembler = new MessageAssembler();
      assembler.accept(frame(Opcode.text, "start", false));
      expect(refusal(() => assembler.accept(frame(opcode, "again"))).code).toBe(CloseCode.protocolError);
    }
  });

  it("refuses a message longer than the limit, counting all its fragments, with code 1009", () => {
    const assembler = new MessageAssembler({ maxMessage: 10 });
    assembler.accept(frame(Opcode.binary, Buffer.alloc(4), false));
    assembler.accept(frame(Opcode.continuation, Buffer.alloc(4), false));
    expect(assembler.accept(frame(Opcode.continuation, Buffer.alloc(2)))).toBeDefined();
    const tooLong = new MessageAssembler({ maxMessage: 10 });
    tooLong.accept(frame(Opcode.binary, Buffer.alloc(4), false));
    tooLong.accept(frame(Opcode.continuation, Buffer.alloc(4), false));
    expect(refusal(() => tooLong.accept(frame(Opcode.continuation, Buffer.alloc(3)))).code).toBe(CloseCode.tooBig);
  });

  it("allows exactly the limit in one frame and refuses one byte more", () => {
    expect(new MessageAssembler({ maxMessage: 5 }).accept(frame(Opcode.binary, Buffer.alloc(5)))).toBeDefined();
    expect(refusal(() => new MessageAssembler({ maxMessage: 5 }).accept(frame(Opcode.binary, Buffer.alloc(6)))).code).toBe(
      CloseCode.tooBig,
    );
  });

  it("counts the limit afresh for each message", () => {
    const assembler = new MessageAssembler({ maxMessage: 5 });
    for (let round = 0; round < 4; round += 1) {
      expect(assembler.accept(frame(Opcode.binary, Buffer.alloc(5)))).toBeDefined();
    }
  });

  it("reads a character that is cut between two fragments", () => {
    const euro = Buffer.from("€", "utf8"); // three bytes
    const assembler = new MessageAssembler();
    assembler.accept(frame(Opcode.text, Buffer.concat([Buffer.from("a"), euro.subarray(0, 1)]), false));
    assembler.accept(frame(Opcode.continuation, euro.subarray(1, 2), false));
    expect(assembler.accept(frame(Opcode.continuation, euro.subarray(2)))).toEqual({ kind: "text", text: "a€" });
  });

  it("refuses text that is not UTF-8, with code 1007, but lets binary be anything", () => {
    const bad = Buffer.from([0xc3, 0x28]);
    expect(refusal(() => new MessageAssembler().accept(frame(Opcode.text, bad))).code).toBe(CloseCode.invalidPayload);
    expect(new MessageAssembler().accept(frame(Opcode.binary, bad))).toEqual({ kind: "binary", data: bad });
  });
});

describe("decodeUtf8", () => {
  it("reads text with characters of one to four bytes", () => {
    expect(decodeUtf8(Buffer.from("a é € 😀", "utf8"))).toBe("a é € 😀");
  });

  it("refuses a cut character, an overlong form and a surrogate", () => {
    for (const bytes of [[0xe2, 0x82], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xff], [0xf5, 0x80, 0x80, 0x80]]) {
      expect(refusal(() => decodeUtf8(Buffer.from(bytes))).code, bytes.join(",")).toBe(CloseCode.invalidPayload);
    }
  });

  it("keeps a byte order mark as the character it is", () => {
    expect(decodeUtf8(Buffer.from([0xef, 0xbb, 0xbf, 0x41]))).toBe("\ufeffA");
  });
});
