import type { Plan, TurnHeardMessage, Usage } from "../../../shared/generated/typescript/protocol.ts";
import type { Client, Database } from "../db/database.ts";
import type { Way } from "../gateway/gateway.ts";
import type { Log } from "../lib/log.ts";
import type { Settings } from "../lib/settings.ts";
import { planOf } from "../plans/plans.ts";
import type { ProviderUsage } from "../voice/provider.ts";

/** What a model costs, in dollars: per million tokens or letters, or per second of sound. */
export interface Prices {
  input_text?: number;
  cached_text?: number;
  output_text?: number;
  input_audio?: number;
  cached_audio?: number;
  output_audio?: number;
  per_million_characters?: number;
  per_audio_second?: number;
}

/** What one paid request has cost. What the service itself says counts more than the table of prices. */
export const costInDollars = ({ input, output, audio_seconds, characters, reported_cost_usd }: ProviderUsage, prices: Prices | undefined): number | undefined => {
  if (reported_cost_usd !== undefined) return reported_cost_usd;
  if (!prices) return undefined;
  const parts: [number, number | undefined][] = [
    [input.text / 1e6, prices.input_text], [input.cached_text / 1e6, prices.cached_text ?? prices.input_text], [output.text / 1e6, prices.output_text],
    [input.audio / 1e6, prices.input_audio], [input.cached_audio / 1e6, prices.cached_audio ?? prices.input_audio], [output.audio / 1e6, prices.output_audio],
    [(characters ?? 0) / 1e6, prices.per_million_characters], [audio_seconds ?? 0, prices.per_audio_second],
  ];
  let sum = 0;
  for (const [amount, price] of parts) {
    if (!amount) continue;
    if (price === undefined) return undefined; // part of it has no price, so the sum would be too low
    sum += amount * price;
  }
  return sum;
};

/** Which kind of model does the work (9.1). */
const LANE = { voice: 1, greeting: 1, service: 1, typed: 2, summary: 2, live: 2, look: 2, read: 2, task: 2, hard_task: 3 } as const;
export type Kind = keyof typeof LANE;

export interface TurnRow {
  id: string;
  userId: string;
  how: "voice" | "typed" | "greeting";
  provider: string;
  backup: boolean;
  voiceInMs: number;
  voiceOutMs: number;
  wordsMs: number | undefined;
  firstSoundMs: number | undefined;
  answerMs: number | undefined;
  doneMs: number;
  interrupted: boolean;
  failed: string | undefined;
  way: Way | undefined;
  actedMs: number | undefined;
  heardActedMs: number | undefined;
}

export type Heard = Pick<TurnHeardMessage, "first_sound_ms" | "answer_ms" | "lowered" | "paused" | "gaps">;

/** The day of a user, in their own time zone. It is what the allowance of a day is counted by (8.9). */
const TODAY = "(now() AT TIME ZONE u.time_zone)::date";
const whole = (ms: number | undefined): number | null => (ms === undefined ? null : Math.max(0, Math.round(ms)));
/** The prices change rarely, and what was spent by others is not needed to the second. */
const KEEP_MS = 60_000;

/** Counts what is used and what it costs, and knows what is left (8.9, 9.5, 12.7). */
export class UsageBook {
  readonly #database: Database;
  readonly #log: Log;
  readonly #settings: () => Promise<Settings>;
  #prices: { at: number; table: Map<string, Prices> } | undefined;
  #spent: { at: number; inr: number } | undefined;
  readonly #onCap: ((inr: number) => void) | undefined;
  /** The day on which it was said that the money is used up. */
  #toldOn = "";

  /** `onCap` hears it once a day when all users together have used up what the server may spend. */
  constructor(database: Database, log: Log, settings: () => Promise<Settings>, onCap?: (inr: number) => void) {
    this.#database = database;
    this.#log = log;
    this.#settings = settings;
    this.#onCap = onCap;
  }

