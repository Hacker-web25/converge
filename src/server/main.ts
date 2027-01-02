// Node only: the command that runs a relay. `npm run relay` builds this file and starts it.
import { USAGE, parseArguments } from "./options";
import { Relay } from "./relay";

/** Run the relay until it is told to stop. Returns the exit code if it cannot start. */
async function main(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): Promise<number | undefined> {
  const parsed = parseArguments(argv, env);
  if (parsed.kind === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.kind === "error") {
    process.stderr.write(`relay: ${parsed.message}\n\n${USAGE}`);
    return 2;
  }
  const { port, host, relay: options } = parsed.settings;
  const relay = new Relay(options);
  let actual: number;
  try {
    actual = await relay.listen(port, host);
  } catch (error) {
    process.stderr.write(`relay: cannot listen on ${host}:${port}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    process.stdout.write(`${signal}: saying goodbye to clients and stopping\n`);
    void relay.close().then(() => process.exit(0));
  };
  // Before the line that says it is listening: whoever reads that line may signal the process at once, and a
  // signal that comes before these are set would end the process with no goodbye and no exit code.
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  const shown = host.includes(":") ? `[${host}]` : host;
  process.stdout.write(`converge relay listening on ws://${shown}:${actual}/room/<name>\n`);
  return undefined;
}

void main(process.argv.slice(2), process.env).then((code) => {
  if (code !== undefined) process.exit(code);
});
