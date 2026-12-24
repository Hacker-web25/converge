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

describe("Connection closing", () => {
  const closeFrame = (code?: number, reason = ""): Buffer =>
    clientFrame(Opcode.close, code === undefined ? Buffer.alloc(0) : Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason)]));

  it("answers a close from the client with the same code, then hangs up cleanly", () => {
    const { connection, transport, closed } = open();
    connection.receive(closeFrame(1001, "going"));
    const [answer] = transport.frames();
    expect(answer!.opcode).toBe(Opcode.close);
    expect(parseClose(answer!.payload)).toEqual({ code: 1001, reason: "" });
    expect(transport.ended).toBe(true);
    expect(closed).toEqual([{ code: 1001, reason: "going", clean: true }]);
    expect(connection.state).toBe("closed");
  });

  it("answers a close with no code with an empty close, and reports 1005", () => {
    const { connection, transport, closed } = open();
    connection.receive(closeFrame());
    expect(transport.frames()[0]!.payload).toHaveLength(0);
    expect(closed).toEqual([{ code: 1005, reason: "", clean: true }]);
  });

  it("ends the connection with 1002 for a close with a code that may not be sent", () => {
    const { connection, closed } = open();
    connection.receive(closeFrame(1005));
    expect(closed[0]).toMatchObject({ code: CloseCode.protocolError, clean: false });
  });

  it("sends its own close and waits for the answer", () => {
    const { connection, transport, closed } = open();
    connection.close(1001, "restarting");
    expect(connection.state).toBe("closing");
    const [frame] = transport.frames();
    expect(parseClose(frame!.payload)).toEqual({ code: 1001, reason: "restarting" });
    expect(transport.ended).toBe(false);
    expect(closed).toEqual([]);
    connection.receive(closeFrame(1001));
    expect(connection.state).toBe("closed");
    expect(transport.ended).toBe(true);
    expect(closed).toEqual([{ code: 1001, reason: "restarting", clean: true }]);
  });

  it("closes with 1000 and no reason unless told otherwise", () => {
    const { connection, transport } = open();
    connection.close();
    expect(parseClose(transport.frames()[0]!.payload)).toEqual({ code: 1000, reason: "" });
  });

  it("sends and delivers nothing while it waits for the answer", () => {
    const { connection, transport, messages } = open();
    connection.close();
    transport.frames();
    expect(connection.sendText("no")).toBe(false);
    connection.receive(text("still arriving"));
    expect(messages).toEqual([]);
    expect(transport.frames()).toEqual([]);
  });

  it("closes once when asked twice, and does nothing after it is over", () => {
    const { connection, transport } = open();
    connection.close(1001);
    connection.close(1000);
    expect(transport.frames()).toHaveLength(1);
    connection.receive(closeFrame(1001));
    connection.close();
    expect(transport.frames()).toEqual([]);
  });

  it("finishes when the socket goes while it waits for the answer, as lost", () => {
    const { connection, closed } = open();
    connection.close();
    connection.transportEnded();
    expect(closed).toEqual([{ code: 1006, reason: "the connection was lost", clean: false }]);
  });

  it("destroy hangs up at once, and reports the code it had said, as not clean", () => {
    const waiting = open();
    waiting.connection.close(1001, "bye");
    waiting.connection.destroy();
    expect(waiting.transport.destroyed).toBe(true);
    expect(waiting.closed).toEqual([{ code: 1001, reason: "bye", clean: false }]);
    const idle = open();
    idle.connection.destroy();
    expect(idle.closed[0]).toMatchObject({ code: 1006, clean: false });
    idle.connection.destroy();
    expect(idle.closed).toHaveLength(1);
  });

  it("still reads the other end's close when it started to say goodbye while reading the same chunk", () => {
    const transport = new FakeTransport();
    const closed: Closed[] = [];
    const messages: string[] = [];
    const connection: Connection = new Connection(transport, {
      message: (value) => {
        messages.push(value);
        if (value === "stop") connection.close(1000, "done");
      },
      closed: (info) => closed.push(info),
    });
    connection.receive(Buffer.concat([text("stop"), text("dropped, we are closing"), closeFrame(1000)]));
    expect(messages).toEqual(["stop"]);
    expect(closed).toEqual([{ code: 1000, reason: "done", clean: true }]);
    expect(connection.state).toBe("closed");
    expect(transport.ended).toBe(true);
  });

  it("refuses a frame longer than the limit as soon as its header is in, before its payload comes", () => {
    const { connection, closed, transport } = open({ maxMessage: 100 });
    connection.receive(clientFrame(Opcode.text, Buffer.alloc(101, 0x61)).subarray(0, 8));
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ code: CloseCode.tooBig, clean: false });
    expect(transport.ended).toBe(true);
  });

  it("counts the fragments of one message together against the limit", () => {
    const { connection, closed, messages } = open({ maxMessage: 100 });
    connection.receive(clientFrame(Opcode.text, Buffer.alloc(60, 0x61), { fin: false }));
    expect(closed).toHaveLength(0);
    connection.receive(clientFrame(Opcode.continuation, Buffer.alloc(60, 0x61)));
    expect(messages).toEqual([]);
    expect(closed[0]).toMatchObject({ code: CloseCode.tooBig, clean: false });
  });

  it("writes nothing and tells no one when bytes arrive after it is over", () => {
    const { connection, closed, transport } = open();
    connection.destroy();
    transport.frames();
    connection.receive(encodeFrame(Opcode.text, Buffer.from("not masked, which is a rule broken")));
    expect(transport.frames()).toEqual([]);
    expect(transport.ended).toBe(false);
    expect(closed).toHaveLength(1);
  });

  it("answers a close that comes in the middle of a chunk and ignores the rest of it", () => {
    const { connection, messages, closed } = open();
    connection.receive(Buffer.concat([text("before"), closeFrame(1000), text("after")]));
    expect(messages).toEqual(["before"]);
    expect(closed).toHaveLength(1);
  });
});

