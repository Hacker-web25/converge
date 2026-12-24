import { describe, expect, it } from "vitest";
import { HANDSHAKE_GUID, acceptKey, upgradeResponse } from "../src/server/handshake";

describe("acceptKey", () => {
  it("gives the answer RFC 6455 gives for its example key", () => {
    expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  });

  it("uses the GUID of the RFC", () => {
    expect(HANDSHAKE_GUID).toBe("258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
  });

  it("is 28 characters of base64 for any key, and differs from key to key", () => {
    const keys = ["AAAAAAAAAAAAAAAAAAAAAA==", "AQIDBAUGBwgJCgsMDQ4PEA==", "/////////////////////w=="];
    const answers = keys.map(acceptKey);
    for (const answer of answers) expect(answer).toMatch(/^[A-Za-z0-9+/]{27}=$/);
    expect(new Set(answers).size).toBe(3);
  });
});

describe("upgradeResponse", () => {
  it("is the 101 answer with the accept key, ending in a blank line", () => {
    expect(upgradeResponse("dGhlIHNhbXBsZSBub25jZQ==")).toBe(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n" +
        "\r\n",
    );
  });
});
