/** Starts the relay. Settings come from the environment; keys are never written down anywhere else. */
import { fileURLToPath } from "node:url";
import { createRelay, faultCode } from "./server.ts";

const { env } = process;
/** Found from this file, so that the relay works from whatever folder it is started in. */
const inLab = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));

function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

const password = env.LAB_PASSWORD ?? "";
if (password.length < 12) refuse("Set LAB_PASSWORD to a password of at least 12 characters, then start the lab again.");
const port = Number(env.LAB_PORT || "8787");
if (!Number.isInteger(port) || port < 0 || port > 65_535) refuse("LAB_PORT must be a whole number up to 65535. Leave it out to use 8787.");

// What Node prints by itself for an unexpected fault includes its message, and that could hold a key
// or something that was said (spec 5.5). The place in the code is enough to find the cause.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (fault: unknown) => {
    const where = /\n\s+at .*?([\w.-]+\.ts:\d+)/.exec((fault as Error | null)?.stack ?? "")?.[1];
    console.error(JSON.stringify({ at: new Date().toISOString(), event: "crash", code: faultCode(fault), where }));
    process.exit(1);
  });
}

try {
  const relay = await createRelay({
    host: env.LAB_HOST || "127.0.0.1",
    port,
    password,
    dataDir: env.LAB_DATA || inLab("data"),
    webDir: inLab("dist/web"),
    env,
  });
  console.log(`The voice lab is ready. Open http://localhost:${relay.port} in your browser.`);
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => void relay.close().then(() => process.exit(0)));
  }
} catch (error) {
  // Nothing has been said or sent yet, so this message is about a port or a file and safe to show.
  const inUse = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
  refuse(
    inUse
      ? `Port ${port} is already in use. Stop the other program, or set LAB_PORT to another number.`
      : `The lab could not start:\n${(error as Error).message}\nPut this right, then start it again.`,
  );
}
