import { describe, expect, it } from "vitest";
import {
  HANDSHAKE_GUID,
  acceptKey,
  checkUpgrade,
  headerTokens,
  upgradeResponse,
  type RequestHeaders,
} from "../src/server/handshake";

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

const goodHeaders: RequestHeaders = {
  upgrade: "websocket",
  connection: "Upgrade",
  "sec-websocket-version": "13",
  "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
};

describe("headerTokens", () => {
  it("splits on commas, trims, and ignores case", () => {
    expect(headerTokens("keep-alive, Upgrade")).toEqual(["keep-alive", "upgrade"]);
    expect(headerTokens(" WebSocket ")).toEqual(["websocket"]);
  });

  it("gives nothing for a missing or empty header, and skips empty items", () => {
    expect(headerTokens(undefined)).toEqual([]);
    expect(headerTokens("")).toEqual([]);
    expect(headerTokens(" , a,, ")).toEqual(["a"]);
  });
});

describe("checkUpgrade", () => {
  it("accepts a good handshake and gives back the key", () => {
    expect(checkUpgrade({ method: "GET", headers: goodHeaders })).toEqual({ ok: true, key: "dGhlIHNhbXBsZSBub25jZQ==" });
  });

  it("accepts what browsers send: Connection with several tokens, any case, a repeated header", () => {
    for (const headers of [
      { ...goodHeaders, connection: "keep-alive, Upgrade" },
      { ...goodHeaders, connection: "UPGRADE" },
      { ...goodHeaders, upgrade: "WebSocket" },
      { ...goodHeaders, connection: ["keep-alive", "Upgrade"] },
      { ...goodHeaders, "sec-websocket-key": " dGhlIHNhbXBsZSBub25jZQ== " },
    ] as RequestHeaders[]) {
      expect(checkUpgrade({ method: "GET", headers }).ok).toBe(true);
    }
  });

  it("refuses any method but GET with 405", () => {
    for (const method of ["POST", "get", "HEAD", undefined]) {
      expect(checkUpgrade({ method, headers: goodHeaders })).toMatchObject({ ok: false, status: 405 });
    }
  });

  it("refuses a request that does not ask for websocket, with 400", () => {
    expect(checkUpgrade({ method: "GET", headers: { ...goodHeaders, upgrade: undefined } })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(checkUpgrade({ method: "GET", headers: { ...goodHeaders, upgrade: "h2c" } })).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("refuses a request whose Connection header does not name Upgrade, with 400", () => {
    for (const connection of [undefined, "keep-alive", "close", "upgraded"]) {
      expect(checkUpgrade({ method: "GET", headers: { ...goodHeaders, connection } })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });

  it("refuses a version other than 13 with 426", () => {
    for (const version of [undefined, "8", "12", "14", "13.0", ""]) {
      expect(checkUpgrade({ method: "GET", headers: { ...goodHeaders, "sec-websocket-version": version } })).toMatchObject({
        ok: false,
        status: 426,
      });
    }
  });

  it("refuses a key that is missing or is not 16 bytes of base64, with 400", () => {
    for (const key of [undefined, "", "short", "dGhlIHNhbXBsZSBub25jZQ=", "dGhlIHNhbXBsZSBub25jZQ===", "dGhlIHNhbXBsZSBub25j!Q==", "dGhlIHNhbXBsZSBub25jZQAA"]) {
      expect(checkUpgrade({ method: "GET", headers: { ...goodHeaders, "sec-websocket-key": key } })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });

  it("says why it refused", () => {
    const refused = checkUpgrade({ method: "POST", headers: goodHeaders });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toMatch(/GET/);
  });
});

describe("checkUpgrade and the shape of what it reads", () => {
  it("refuses a key that is longer or shorter than 16 bytes in base64", () => {
    for (const key of ["dGhlIHNhbXBsZSBub25jZSBub25jZQ==", "dGhlIHNhbXBsZSBub2==", "dGhlIHNhbXBsZSBub25jZQ"]) {
      expect(checkUpgrade({ method: "GET", headers: { ...goodHeaders, "sec-websocket-key": key } }), key).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("takes a version and a key that have spaces round them", () => {
    const answer = checkUpgrade({
      method: "GET",
      headers: { ...goodHeaders, "sec-websocket-version": " 13 ", "sec-websocket-key": "  dGhlIHNhbXBsZSBub25jZQ==  " },
    });
    expect(answer).toEqual({ ok: true, key: "dGhlIHNhbXBsZSBub25jZQ==" });
  });
});
