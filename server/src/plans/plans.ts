import type { Limits, Plan } from "../../../shared/generated/typescript/protocol.ts";
import type { Client, Database } from "../db/database.ts";

const NOTHING: Limits = { voice_minutes_a_day: 0, typed_messages_a_day: 0, live_answers_a_day: 0, complex_tasks_a_day: 0, hard_tasks_a_month: 0 };

/** The trial starts with the first sign-in (12.7). Its length and its limits are a row in the table of plans. */
export const startTrial = (client: Client, userId: string): Promise<unknown> =>
  client.query("INSERT INTO subscriptions (user_id, plan_id, status, ends_at) SELECT $1, id, 'active', now() + make_interval(days => trial_days) FROM plans WHERE id = 'trial'", [userId]);

/** The people who try the test server need more than a customer in a trial, and longer. What it may cost in a day stays limited. */
export const openForTests = async (database: Database): Promise<void> => {
  await database.query("UPDATE plans SET trial_days = 400, voice_minutes_a_day = 60, typed_messages_a_day = 200, live_answers_a_day = 50, complex_tasks_a_day = 20, hard_tasks_a_month = 20 WHERE id = 'trial'");
  await database.query("UPDATE subscriptions SET ends_at = started_at + interval '400 days' WHERE plan_id = 'trial' AND status = 'active'");
};

/** The plan of a user, or "none" when the trial or the plan has ended. */
export const planOf = async (database: Database, userId: string): Promise<Plan> => {
  const { rows } = await database.query<Limits & { id: "trial" | "standard" | "premium"; name: string; ends_at: Date }>(
    `SELECT p.id, p.name, s.ends_at, p.voice_minutes_a_day, p.typed_messages_a_day, p.live_answers_a_day, p.complex_tasks_a_day, p.hard_tasks_a_month
     FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.user_id = $1 AND s.status = 'active' AND s.ends_at > now()`, [userId]);
  const row = rows[0];
  if (!row) return { id: "none", name: "No plan", limits: NOTHING };
  const { id, name, ends_at, ...limits } = row;
  return { id, name, ends_at: ends_at.toISOString(), limits };
};