describe("Connection ping and pong", () => {
  it("answers a ping with a pong that carries the same bytes", () => {
    const { connection, transport, messages } = open();
    connection.receive(clientFrame(Opcode.ping, Buffer.from("are you there")));
    expect(transport.frames()).toEqual([{ fin: true, opcode: Opcode.pong, payload: Buffer.from("are you there") }]);
    expect(messages).toEqual([]);
    expect(connection.state).toBe("open");
  });

  it("answers a ping that comes between the fragments of a message, and still finishes the message", () => {
    const { connection, transport, messages } = open();
    connection.receive(text("ab", { fin: false }));
    connection.receive(clientFrame(Opcode.ping));
    connection.receive(clientFrame(Opcode.continuation, Buffer.from("cd")));
    expect(transport.frames()).toHaveLength(1);
    expect(messages).toEqual(["abcd"]);
  });

  it("sends a ping with nothing in it", () => {
    const { connection, transport } = open();
    expect(connection.ping()).toBe(true);
    expect(transport.frames()).toEqual([{ fin: true, opcode: Opcode.ping, payload: Buffer.alloc(0) }]);
  });

  it("tells its owner when a pong arrives, if the owner asked", () => {
    const transport = new FakeTransport();
    let pongs = 0;
    const connection = new Connection(transport, { message: () => undefined, closed: () => undefined, pong: () => (pongs += 1) });
    connection.receive(clientFrame(Opcode.pong));
    connection.receive(clientFrame(Opcode.pong, Buffer.from("x")));
    expect(pongs).toBe(2);
    // an owner that did not ask is not troubled
    expect(() => open().connection.receive(clientFrame(Opcode.pong))).not.toThrow();
  });

  it("does not ping, or answer a ping, once it is closing or closed", () => {
    const { connection, transport } = open();
    connection.close();
    transport.frames();
    expect(connection.ping()).toBe(false);
    connection.receive(clientFrame(Opcode.ping, Buffer.from("late")));
    expect(transport.frames()).toEqual([]);
    const ended = open();
    ended.connection.transportEnded();
    expect(ended.connection.ping()).toBe(false);
  });
});
