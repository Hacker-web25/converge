import { describe, expect, it } from "vitest";
import { USAGE, parseArguments, type Settings } from "../src/server/options";

function settings(argv: string[], env: Record<string, string> = {}): Settings {
  const parsed = parseArguments(argv, env);
  if (parsed.kind !== "run") throw new Error(`expected settings, got ${JSON.stringify(parsed)}`);
  return parsed.settings;
}

function message(argv: string[], env: Record<string, string> = {}): string {
  const parsed = parseArguments(argv, env);
  if (parsed.kind !== "error") throw new Error(`expected an error, got ${JSON.stringify(parsed)}`);
  return parsed.message;
}

describe("parseArguments", () => {
  it("has defaults for everything", () => {
    expect(settings([])).toEqual({
      port: 8787,
      host: "127.0.0.1",
      relay: { rooms: { maxRooms: 1000, maxPerRoom: 50 }, maxMessage: 1_048_576, pingInterval: 30_000 },
    });
  });

  it("reads each flag, written with a space or an equals sign", () => {
    const parsed = settings([
      "--port", "9000",
      "--host=0.0.0.0",
      "--max-rooms", "10",
      "--max-per-room=5",
      "--max-message", "2048",
      "--ping-interval=1000",
    ]);
    expect(parsed).toEqual({
      port: 9000,
      host: "0.0.0.0",
      relay: { rooms: { maxRooms: 10, maxPerRoom: 5 }, maxMessage: 2048, pingInterval: 1000 },
    });
  });

  it("collects every --origin", () => {
    expect(settings(["--origin", "https://a.example", "--origin=https://b.example"]).relay.allowedOrigins).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
  });

  it("reads the environment, with ORIGINS as a comma-separated list", () => {
    const parsed = settings([], {
      PORT: "1234",
      HOST: "::1",
      MAX_ROOMS: "7",
      MAX_PER_ROOM: "3",
      MAX_MESSAGE: "999",
      PING_INTERVAL: "0",
      ORIGINS: "https://a.example, https://b.example ,",
    });
    expect(parsed).toEqual({
      port: 1234,
      host: "::1",
      relay: {
        rooms: { maxRooms: 7, maxPerRoom: 3 },
        maxMessage: 999,
        pingInterval: 0,
        allowedOrigins: ["https://a.example", "https://b.example"],
      },
    });
  });

  it("lets a flag win over the environment, and the last of a repeated flag win", () => {
    expect(settings(["--port", "1"], { PORT: "2" }).port).toBe(1);
    expect(settings(["--port", "1", "--port", "3"]).port).toBe(3);
    expect(settings(["--origin", "https://flag.example"], { ORIGINS: "https://env.example" }).relay.allowedOrigins).toEqual([
      "https://flag.example",
    ]);
  });

  it("ignores an empty environment variable", () => {
    expect(settings([], { PORT: "", ORIGINS: "" }).port).toBe(8787);
    expect(settings([], { ORIGINS: "" }).relay.allowedOrigins).toBeUndefined();
  });

  it("allows port 0 and 65535, and refuses 65536", () => {
    expect(settings(["--port", "0"]).port).toBe(0);
    expect(settings(["--port", "65535"]).port).toBe(65_535);
    expect(message(["--port", "65536"])).toMatch(/--port must be from 0 to 65535/);
  });

  it("refuses a number that is not a whole number written in digits", () => {
    for (const bad of ["abc", "1.5", "-1", "1e3", " 5", "0x10", "99999999999999999999"]) {
      expect(message(["--max-rooms", bad]), bad).toMatch(/--max-rooms must be a whole number/);
    }
  });

  it("refuses a limit of zero where zero would make the relay useless, but allows a ping interval of zero", () => {
    expect(message(["--max-rooms", "0"])).toMatch(/from 1/);
    expect(message(["--max-per-room", "0"])).toMatch(/from 1/);
    expect(message(["--max-message", "0"])).toMatch(/from 1/);
    expect(settings(["--ping-interval", "0"]).relay.pingInterval).toBe(0);
  });

  it("checks the environment as it checks flags, and says which setting is wrong", () => {
    expect(message([], { PORT: "ninety" })).toMatch(/--port must be a whole number, not "ninety"/);
  });

  it("refuses an unknown option, a flag with no value, and a flag followed by nothing", () => {
    expect(message(["--prot", "1"])).toBe("unknown option --prot");
    expect(message(["--port"])).toBe("--port needs a value");
    expect(message(["--port="])).toBe("--port needs a value");
    expect(message(["stray"])).toBe("unknown option stray");
  });

  it("takes a message size up to 64 MiB and no more", () => {
    expect(settings(["--max-message", "67108864"]).relay.maxMessage).toBe(67_108_864);
    expect(message(["--max-message", "67108865"])).toMatch(/from 1 to 67108864/);
  });

  it("asks for help with --help or -h, even after other options", () => {
    expect(parseArguments(["--help"])).toEqual({ kind: "help" });
    expect(parseArguments(["--port", "1", "-h"])).toEqual({ kind: "help" });
  });

  it("has a usage text that names every flag", () => {
    for (const flag of ["--port", "--host", "--origin", "--max-rooms", "--max-per-room", "--max-message", "--ping-interval", "--help"]) {
      expect(USAGE).toContain(flag);
    }
  });
});
