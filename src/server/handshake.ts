// Node only: uses node:crypto. Nothing in the browser bundles imports this directory.
import { createHash } from "node:crypto";

/** The fixed text that RFC 6455 says is added to a client's key before it is hashed. */
export const HANDSHAKE_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/**
 * The answer a server gives to a client's `Sec-WebSocket-Key`: the key with the GUID after it,
 * hashed with SHA-1, then written in base64. The client checks it, which is how it knows the
 * server it reached speaks WebSocket and did not just repeat an old HTTP answer.
 */
export function acceptKey(key: string): string {
  return createHash("sha1")
    .update(key + HANDSHAKE_GUID)
    .digest("base64");
}

/** The whole HTTP answer that turns a connection into a WebSocket, ready to write to the socket. */
export function upgradeResponse(key: string): string {
  return [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    "",
    "",
  ].join("\r\n");
}
