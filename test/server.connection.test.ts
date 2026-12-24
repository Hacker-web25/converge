import { describe, expect, it } from "vitest";
import { Connection, type Closed } from "../src/server/connection";
import { CloseCode, Opcode, encodeFrame } from "../src/server/frames";
import { parseClose } from "../src/server/messages";
import { FakeTransport } from "./helpers/fake-transport";
import { clientFrame } from "./helpers/ws-frames";

function open(options: { maxMessage?: number } = {}) {
  const transport = new FakeTransport();
  const messages: string[] = [];
  const closed: Closed[] = [];
  const connection = new Connection(transport, { message: (text) => messages.push(text), closed: (info) => closed.push(info) }, options);
  return { transport, messages, closed, connection };
}

const text = (value: string, options?: Parameters<typeof clientFrame>[2]): Buffer =>
  clientFrame(Opcode.text, Buffer.from(value, "utf8"), options);

describe("Connection receiving", () => {
  it("is open to begin with", () => {
    expect(open().connection.state).toBe("open");
  });

  it("hands over each text message", () => {
    const { connection, messages } = open();
    connection.receive(text("one"));
    connection.receive(Buffer.concat([text("two"), text("three é")]));
    expect(messages).toEqual(["one", "two", "three é"]);
  });

  it("reads a message that arrives in pieces, and one sent as fragments", () => {
    const { connection, messages } = open();
    const whole = text("in pieces");
    connection.receive(whole.subarray(0, 4));
    expect(messages).toEqual([]);
    connection.receive(whole.subarray(4));
    connection.receive(Buffer.concat([text("frag", { fin: false }), clientFrame(Opcode.continuation, Buffer.from("ments"))]));
    expect(messages).toEqual(["in pieces", "fragments"]);
  });

  it("ends the connection with 1002 when a frame is not masked", () => {
    const { connection, transport, closed, messages } = open();
    connection.receive(encodeFrame(Opcode.text, Buffer.from("hi")));
    expect(messages).toEqual([]);
    expect(connection.state).toBe("closed");
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ code: CloseCode.protocolError, clean: false });
    const [frame] = transport.frames();
    expect(frame!.opcode).toBe(Opcode.close);
    expect(parseClose(frame!.payload).code).toBe(CloseCode.protocolError);
    expect(transport.ended).toBe(true);
  });

  it("ends the connection with 1009 for a message over the limit", () => {
    const { connection, closed } = open({ maxMessage: 10 });
    connection.receive(text("this is more than ten bytes"));
    expect(closed[0]).toMatchObject({ code: CloseCode.tooBig, clean: false });
  });

  it("ends the connection with 1007 for text that is not UTF-8", () => {
    const { connection, closed } = open();
    connection.receive(clientFrame(Opcode.text, Buffer.from([0xc3, 0x28])));
    expect(closed[0]).toMatchObject({ code: CloseCode.invalidPayload });
  });

  it("ends the connection with 1003 for a binary message, which this protocol does not use", () => {
    const { connection, closed, transport, messages } = open();
    connection.receive(clientFrame(Opcode.binary, Buffer.from([1, 2, 3])));
    expect(messages).toEqual([]);
    expect(closed[0]).toMatchObject({ code: CloseCode.unsupportedData, clean: false });
    expect(parseClose(transport.frames()[0]!.payload).code).toBe(CloseCode.unsupportedData);
  });

  it("tells its owner once, and ignores whatever comes after the end", () => {
    const { connection, closed, messages } = open();
    connection.receive(Buffer.from([0xc1, 0x00]));
    connection.receive(text("late"));
    connection.receive(Buffer.from([0xc1, 0x00]));
    expect(closed).toHaveLength(1);
    expect(messages).toEqual([]);
  });

  it("does not hand over the messages after a bad one in the same chunk", () => {
    const { connection, messages } = open();
    connection.receive(Buffer.concat([text("good"), clientFrame(Opcode.binary, Buffer.from([1])), text("after")]));
    expect(messages).toEqual(["good"]);
  });
});

describe("Connection sending", () => {
  it("writes a text message as an unmasked text frame", () => {
    const { connection, transport } = open();
    expect(connection.sendText("héllo")).toBe(true);
    const [frame] = transport.frames();
    expect(frame).toEqual({ fin: true, opcode: Opcode.text, payload: Buffer.from("héllo", "utf8") });
  });

  it("sends nothing once the connection is over", () => {
    const { connection, transport } = open();
    connection.transportEnded();
    expect(connection.sendText("no")).toBe(false);
    expect(transport.frames()).toEqual([]);
  });
});

describe("Connection when the socket goes", () => {
  it("reports an abnormal end with code 1006", () => {
    const { connection, closed } = open();
    connection.transportEnded();
    expect(closed).toEqual([{ code: 1006, reason: "the connection was lost", clean: false }]);
    expect(connection.state).toBe("closed");
  });

  it("reports it once, however often the socket says so", () => {
    const { connection, closed } = open();
    connection.transportEnded();
    connection.transportEnded();
    expect(closed).toHaveLength(1);
  });
});
