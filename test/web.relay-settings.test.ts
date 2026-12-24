import { describe, expect, it } from "vitest";
import {
  RELAY_KEY,
  forgetRelaySettings,
  isRoomName,
  loadRelaySettings,
  makeRoomName,
  parseRelayUrl,
  parseRoom,
  relayAddress,
  saveRelaySettings,
} from "../src/web/relay-settings";
import { MemoryStorage } from "../src/web/storage-store";
import { isRoomName as serverIsRoomName } from "../src/server/rooms";
import { mulberry32 } from "./helpers/prng";

const value = <T>(checked: { ok: boolean; value?: T; message?: string }): T | string => (checked.ok ? checked.value! : checked.message!);

describe("isRoomName", () => {
  it("agrees with the relay about every name, so a name the page takes is a name the relay takes", () => {
    const names = [
      "home", "Home", "a", "x".repeat(64), "x".repeat(65), "", ".", "..", "...", ".a", "a..b", "a b", "a/b", "a%20b",
      "é", "名前", "a\n", "A.b-C_d9", "-", "_", "room-abc123", "😀", "a:b", "a?b", "a#b",
    ];
    for (const name of names) expect(isRoomName(name), JSON.stringify(name)).toBe(serverIsRoomName(name));
  });
});

describe("makeRoomName", () => {
  it("makes a name the relay accepts, of 17 characters, from the generator it is given", () => {
    const random = mulberry32(3);
    const names = new Set(Array.from({ length: 50 }, () => makeRoomName(random)));
    expect(names.size).toBe(50);
    for (const name of names) {
      expect(name).toMatch(/^room-[a-z0-9]{12}$/);
      expect(serverIsRoomName(name)).toBe(true);
    }
  });

  it("stays inside the alphabet however far the generator strays", () => {
    expect(makeRoomName(() => -3)).toBe("room-aaaaaaaaaaaa");
    expect(makeRoomName(() => 9)).toBe("room-999999999999");
  });
});

describe("parseRoom", () => {
  it("accepts a name and trims the spaces around it", () => {
    expect(parseRoom("  family-list ")).toEqual({ ok: true, value: "family-list" });
  });

  it("says what is wrong with an empty name and with one that is not allowed", () => {
    expect(value(parseRoom("   "))).toMatch(/Choose a room name/);
    expect(value(parseRoom("my list"))).toMatch(/1 to 64 letters, digits/);
    expect(value(parseRoom("x".repeat(65)))).toMatch(/1 to 64/);
    expect(value(parseRoom(".."))).toMatch(/1 to 64/);
  });
});

