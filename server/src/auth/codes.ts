import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { type Database, inTransaction } from "../db/database.ts";
import { Problem } from "../lib/problem.ts";
import type { Mailer } from "../mail/mail.ts";

const MINUTES = 10;
const ATTEMPTS = 5;
const RESEND_SECONDS = 60;
const PER_HOUR = 5;
/** Any fixed number will do. It names the lock in the database. */
const ONE_AT_A_TIME = 727_004;

export interface Codes {
  start(email: string): Promise<{ codeId: string; expiresInSeconds: number; resendAfterSeconds: number }>;
  /** The address that the code was sent to. */
  verify(codeId: string, code: string): Promise<string>;
}

/** Sign-in codes of six digits, sent by email (spec 12.2). */
export const createCodes = (database: Database, mailer: Mailer, key: Buffer): Codes => {
  const hash = (codeId: string, code: string): Buffer => createHmac("sha256", key).update(`email code ${codeId} ${code}`).digest();

  return {
    async start(email) {
      const { codeId, code } = await inTransaction(database, async (client) => {
        // One after the other, so that requests at the same moment see each other's codes.
        await client.query("SELECT pg_advisory_xact_lock($1)", [ONE_AT_A_TIME]);
        const { rows } = await client.query<{ wait: number | null; this_hour: number; today: number }>(
          `SELECT ceil($2 - extract(epoch FROM now() - max(created_at) FILTER (WHERE lower(email) = lower($1))))::int AS wait,
                  count(*) FILTER (WHERE lower(email) = lower($1) AND created_at > now() - interval '1 hour')::int AS this_hour,
                  count(*)::int AS today
           FROM email_codes WHERE created_at > now() - interval '24 hours'`, [email, RESEND_SECONDS]);
        const { wait, this_hour, today } = rows[0]!;
        if (wait !== null && wait > 0) throw new Problem(429, "code_just_sent", `We have just sent you a code. You can ask for a new one in ${wait} seconds.`);
        if (this_hour >= PER_HOUR) throw new Problem(429, "too_many_codes", "We have sent several codes to this address. Use the newest one, or try again in an hour.");
        if (today >= mailer.perDay) throw new Problem(503, "mail_limit", "We can't send more codes today. Sign in with Google, or try again tomorrow.");

        const code = String(randomInt(1_000_000)).padStart(6, "0");
        const { rows: made } = await client.query<{ id: string }>(
          "INSERT INTO email_codes (email, hash, expires_at) VALUES ($1, '', now() + make_interval(mins => $2)) RETURNING id", [email, MINUTES]);
        const codeId = made[0]!.id;
        await client.query("UPDATE email_codes SET hash = $2 WHERE id = $1", [codeId, hash(codeId, code)]);
        return { codeId, code };
      });
      try {
        await mailer.sendCode(email, code, MINUTES, codeId);
      } catch (error) {
        await database.query("DELETE FROM email_codes WHERE id = $1", [codeId]);
        throw error;
      }
      return { codeId, expiresInSeconds: MINUTES * 60, resendAfterSeconds: RESEND_SECONDS };
    },

    async verify(codeId, code) {
      // The failed try has to stay counted, so the refusal is returned and thrown only after the transaction.
      const result = await inTransaction(database, async (client): Promise<string | Problem> => {
        const { rows } = await client.query<{ email: string; hash: Buffer; attempts: number; over: boolean }>(
          "SELECT email, hash, attempts, used_at IS NOT NULL OR expires_at <= now() AS over FROM email_codes WHERE id = $1 FOR UPDATE", [codeId]);
        const row = rows[0];
        if (!row || row.over) return new Problem(401, "code_expired", "This code no longer works. Ask for a new one.");
        if (row.attempts >= ATTEMPTS) return new Problem(401, "too_many_tries", "There were too many wrong tries. Ask for a new code.");
        if (row.hash.length !== 32 || !timingSafeEqual(row.hash, hash(codeId, code))) {
          await client.query("UPDATE email_codes SET attempts = attempts + 1 WHERE id = $1", [codeId]);
          return row.attempts + 1 >= ATTEMPTS
            ? new Problem(401, "too_many_tries", "There were too many wrong tries. Ask for a new code.")
            : new Problem(401, "code_wrong", "This is not the right code. Check the email and try again.");
        }
        await client.query("UPDATE email_codes SET used_at = now() WHERE id = $1", [codeId]);
        return row.email;
      });
      if (result instanceof Problem) throw result;
      return result;
    },
  };
};
