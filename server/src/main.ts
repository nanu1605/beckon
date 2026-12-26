import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { migrate } from "./db/migrate.ts";
import { startJobs } from "./jobs/jobs.ts";
import { createLog } from "./lib/log.ts";
import { createMailer } from "./mail/mail.ts";

const log = createLog();

const start = async (): Promise<void> => {
  const config = readConfig(process.env);
  const migrated = await migrate(config.databaseUrl);
  log.info({ count: migrated.length }, "server.migrated");
  const database = openDatabase(config.databaseUrl, (err) => log.warn({ err }, "database.connection_lost"));
  const { http, beginStopping } = await createApp({ database, log, mailer: createMailer(config.mail), tokenKey: config.tokenKey, google: config.google, build: config.build });
  const stopJobs = startJobs(database, log);

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) process.exit(1); // asked a second time: at once
    stopping = true;
    log.info({}, "server.stopping");
    beginStopping();
    stopJobs();
    setTimeout(() => process.exit(1), 20_000).unref();
    // A connection that the proxy keeps open for the next request would hold up the end.
    const sweep = setInterval(() => http.server.closeIdleConnections(), 200);
    await http.close();
    clearInterval(sweep);
    await database.end();
    log.info({}, "server.stopped");
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());

  await http.listen({ port: config.port, host: "0.0.0.0", listenTextResolver: () => "server.listening" });
  log.info({ code: config.environment }, "server.started");
};

start().catch((err: unknown) => {
  log.error({ err }, "server.start_failed");
  // The log never shows texts. This one names a missing setting or a broken migration, and holds no content.
  if (err instanceof Error && /^(The setting|Migration) /.test(err.message)) console.error(err.message);
  process.exit(1);
});