describe("parseRelayUrl", () => {
  it("accepts ws and wss addresses and writes them with no path", () => {
    expect(parseRelayUrl("wss://relay.example.com")).toEqual({ ok: true, value: "wss://relay.example.com" });
    expect(parseRelayUrl("wss://relay.example.com/")).toEqual({ ok: true, value: "wss://relay.example.com" });
    expect(parseRelayUrl("  ws://192.168.1.20:8787  ")).toEqual({ ok: true, value: "ws://192.168.1.20:8787" });
    expect(parseRelayUrl("ws://localhost:8787/")).toEqual({ ok: true, value: "ws://localhost:8787" });
  });

  it("writes the host in lower case and leaves out a port that is the default", () => {
    expect(parseRelayUrl("WSS://Relay.Example.COM:443")).toEqual({ ok: true, value: "wss://relay.example.com" });
    expect(parseRelayUrl("ws://x.example:80")).toEqual({ ok: true, value: "ws://x.example" });
    expect(parseRelayUrl("wss://x.example:8443")).toEqual({ ok: true, value: "wss://x.example:8443" });
  });

  it("explains what to enter when it is empty or not an address", () => {
    expect(value(parseRelayUrl(""))).toMatch(/Enter the relay's address/);
    expect(value(parseRelayUrl("relay.example.com"))).toMatch(/not an address|start with wss/);
    expect(value(parseRelayUrl("not a url"))).toMatch(/not an address/);
  });

  it("refuses any scheme but ws and wss", () => {
    for (const text of ["http://relay.example.com", "https://relay.example.com", "ftp://x.example", "javascript:alert(1)", "data:text/plain,hi", "file:///etc/passwd"]) {
      expect(parseRelayUrl(text).ok, text).toBe(false);
    }
    expect(value(parseRelayUrl("https://relay.example.com"))).toMatch(/wss:\/\//);
  });

  it("refuses sign-in details, a path, a query and a fragment", () => {
    expect(value(parseRelayUrl("wss://user:pass@relay.example.com"))).toMatch(/user name and password/);
    expect(value(parseRelayUrl("wss://user@relay.example.com"))).toMatch(/user name and password/);
    expect(value(parseRelayUrl("wss://:secret@relay.example.com"))).toMatch(/user name and password/);
    for (const text of ["wss://relay.example.com/room/home", "wss://relay.example.com/x", "wss://relay.example.com?a=1", "wss://relay.example.com#top"]) {
      expect(value(parseRelayUrl(text)), text).toMatch(/only the relay's address/);
    }
  });

  it("on an https page, refuses ws:// except to this machine, and says why", () => {
    expect(value(parseRelayUrl("ws://relay.example.com", { secure: true }))).toMatch(/https/);
    expect(value(parseRelayUrl("ws://192.168.1.20:8787", { secure: true }))).toMatch(/https/);
    for (const text of ["ws://localhost:8787", "ws://127.0.0.1:8787", "ws://[::1]:8787"]) {
      expect(parseRelayUrl(text, { secure: true }).ok, text).toBe(true);
    }
    expect(parseRelayUrl("wss://relay.example.com", { secure: true }).ok).toBe(true);
    expect(parseRelayUrl("ws://relay.example.com", { secure: false }).ok).toBe(true);
    expect(parseRelayUrl("ws://relay.example.com").ok).toBe(true);
  });
});

describe("relayAddress", () => {
  it("joins the relay and the room the way the relay reads them", () => {
    expect(relayAddress({ url: "wss://relay.example.com", room: "home" })).toBe("wss://relay.example.com/room/home");
    expect(relayAddress({ url: "ws://localhost:8787", room: "a.b-c_d" })).toBe("ws://localhost:8787/room/a.b-c_d");
  });
});

describe("saved settings", () => {
  const settings = { url: "wss://relay.example.com", room: "family" };

  it("are saved and loaded again", () => {
    const storage = new MemoryStorage();
    expect(loadRelaySettings(storage)).toBeUndefined();
    expect(saveRelaySettings(storage, settings)).toBe(true);
    expect(loadRelaySettings(storage)).toEqual(settings);
  });

  it("are forgotten on request", () => {
    const storage = new MemoryStorage();
    saveRelaySettings(storage, settings);
    forgetRelaySettings(storage);
    expect(loadRelaySettings(storage)).toBeUndefined();
    expect(storage.getItem(RELAY_KEY)).toBeNull();
  });

  it("are not trusted when what is saved is damaged, of another shape, or not written the way the page writes them", () => {
    const storage = new MemoryStorage();
    for (const saved of [
      "not json",
      "null",
      "5",
      "[]",
      "{}",
      '{"url":5,"room":"x"}',
      '{"url":"wss://relay.example.com"}',
      '{"url":"https://relay.example.com","room":"x"}',
      '{"url":"wss://relay.example.com/path","room":"x"}',
      '{"url":"WSS://Relay.Example.com","room":"x"}',
      '{"url":"wss://relay.example.com","room":"has space"}',
      '{"url":"wss://relay.example.com","room":" padded "}',
    ]) {
      storage.setItem(RELAY_KEY, saved);
      expect(loadRelaySettings(storage), saved).toBeUndefined();
    }
  });

  it("are checked for an https page when loaded", () => {
    const storage = new MemoryStorage();
    saveRelaySettings(storage, { url: "ws://relay.example.com", room: "x" });
    expect(loadRelaySettings(storage)).toEqual({ url: "ws://relay.example.com", room: "x" });
    expect(loadRelaySettings(storage, { secure: true })).toBeUndefined();
  });

  it("do not stop a page whose storage refuses reads and writes", () => {
    const refusing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(saveRelaySettings(refusing, settings)).toBe(false);
    expect(loadRelaySettings(refusing)).toBeUndefined();
    expect(() => forgetRelaySettings(refusing)).not.toThrow();
  });

  it("are written under a key no device's copies use", () => {
    expect(RELAY_KEY.startsWith("converge-tabs:")).toBe(false);
  });
});

describe("parseRelayUrl and an address with only spaces in it", () => {
  it("asks for an address, as it does for an empty one", () => {
    expect(value(parseRelayUrl("   "))).toBe(value(parseRelayUrl("")));
    expect(value(parseRelayUrl("   "))).toMatch(/Enter the relay's address/);
  });
});
