import type { RelayOptions } from "./relay";

/** Where the relay listens and how it is set up. */
export interface Settings {
  readonly port: number;
  readonly host: string;
  readonly relay: RelayOptions;
}

/** What the command line asked for. */
export type Parsed =
  | { readonly kind: "run"; readonly settings: Settings }
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string };

export const USAGE = `Usage: relay [options]

Runs the converge relay, which lets devices on different machines share a list.
Clients connect with a WebSocket to /room/<name>.

Options (each can also be set in the environment variable shown):
  --port <n>            port to listen on, 0 for any free one      PORT         default 8787
  --host <address>      address to listen on; 0.0.0.0 for all      HOST         default 127.0.0.1
  --origin <origin>     a site allowed to connect; repeat it       ORIGINS      default any
                        (ORIGINS is a comma-separated list)
  --max-rooms <n>       most rooms at once                         MAX_ROOMS    default 1000
  --max-per-room <n>    most clients in one room                   MAX_PER_ROOM default 50
  --max-message <n>     most bytes in one message                  MAX_MESSAGE  default 1048576
  --ping-interval <ms>  how often to check clients; 0 for never    PING_INTERVAL default 30000
  --help                show this
`;

const FLAGS = {
  "--port": "port",
  "--host": "host",
  "--origin": "origin",
  "--max-rooms": "maxRooms",
  "--max-per-room": "maxPerRoom",
  "--max-message": "maxMessage",
  "--ping-interval": "pingInterval",
} as const;

type Key = (typeof FLAGS)[keyof typeof FLAGS];

const ENVIRONMENT: Readonly<Record<Exclude<Key, "origin">, string>> = {
  port: "PORT",
  host: "HOST",
  maxRooms: "MAX_ROOMS",
  maxPerRoom: "MAX_PER_ROOM",
  maxMessage: "MAX_MESSAGE",
  pingInterval: "PING_INTERVAL",
};

/** A whole number from `minimum` up to `maximum`, written in digits only. */
function whole(name: string, text: string, minimum: number, maximum: number): number | string {
  if (!/^\d{1,15}$/.test(text)) return `${name} must be a whole number, not "${text}"`;
  const value = Number(text);
  if (value < minimum || value > maximum) return `${name} must be from ${minimum} to ${maximum}, not ${value}`;
  return value;
}

/**
 * Read the command line and the environment. A flag beats the environment variable of the same
 * meaning. Flags are written `--name value` or `--name=value`. Anything unknown is an error, so a
 * typo is never silently ignored.
 */
export function parseArguments(argv: readonly string[], env: Readonly<Record<string, string | undefined>> = {}): Parsed {
  const given = new Map<Key, string[]>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--help" || argument === "-h") return { kind: "help" };
    const equals = argument.indexOf("=");
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    const key = (FLAGS as Readonly<Record<string, Key | undefined>>)[flag];
    if (key === undefined) return { kind: "error", message: `unknown option ${argument}` };
    let value: string | undefined;
    if (equals !== -1) {
      value = argument.slice(equals + 1);
    } else {
      value = argv[index + 1];
      index += 1;
    }
    if (value === undefined || value === "") return { kind: "error", message: `${flag} needs a value` };
    given.set(key, [...(given.get(key) ?? []), value]);
  }
  const text = (key: Exclude<Key, "origin">): string | undefined => {
    const fromFlag = given.get(key);
    if (fromFlag !== undefined) return fromFlag[fromFlag.length - 1];
    const fromEnv = env[ENVIRONMENT[key]];
    return fromEnv === undefined || fromEnv === "" ? undefined : fromEnv;
  };
  const number = (key: Exclude<Key, "origin" | "host">, name: string, minimum: number, maximum: number, fallback: number): number | string => {
    const value = text(key);
    return value === undefined ? fallback : whole(name, value, minimum, maximum);
  };
  const port = number("port", "--port", 0, 65_535, 8787);
  const maxRooms = number("maxRooms", "--max-rooms", 1, 1_000_000, 1000);
  const maxPerRoom = number("maxPerRoom", "--max-per-room", 1, 1_000_000, 50);
  const maxMessage = number("maxMessage", "--max-message", 1, 64 * 1024 * 1024, 1_048_576);
  const pingInterval = number("pingInterval", "--ping-interval", 0, 86_400_000, 30_000);
  for (const result of [port, maxRooms, maxPerRoom, maxMessage, pingInterval]) {
    if (typeof result === "string") return { kind: "error", message: result };
  }
  const origins = given.get("origin") ?? (env.ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter((origin) => origin !== "");
  return {
    kind: "run",
    settings: {
      port: port as number,
      host: text("host") ?? "127.0.0.1",
      relay: {
        rooms: { maxRooms: maxRooms as number, maxPerRoom: maxPerRoom as number },
        maxMessage: maxMessage as number,
        pingInterval: pingInterval as number,
        ...(origins.length > 0 ? { allowedOrigins: origins } : {}),
      },
    },
  };
}
