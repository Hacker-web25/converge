// Node only: uses `Buffer`. Nothing in the browser bundles imports this directory.
import { CloseCode, FrameReader, Opcode, ProtocolError, encodeFrame } from "./frames";
import { MessageAssembler, closePayload } from "./messages";

/** What a connection writes to: the socket, or in a test an object that records what was written. */
export interface Transport {
  /** Send bytes to the other end. */
  write(bytes: Buffer): void;
  /** Finish writing and close once what was written has gone out. */
  end(): void;
  /** Close at once and drop anything not yet written. */
  destroy(): void;
  /** How many bytes have been written but not yet sent on, if the transport can say. A socket can. */
  buffered?(): number;
}

/** Why a connection ended. */
export interface Closed {
  /** The close code. 1006 means the connection was lost without the closing handshake. */
  readonly code: number;
  readonly reason: string;
  /** True when both sides said goodbye, false when the connection broke or a rule was broken. */
  readonly clean: boolean;
}

/** What a connection tells its owner. */
export interface ConnectionHandlers {
  /** A text message arrived, whole. */
  message(text: string): void;
  /** A pong arrived, which is the other end answering a `ping`. Optional, for an owner that checks the other end is there. */
  pong?(): void;
  /** The connection is over. Called once, after which no other handler is called. */
  closed(info: Closed): void;
}

export interface ConnectionOptions {
  /** The most one message may carry, in bytes. Default one mebibyte. */
  readonly maxMessage?: number;
}

export type ConnectionState = "open" | "closing" | "closed";

/**
 * The server's end of one WebSocket, after the handshake is done.
 *
 * It does no input or output of its own: whoever owns the socket passes what arrives to
 * `receive`, says when the socket has gone with `transportEnded`, and gives the connection a
 * `Transport` to write to. That keeps all of the protocol in one object that a test can drive
 * with plain bytes, without a network.
 *
 * This protocol is text: a message that is binary is refused with close code 1003. A client
 * frame that breaks a rule of WebSocket ends the connection with the code that rule names.
 */
export class Connection {
  private readonly reader: FrameReader;
  private readonly assembler: MessageAssembler;
  private current: ConnectionState = "open";
  /** What this end said in its own close frame, once it has sent one. */
  private said: { readonly code: number; readonly reason: string } | undefined;

  constructor(
    private readonly transport: Transport,
    private readonly handlers: ConnectionHandlers,
    options: ConnectionOptions = {},
  ) {
    const limit = options.maxMessage === undefined ? {} : { maxPayload: options.maxMessage };
    this.reader = new FrameReader({ requireMask: true, ...limit });
    this.assembler = new MessageAssembler(options.maxMessage === undefined ? {} : { maxMessage: options.maxMessage });
  }

  get state(): ConnectionState {
    return this.current;
  }

  /** How many bytes written to this connection are still waiting to go out. Zero if the transport cannot say. */
  get buffered(): number {
    return this.transport.buffered?.() ?? 0;
  }

  /** Ask the other end to answer, to find out whether it is still there. Returns false unless open. */
  ping(): boolean {
    if (this.current !== "open") return false;
    this.transport.write(encodeFrame(Opcode.ping));
    return true;
  }

  /** Send a text message. Returns false, and sends nothing, unless the connection is open. */
  sendText(text: string): boolean {
    if (this.current !== "open") return false;
    this.transport.write(encodeFrame(Opcode.text, Buffer.from(text, "utf8")));
    return true;
  }

  /** Bytes arrived from the socket. */
  receive(chunk: Buffer): void {
    if (this.current === "closed") return;
    try {
      for (const frame of this.reader.push(chunk)) {
        const incoming = this.assembler.accept(frame);
        if (incoming === undefined) continue;
        if (incoming.kind === "close") {
          this.peerClosed(incoming.code, incoming.reason);
          return;
        }
        if (this.current !== "open") continue;
        if (incoming.kind === "ping") {
          this.transport.write(encodeFrame(Opcode.pong, incoming.payload));
        } else if (incoming.kind === "pong") {
          this.handlers.pong?.();
        } else if (incoming.kind === "text") {
          this.handlers.message(incoming.text);
        } else if (incoming.kind === "binary") {
          this.fail(CloseCode.unsupportedData, "this server takes text, not binary");
          return;
        }
        // A handler may have closed or ended this connection while the chunk was being read.
        // If it only started to say goodbye, the other end's goodbye may still be in this chunk.
        if (this.state === "closed") return;
      }
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      this.fail(error.code, error.message);
    }
  }

  /**
   * Say goodbye: send a close frame and wait for the other end's. The connection is `closing`
   * until that arrives, during which messages that come in are dropped. A client that never
   * answers is dealt with by whoever owns the connection, with `destroy`. Does nothing unless open.
   */
  close(code: number = CloseCode.normal, reason = ""): void {
    if (this.current !== "open") return;
    this.transport.write(encodeFrame(Opcode.close, closePayload(code, reason)));
    this.said = { code, reason };
    this.current = "closing";
  }

  /** Hang up at once, without waiting for the other end. The owner calls this when a goodbye is not answered. */
  destroy(): void {
    this.transport.destroy();
    this.finish({ code: this.said?.code ?? 1006, reason: this.said?.reason ?? "the connection was dropped", clean: false });
  }

  /** The socket closed or broke. */
  transportEnded(): void {
    this.finish({ code: 1006, reason: "the connection was lost", clean: false });
  }

  /** The other end sent a close frame: answer it if it started the goodbye, and finish. */
  private peerClosed(code: number | undefined, reason: string): void {
    if (this.current === "open") {
      this.transport.write(encodeFrame(Opcode.close, code === undefined ? Buffer.alloc(0) : closePayload(code)));
      this.transport.end();
      this.finish({ code: code ?? 1005, reason, clean: true });
    } else if (this.said) {
      this.transport.end();
      this.finish({ code: this.said.code, reason: this.said.reason, clean: true });
    }
  }

  /** End the connection because of what the other end did: say why, then hang up. */
  private fail(code: number, reason: string): void {
    this.transport.write(encodeFrame(Opcode.close, closePayload(code, reason)));
    this.transport.end();
    this.finish({ code, reason, clean: false });
  }

  private finish(info: Closed): void {
    if (this.current === "closed") return;
    this.current = "closed";
    this.handlers.closed(info);
  }
}