  /** The plan of a user, and what is left of it today. */
  async left(userId: string): Promise<{ plan: Plan; usage: Usage }> {
    const [plan, { rows }] = await Promise.all([
      planOf(this.#database, userId),
      this.#database.query<{ voice_ms: string; typed_messages: number }>(`SELECT d.voice_ms, d.typed_messages FROM usage_daily d JOIN users u ON u.id = d.user_id WHERE u.id = $1 AND d.day = ${TODAY}`, [userId]),
    ]);
    const { voice_ms = 0, typed_messages = 0 } = rows[0] ?? {};
    const { voice_minutes_a_day: minutes, typed_messages_a_day: messages } = plan.limits;
    // Whatever is left of a second counts as none, so that nobody is told of a second that they do not have.
    return { plan, usage: { voice_seconds_left_today: Math.max(0, Math.floor(minutes * 60 - Number(voice_ms) / 1000)), top_up_seconds_left: 0, typed_messages_left_today: Math.max(0, messages - typed_messages) } };
  }

  /** Counts a typed message, if there is still one left today. Several at the same moment cannot get past the limit. */
  takeTyped(userId: string, limit: number): Promise<boolean> { return this.#take("typed_messages", userId, limit); }

  /** Counts an answer from the web in the same way. */
  async takeLive(userId: string): Promise<boolean> { return this.#take("live_answers", userId, (await planOf(this.#database, userId)).limits.live_answers_a_day); }

  /** Counts a longer task (9.4, 12.7). */
  async takeTask(userId: string): Promise<boolean> { return this.#take("complex_tasks", userId, (await planOf(this.#database, userId)).limits.complex_tasks_a_day); }

  /** How many longer tasks a user can still begin today. */
  async tasksLeft(userId: string): Promise<number> {
    const [{ limits }, { rows }] = await Promise.all([planOf(this.#database, userId), this.#database.query<{ many: number }>(`SELECT d.complex_tasks AS many FROM usage_daily d JOIN users u ON u.id = d.user_id WHERE u.id = $1 AND d.day = ${TODAY}`, [userId])]);
    return Math.max(0, limits.complex_tasks_a_day - (rows[0]?.many ?? 0));
  }

  /** Counts a task for the stronger planner, if the plan has one left this month. */
  async takeHard(userId: string): Promise<boolean> {
    const limit = (await planOf(this.#database, userId)).limits.hard_tasks_a_month;
    if (limit <= 0) return false;
    const { rowCount } = await this.#database.query(
      `INSERT INTO usage_daily (user_id, day, hard_tasks) SELECT u.id, ${TODAY}, 1 FROM users u WHERE u.id = $1 AND (SELECT coalesce(sum(d.hard_tasks), 0) FROM usage_daily d WHERE d.user_id = u.id AND d.day >= date_trunc('month', now() AT TIME ZONE u.time_zone)::date) < $2
       ON CONFLICT (user_id, day) DO UPDATE SET hard_tasks = usage_daily.hard_tasks + 1`, [userId, limit]);
    return rowCount === 1;
  }

  /** Nothing has come of the task, and that was not the fault of the user. */
  async returnTask(userId: string): Promise<void> {
    await this.#database.query(`UPDATE usage_daily d SET complex_tasks = d.complex_tasks - 1 FROM users u WHERE u.id = $1 AND d.user_id = u.id AND d.day = ${TODAY} AND d.complex_tasks > 0`, [userId]);
  }

  async #take(what: "typed_messages" | "live_answers" | "complex_tasks", userId: string, limit: number): Promise<boolean> {
    if (limit <= 0) return false;
    const { rowCount } = await this.#database.query(
      `INSERT INTO usage_daily (user_id, day, ${what}) SELECT u.id, ${TODAY}, 1 FROM users u WHERE u.id = $1
       ON CONFLICT (user_id, day) DO UPDATE SET ${what} = usage_daily.${what} + 1 WHERE usage_daily.${what} < $2`, [userId, limit]);
    return rowCount === 1;
  }

  /** The search has brought nothing, so it does not count. */
  async returnLive(userId: string): Promise<void> {
    await this.#database.query(`UPDATE usage_daily d SET live_answers = d.live_answers - 1 FROM users u WHERE u.id = $1 AND d.user_id = u.id AND d.day = ${TODAY} AND d.live_answers > 0`, [userId]);
  }

  /** Gives back a typed message that got no answer, because something went wrong. */
  async returnTyped(userId: string): Promise<void> {
    await this.#database.query(`UPDATE usage_daily d SET typed_messages = d.typed_messages - 1 FROM users u WHERE u.id = $1 AND d.user_id = u.id AND d.day = ${TODAY} AND d.typed_messages > 0`, [userId]);
  }

  /** Writes down a turn that is over. Its voice counts against the allowance. */
  async writeTurn(turn: TurnRow, client: Client | Database = this.#database): Promise<void> {
    await client.query(
      `INSERT INTO turns (id, user_id, how, provider, backup, voice_in_ms, voice_out_ms, words_ms, first_sound_ms, answer_ms, done_ms, interrupted, failed, way_ms, way_through, acted_ms, heard_acted_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [turn.id, turn.userId, turn.how, turn.provider, turn.backup, whole(turn.voiceInMs), whole(turn.voiceOutMs), whole(turn.wordsMs), whole(turn.firstSoundMs), whole(turn.answerMs), whole(turn.doneMs), turn.interrupted, turn.failed ?? null, whole(turn.way?.ms), turn.way?.through ?? null, whole(turn.actedMs), whole(turn.heardActedMs)]);
    const voice = whole(turn.voiceInMs + turn.voiceOutMs)!;
    if (voice > 0) await client.query(`INSERT INTO usage_daily (user_id, day, voice_ms) SELECT u.id, ${TODAY}, $2 FROM users u WHERE u.id = $1 ON CONFLICT (user_id, day) DO UPDATE SET voice_ms = usage_daily.voice_ms + excluded.voice_ms`, [turn.userId, voice]);
  }

  /** What the app says about a turn: how long the user really waited (8.8), and how often its voice broke and then went on. */
  async writeHeard(turnId: string, userId: string, { first_sound_ms: first, answer_ms: answer, lowered, paused, gaps }: Heard, client: Client | Database = this.#database): Promise<void> {
    await client.query("UPDATE turns SET heard_first_ms = $3, heard_answer_ms = $4, lowered = $5, paused = $6, gaps = $7 WHERE id = $1 AND user_id = $2", [turnId, userId, ...[first, answer, lowered, paused, gaps].map(whole)]);
  }

  /** The user has stopped a reply that was complete here, and that was still being played. */
  async writeInterrupted(turnId: string, userId: string): Promise<void> {
    await this.#database.query("UPDATE turns SET interrupted = true WHERE id = $1 AND user_id = $2", [turnId, userId]);
  }

  /** Writes down one paid request, and returns what it has cost. Without a user, it was for nobody in particular, such as a health check. */
  async writeCost(userId: string | undefined, turnId: string | undefined, kind: Kind, provider: string, usage: ProviderUsage, taskId?: string): Promise<number> {
    const [prices, { money }] = await Promise.all([this.#priceTable(), this.#settings()]);
    const dollars = costInDollars(usage, prices.get(usage.model));
    // It would look as if it were free, and the ceilings would not see it.
    if (dollars === undefined) this.#log.error({}, "usage.no_price");
    const inr = (dollars ?? 0) * (1 + (money.fees[provider] ?? 0)) * money.inr_for_a_dollar;
    const { model, estimated = false, ...used } = usage;
    if (this.#spent) this.#spent.inr += inr;
    await this.#database.query("INSERT INTO usage_events (user_id, turn_id, kind, lane, provider, model, used, cost_inr, estimated, task_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)", [userId ?? null, turnId ?? null, kind, LANE[kind], provider, model, JSON.stringify(used), inr, estimated, taskId ?? null]);
    if (userId) await this.#database.query(`INSERT INTO usage_daily (user_id, day, cost_inr) SELECT u.id, ${TODAY}, $2 FROM users u WHERE u.id = $1 ON CONFLICT (user_id, day) DO UPDATE SET cost_inr = usage_daily.cost_inr + excluded.cost_inr`, [userId, inr]);
    return inr;
  }

  /**
   * Whether the server may spend nothing more today: for this user, or for all users together (12.12). A user who only talks and
   * types stays far below their part of it. It is there for an app that somebody has changed. The day of all is that of the owner, in India.
   */
  async capReached(userId: string): Promise<boolean> {
    const { money } = await this.#settings();
    const { rows: mine } = await this.#database.query<{ inr: string }>(`SELECT d.cost_inr AS inr FROM usage_daily d JOIN users u ON u.id = d.user_id WHERE u.id = $1 AND d.day = ${TODAY}`, [userId]);
    if (Number(mine[0]?.inr ?? 0) >= money.cap_a_user_a_day_inr) {
      this.#log.warn({ user: userId }, "usage.user_cap_reached");
      return true;
    }
    if (!this.#spent || Date.now() - this.#spent.at > KEEP_MS) {
      const { rows } = await this.#database.query<{ inr: string }>("SELECT coalesce(sum(cost_inr), 0) AS inr FROM usage_events WHERE at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'");
      this.#spent = { at: Date.now(), inr: Number(rows[0]!.inr) };
    }
    const reached = this.#spent.inr >= money.cap_a_day_inr;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    if (reached && this.#toldOn !== today) {
      this.#toldOn = today;
      this.#log.warn({}, "usage.cap_reached");
      this.#onCap?.(money.cap_a_day_inr);
    }
    return reached;
  }

  async #priceTable(): Promise<Map<string, Prices>> {
    if (!this.#prices || Date.now() - this.#prices.at > KEEP_MS) {
      const { rows } = await this.#database.query<{ model: string; prices: Prices }>("SELECT model, prices FROM price_table");
      this.#prices = { at: Date.now(), table: new Map(rows.map(({ model, prices }) => [model, prices])) };
    }
    return this.#prices.table;
  }
}
