import { randomUUID } from "node:crypto";
import { startHelpers } from "./actions/helpers.ts";
import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { migrate } from "./db/migrate.ts";
import { startJobs } from "./jobs/jobs.ts";
import { createLog } from "./lib/log.ts";
import { createSettings } from "./lib/settings.ts";
import { createAlarms } from "./mail/alarms.ts";
import { createMailer } from "./mail/mail.ts";
import { openForTests } from "./plans/plans.ts";
import { UsageBook } from "./usage/usage.ts";
import { startPlanning } from "./tasks/start.ts";
import { startVoices } from "./voice/start.ts";

const log = createLog();

/** Why the voice has changed over, in the words of an email. */
const REASONS: Record<string, string> = {
  auth: "its key is not accepted", quota: "there is no money left in the account, or the limit of the key is reached", outage: "the company has a fault",
  failures: "several tries in a row have failed", slow: "its answers took too long", healthy: "it works again",
};

const start = async (): Promise<void> => {
  const config = readConfig(process.env);
  const migrated = await migrate(config.databaseUrl);
  log.info({ count: migrated.length }, "server.migrated");
  const database = openDatabase(config.databaseUrl, (err) => log.warn({ err }, "database.connection_lost"));
  if (config.environment === "staging") await openForTests(database);
  const mailer = createMailer(config.mail);
  /** An email to the owner. If it can't be sent, the log still knows. */
  const alarm = createAlarms((subject, text) => {
    if (config.ownerEmail && mailer.works) mailer.sendAlert(config.ownerEmail, subject, text, randomUUID()).catch((err: unknown) => log.warn({ err }, "server.alert_failed"));
  });

  const settings = createSettings(database);
  const usage = new UsageBook(database, log, settings);
  const helpers = startHelpers({
    changes: (await settings()).helpers, key: config.voiceKeys.openrouter, log, usage,
    onWrongSettings: (what) => alarm("settings of the helpers", what, "the settings of the helpers are wrong", `The changes to the helpers in the table of settings are ignored, and the standard ones count.\n\n${what}`),
  });
  const planning = startPlanning({
    changes: (await settings()).tasks, keys: config.voiceKeys, log,
    onWrongSettings: (what) => alarm("settings of the tasks", what, "the settings of the tasks are wrong", `The changes to the tasks in the table of settings are ignored, and the standard ones count.\n\n${what}`),
  });
  const voices = startVoices({
    onWrongSettings: (what) => alarm("settings of the voice", what, "the settings of the voice are wrong", `The changes to the voice in the table of settings are ignored, and the voice runs with its standard settings.\n\n${what}`),
    changes: (await settings()).voice, keys: config.voiceKeys, log, usage,
    onSwitch({ from, to, because }) {
      void database.query("INSERT INTO provider_status (from_provider, to_provider, because) VALUES ($1, $2, $3)", [from, to, because]).catch((err: unknown) => log.error({ err }, "voice.switch_not_written"));
      const reason = because === "healthy" ? `${to} works again` : `at ${from}, ${REASONS[because] ?? because}`;
      alarm("voice", `${to}, ${because}`, `the voice now runs at ${to}`, `The voice has changed over from ${from} to ${to}, because ${reason}.${because === "healthy" ? "" : `\n\nThe assistant goes on speaking. The voice goes back by itself when ${from} works again.`}`);
    },
    onDown(provider, because, silent) {
      alarm(`down ${provider}`, `${because}, ${silent}`, silent ? "the assistant can't speak" : `the reserve voice at ${provider} does not work`, `The voice at ${provider} does not work: ${REASONS[because] ?? because}. ${silent ? "Nobody can take over, so the assistant neither speaks nor answers until it works again." : "The assistant goes on speaking, but nobody could take over if the main voice failed as well."}`);
    },
  });
  const { http, beginStopping } = await createApp({
    database, log, mailer, voices, helpers, planning, tokenKey: config.tokenKey, google: config.google, build: config.build,
    onWrongSettings: (which) => alarm("other settings", which, "some settings are wrong", `These settings in the database can't be used, and the standard counts instead: ${which}.`),
    onCap: (inr) => alarm("money", "used up", "the money for today is used up", `All users together have used up the ₹${inr} that the server may spend on the voice in a day. Until midnight, the assistant answers nobody.`),
  });
  const stopJobs = startJobs(database, log);

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) process.exit(1); // asked a second time: at once
    stopping = true;
    log.info({}, "server.stopping");
    beginStopping();
    stopJobs();
    voices?.stop();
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
