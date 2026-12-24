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
        if (this.current !== "open") continue;
        if (incoming.kind === "text") {
          this.handlers.message(incoming.text);
        } else if (incoming.kind === "binary") {
          this.fail(CloseCode.unsupportedData, "this server takes text, not binary");
          return;
        }
        if (this.current !== "open") return;
      }
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      this.fail(error.code, error.message);
    }
  }

  /** The socket closed or broke. */
  transportEnded(): void {
    this.finish({ code: 1006, reason: "the connection was lost", clean: false });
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
