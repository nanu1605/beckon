import type { Database } from "../db/database.ts";
import type { Log } from "../lib/log.ts";

/** Any fixed number. Whoever holds this lock does the work, so that two servers never do it twice. */
const LOCK = 727_003;

/** Deletes what is no longer needed. */
export const cleanUp = async (database: Database): Promise<number> => {
  const deleted = await Promise.all([
    database.query("DELETE FROM email_codes WHERE created_at < now() - interval '2 days'"),
    database.query("DELETE FROM pending_moves WHERE expires_at < now()"),
    // A used token stays as long as it would have been valid, because showing it again gives a theft away.
    database.query("DELETE FROM refresh_tokens WHERE expires_at < now()"),
    database.query("DELETE FROM sessions s WHERE ended_at < now() - interval '60 days' AND NOT EXISTS (SELECT 1 FROM refresh_tokens t WHERE t.session_id = s.id)"),
    database.query("DELETE FROM audit_log WHERE at < now() - interval '1 year'"),
    // What was said is kept for 30 days, and so is every summary of it (12.10).
    database.query("DELETE FROM messages WHERE at < now() - interval '30 days'"),
    database.query("DELETE FROM greetings WHERE at < now() - interval '30 days'"),
    database.query("DELETE FROM activity WHERE at < now() - interval '30 days'"),
    // With everything that they have done. One that is paused ends by itself long before.
    database.query("DELETE FROM tasks WHERE finished_at < now() - interval '30 days'"),
    // Those that are still to come stay until the user deletes them. One that has come stands on the page "Reminders" for 30 days from its time on,
    // also if it was set long before and nobody has seen it. One that was cancelled can have its time years ahead.
    database.query("DELETE FROM reminders WHERE state <> 'waiting' AND CASE state WHEN 'done' THEN greatest(due_at, shown_at) ELSE coalesce(shown_at, created_at) END < now() - interval '30 days'"),
  ]);
  // Only now, because a conversation takes its messages along.
  deleted.push(await database.query("DELETE FROM conversations WHERE last_at < now() - interval '30 days'"));
  return deleted.reduce((sum, { rowCount }) => sum + (rowCount ?? 0), 0);
};

/** Runs the clean-up once an hour. */
export const startJobs = (database: Database, log: Log, everyMs = 60 * 60_000): (() => void) => {
  const run = async (): Promise<void> => {
    const client = await database.connect();
    try {
      const { rows } = await client.query<{ mine: boolean }>("SELECT pg_try_advisory_lock($1) AS mine", [LOCK]);
      if (!rows[0]!.mine) return;
      try {
        log.info({ count: await cleanUp(database) }, "jobs.cleaned_up");
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [LOCK]);
      }
    } finally {
      client.release();
    }
  };
  const timer = setInterval(() => void run().catch((err: unknown) => log.error({ err }, "jobs.failed")), everyMs);
  timer.unref();
  return () => clearInterval(timer);
};
