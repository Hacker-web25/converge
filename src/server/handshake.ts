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

/** The headers of a request, as `node:http` hands them over: names in lower case, a value that may repeat. */
export type RequestHeaders = Readonly<Record<string, string | readonly string[] | undefined>>;

/** What a server needs to know about a request to decide whether it is a WebSocket handshake. */
export interface UpgradeRequest {
  readonly method?: string | undefined;
  readonly headers: RequestHeaders;
}

/** Either the key to answer, or the HTTP status to refuse with and why. */
export type UpgradeCheck =
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly status: number; readonly reason: string };

/** The value of a header as one string, with a repeated header joined by commas as HTTP says it may be. */
function headerValue(headers: RequestHeaders, name: string): string | undefined {
  const value = headers[name];
  return typeof value === "string" ? value : value?.join(", ");
}

/** The comma-separated items of a header such as `Connection: keep-alive, Upgrade`, in lower case. */
export function headerTokens(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
}

/** A key is 16 random bytes in base64: 22 characters and two `=`. */
const KEY_SHAPE = /^[A-Za-z0-9+/]{22}==$/;

/**
 * Decide whether a request is a valid WebSocket handshake (RFC 6455, section 4.2.1): a GET
 * that asks to upgrade to `websocket`, names the `Upgrade` token in `Connection`, speaks
 * version 13, and brings a well-formed key. Anything else is refused with the status a
 * server should answer with: 405 for the wrong method, 426 with the version it speaks for the
 * wrong version, and 400 for the rest.
 */
export function checkUpgrade(request: UpgradeRequest): UpgradeCheck {
  const { headers } = request;
  if (request.method !== "GET") return { ok: false, status: 405, reason: "a WebSocket handshake is a GET" };
  if (!headerTokens(headerValue(headers, "upgrade")).includes("websocket")) {
    return { ok: false, status: 400, reason: "the request does not ask to upgrade to websocket" };
  }
  if (!headerTokens(headerValue(headers, "connection")).includes("upgrade")) {
    return { ok: false, status: 400, reason: "the Connection header does not name Upgrade" };
  }
  if (headerValue(headers, "sec-websocket-version")?.trim() !== "13") {
    return { ok: false, status: 426, reason: "this server speaks WebSocket version 13" };
  }
  const key = headerValue(headers, "sec-websocket-key")?.trim();
  if (key === undefined || !KEY_SHAPE.test(key)) {
    return { ok: false, status: 400, reason: "the Sec-WebSocket-Key is missing or is not 16 bytes in base64" };
  }
  return { ok: true, key };
}
