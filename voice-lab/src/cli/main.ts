/** The command line of the voice lab: node src/cli/main.ts <command> [options] */
import { fileURLToPath } from "node:url";
import { batch, BATCH_USAGE } from "./batch.ts";
import { cost, COST_USAGE } from "./cost.ts";
import { Problem, type Io } from "./lab.ts";
import { limits, LIMITS_USAGE } from "./limits.ts";
import { prepareScripts, PREPARE_USAGE } from "./prepare-scripts.ts";
import { report, REPORT_USAGE } from "./report.ts";
import { soak, SOAK_USAGE } from "./soak.ts";

const COMMANDS: Record<string, { run: (args: string[], io: Io) => Promise<void>; usage: string }> = {
  batch: { run: (args, io) => batch(args, io), usage: BATCH_USAGE },
  "prepare-scripts": { run: (args, io) => prepareScripts(args, io), usage: PREPARE_USAGE },
  cost: { run: (args, io) => cost(args, io), usage: COST_USAGE },
  soak: { run: (args, io) => soak(args, io), usage: SOAK_USAGE },
  limits: { run: limits, usage: LIMITS_USAGE },
  report: { run: report, usage: REPORT_USAGE },
};

const USAGE = `The voice lab from the command line. Run it in the voice-lab folder:

  node src/cli/main.ts <command> [options]

${Object.values(COMMANDS).map(({ usage }) => `  ${usage.split("\n")[0]!.replace(":", "\n     ")}`).join("\n")}

  node src/cli/main.ts <command> --help   shows the options of one command

The lab has to be running, except for prepare-scripts and for limits with --cost.
Its password is read from LAB_PASSWORD and is never given as an option, because options are kept in
the history of the terminal.`;

/** Returns the exit code: 0 when everything went well. */
export async function main(args: string[], io: Io, warn: (line: string) => void): Promise<number> {
  const [name = "", ...rest] = args;
  if (name === "" || name === "help" || name === "--help" || name === "-h") {
    io.say(USAGE);
    return name === "" ? 1 : 0;
  }
  const command = COMMANDS[name];
  if (!command) {
    warn(`There is no command "${name}".\n\n${USAGE}`);
    return 1;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    io.say(command.usage);
    return 0;
  }
  try {
    await command.run(rest, io);
    return 0;
  } catch (error) {
    warn(explain(error, command.usage));
    return 1;
  }
}

export function explain(error: unknown, usage: string): string {
  const { code, message } = (error ?? {}) as NodeJS.ErrnoException;
  if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS")) return `${message}\n\n${usage}`;
  // The lab's own code throws plain errors with a message for people, for example about limits.json.
  const forPeople = error instanceof Problem || (error?.constructor === Error && code === undefined);
  return forPeople ? message : fault(error);
}

/**
 * A fault in the program itself. Its message could hold something that was said (spec 5.5), so only
 * its place is shown.
 */
function fault(error: unknown): string {
  const { name, code, stack } = (error ?? {}) as NodeJS.ErrnoException;
  const place = /([\w.-]+\.ts:\d+)/.exec(stack ?? "")?.[1] ?? "an unknown place";
  return `The command stopped because of a fault in the program (${code ?? name} at ${place}). Report this place to whoever looks after the lab.`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stop = new AbortController();
  // The second Ctrl+C stops at once, because nothing listens for it any more.
  process.once("SIGINT", () => {
    console.error("Stopping after the current turn. Press Ctrl+C again to stop at once.");
    stop.abort();
  });
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    process.on(event, (error: unknown) => {
      console.error(fault(error));
      process.exit(1);
    });
  }
  const io: Io = { env: process.env, say: (line) => console.log(line), signal: stop.signal };
  process.exitCode = await main(process.argv.slice(2), io, (line) => console.error(line));
}
