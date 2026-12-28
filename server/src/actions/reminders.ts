import type { ActionResult, UpcomingReminder } from "../../../shared/generated/typescript/protocol.ts";
import type { RemindersParameters } from "../../../shared/generated/typescript/actions.ts";
import type { Database } from "../db/database.ts";
import { bestOf, meansAll } from "./match.ts";
import { count, cut, done, not } from "./results.ts";
import { localOf, momentOf, nextAfter, type Repeat, spoken } from "./when.ts";

/**
 * Reminders and timers (10.3, action 30). They are kept here, and the PC shows them at their time: it gets the list of the next
 * days whenever something changes, so they come without a connection too.
 */

interface Row {
  id: string;
  kind: "reminder" | "timer";
  text: string;
  due_at: Date;
  repeat: Repeat | null;
  begins: string | null;
  state: "waiting" | "done" | "cancelled";
  shown_at: Date | null;
  shown_for: Date | null;
}
const COLUMNS = "id, kind, text, due_at, repeat, to_char(begins, 'YYYY-MM-DD\"T\"HH24:MI') AS begins, state, shown_at, shown_for";
const ZONE = "(SELECT time_zone FROM users WHERE id = $1) AS time_zone";

/** So many can wait at the same time. */
const MOST = 200;
/** A slip of the model, or a time that has only just passed. */
const JUST_NOW_MS = 90_000;
const LONGEST_TIMER_S = 7 * 24 * 60 * 60;
const FURTHEST_MS = 5 * 366 * 24 * 60 * 60_000;
const SNOOZE_S = 600;
/** After this, nobody wants to see any more what was missed. */
const MISSED_HOURS = 24;
/** The user may be in the middle of a conversation when it comes. Then the assistant says it a little later. */
const JUST_SHOWN_MS = 10 * 60_000;
const LATE_MS = 5 * 60_000;
/** The PC knows what is due for this long. */
const AHEAD_HOURS = 7 * 24;

/** "10 minutes", "1 hour 30 minutes", "45 seconds". */
export const lasting = (seconds: number): string => {
  const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), Math.round(seconds % 60)];
  return [hours ? count(hours, "hour") : "", minutes ? count(minutes, "minute") : "", rest ? count(rest, "second") : ""].filter(Boolean).join(" ") || "0 seconds";
};

export class Reminders {
  readonly #database: Database;
  readonly #onChange: (userId: string) => void;

  /** `onChange` hears it when the list for the PC is another one. */
  constructor(database: Database, onChange: (userId: string) => void) {
    this.#database = database;
    this.#onChange = onChange;
  }

  async act(userId: string, timeZone: string, wish: RemindersParameters, now = new Date()): Promise<ActionResult> {
    switch (wish.op) {
      case "create": return this.#create(userId, timeZone, wish, now);
      case "list": return this.#list(userId, timeZone, now);
      case "cancel": return this.#cancel(userId, timeZone, wish, now);
      case "snooze": return this.#snooze(userId, timeZone, wish, now);
    }
  }

  async #create(userId: string, timeZone: string, { text = "", when, repeat, duration }: RemindersParameters, now: Date): Promise<ActionResult> {
    const about = cut(text, 500);
    const { rowCount: waiting } = await this.#database.query("SELECT 1 FROM reminders WHERE user_id = $1 AND state = 'waiting' LIMIT $2", [userId, MOST]);
    if ((waiting ?? 0) >= MOST) return not("failed", `There are already ${MOST} reminders. Some of them have to be cancelled first.`);

    if (when === undefined) {
      if (duration === undefined) return not("failed", "Nothing was set, because the time is missing. Ask the user when.");
      if (duration > LONGEST_TIMER_S) return not("failed", "A timer can run for a week at most. Set a reminder with a date instead.");
      await this.#insert(userId, "timer", about, new Date(now.getTime() + duration * 1000), null, null);
      return done(`The timer runs for ${lasting(duration)}.`, { seconds: duration, ...(about ? { text: about } : {}) });
    }
    if (!about) return not("failed", "Nothing was set, because it is not clear what to remind the user of. Ask them.");
    let due = momentOf(when, timeZone);
    if (!due) return not("failed", `"${cut(when, 40)}" is no date with a time. Write it like 2026-12-25T16:00.`);
    if (due.getTime() - now.getTime() > FURTHEST_MS) return not("failed", "That is more than five years ahead.");
    if (repeat && due < now) due = nextAfter(when, repeat, timeZone, now)!;
    else if (due.getTime() < now.getTime() - JUST_NOW_MS) return not("failed", `Nothing was set, because that time has already passed. It is ${localOf(now, timeZone)} now.`);
    await this.#insert(userId, "reminder", about, due, repeat ?? null, repeat ? when : null);
    return done(`The reminder is set for ${spoken(due, timeZone, now)}${repeat ? `, and then ${repeat === "weekdays" ? "every weekday" : repeat}` : ""}.`, { text: about, when: localOf(due, timeZone), ...(repeat ? { repeat } : {}) });
  }

  async #insert(userId: string, kind: Row["kind"], text: string, due: Date, repeat: Repeat | null, begins: string | null): Promise<void> {
    await this.#database.query("INSERT INTO reminders (user_id, kind, text, due_at, repeat, begins) VALUES ($1, $2, $3, $4, $5, $6)", [userId, kind, text, due, repeat, begins]);
    this.#onChange(userId);
  }

  async #list(userId: string, timeZone: string, now: Date): Promise<ActionResult> {
    const all = await this.#waiting(userId);
    const [reminders, timers] = [all.filter(({ kind }) => kind === "reminder"), all.filter(({ kind }) => kind === "timer")];
    if (all.length === 0) return done("There are no reminders and no timers.", { reminders: [], timers: [] });
    const today = localOf(now, timeZone).slice(0, 10);
    const dueToday = reminders.filter(({ due_at }) => localOf(due_at, timeZone).startsWith(today)).length;
    return done(`There ${all.length === 1 ? "is" : "are"} ${[reminders.length ? count(reminders.length, "reminder") : "", timers.length ? count(timers.length, "timer") : ""].filter(Boolean).join(" and ")}, ${dueToday === 0 ? "none of the reminders" : dueToday} for today.`, {
      reminders: reminders.slice(0, 30).map(({ text, due_at, repeat }) => ({ text, when: localOf(due_at, timeZone), ...(repeat ? { repeat } : {}) })),
      timers: timers.map(({ text, due_at }) => ({ ...(text ? { text } : {}), seconds_left: Math.max(0, Math.round((due_at.getTime() - now.getTime()) / 1000)) })),
    });
  }

  async #waiting(userId: string): Promise<Row[]> {
    const { rows } = await this.#database.query<Row>(`SELECT ${COLUMNS} FROM reminders WHERE user_id = $1 AND state = 'waiting' ORDER BY due_at LIMIT $2`, [userId, MOST]);
    return rows;
  }

  /** The ones that the user means. Without any words that tell them apart, all of them. */
  #meant(asked: string, all: Row[]): Row[] {
    const kind = /\btimers?\b|टाइमर/i.test(asked) ? "timer" : /\breminders?\b|रिमाइंडर/i.test(asked) ? "reminder" : undefined;
    const some = kind ? all.filter((one) => one.kind === kind) : all;
    const rest = asked.replace(/\b(?:the|my|timers?|reminders?|wala|wali)\b|टाइमर|रिमाइंडर/gi, " ").trim();
    return rest === "" ? some : bestOf(rest, some, ({ text }) => text);
  }

  #choose(options: Row[], timeZone: string): ActionResult {
    return not("needs_choice", `${options.length} fit. Ask which one is meant.`, { options: options.slice(0, 10).map(({ kind, text, due_at }) => ({ ...(text ? { text } : { timer: true }), when: localOf(due_at, timeZone), kind })) });
  }

  async #cancel(userId: string, timeZone: string, { text = "" }: RemindersParameters, now: Date): Promise<ActionResult> {
    const all = await this.#waiting(userId);
    if (all.length === 0) return not("not_found", "There are no reminders and no timers to cancel.");
    const everything = meansAll(text);
    const meant = everything ? all : this.#meant(text, all);
    if (meant.length === 0) return not("not_found", "No reminder or timer like that is set.");
    if (meant.length > 1 && !everything) return this.#choose(meant, timeZone);
    await this.#database.query("UPDATE reminders SET state = 'cancelled' WHERE user_id = $1 AND id = ANY($2)", [userId, meant.map(({ id }) => id)]);
    this.#onChange(userId);
    const [one] = meant as [Row];
    return done(meant.length > 1 ? `All ${meant.length} reminders and timers are cancelled.` : one.kind === "timer" ? "The timer is cancelled." : `The reminder "${cut(one.text, 80)}" for ${spoken(one.due_at, timeZone, now)} is cancelled.`);
  }

  async #snooze(userId: string, timeZone: string, { text = "", duration = SNOOZE_S }: RemindersParameters, now: Date): Promise<ActionResult> {
    // Mostly it is the one that has just come, and otherwise the next one.
    const { rows: recent } = await this.#database.query<Row>(
      `SELECT ${COLUMNS} FROM reminders WHERE user_id = $1 AND (state = 'waiting' OR (state = 'done' AND shown_at > now() - interval '1 day')) ORDER BY (shown_at > now() - interval '1 hour') DESC NULLS LAST, shown_at DESC NULLS LAST, due_at LIMIT 50`, [userId]);
    const meant = text ? this.#meant(text, recent) : recent.slice(0, 1);
    if (meant.length === 0) return not("not_found", "There is no reminder like that to put off.");
    if (text && meant.length > 1) return this.#choose(meant, timeZone);
    const [one] = meant as [Row];
    const due = new Date(now.getTime() + Math.min(duration, LONGEST_TIMER_S) * 1000);
    await this.#database.query("UPDATE reminders SET state = 'waiting', due_at = $3 WHERE user_id = $1 AND id = $2", [userId, one.id, due]);
    this.#onChange(userId);
    return done(`It comes again ${spoken(due, timeZone, now)}.`, { ...(one.text ? { text: one.text } : {}), when: localOf(due, timeZone) });
  }

  /** What is still to come today, for the first greeting of the day (7.4). */
  async today(userId: string, timeZone: string, now = new Date()): Promise<string[]> {
    const day = localOf(now, timeZone).slice(0, 10);
    const all = (await this.#waiting(userId)).filter(({ kind, due_at }) => kind === "reminder" && due_at > now && localOf(due_at, timeZone).startsWith(day));
    return all.slice(0, 3).map(({ text, due_at }) => `A reminder that the user has set, ${spoken(due_at, timeZone, now)}: "${cut(text, 100).replaceAll('"', "'")}".`);
  }

  /** What the PC has to know: everything that is due in the next days, and what was missed since yesterday. */
  async upcoming(userId: string): Promise<UpcomingReminder[]> {
    await this.#catchUp(userId);
    const { rows } = await this.#database.query<Row & { in_seconds: number }>(
      `SELECT ${COLUMNS}, round(extract(epoch FROM due_at - now()))::int AS in_seconds FROM reminders WHERE user_id = $1 AND state = 'waiting' AND due_at < now() + make_interval(hours => $2) ORDER BY due_at LIMIT $3`, [userId, AHEAD_HOURS, MOST]);
    return rows.map(({ id, kind, text, due_at, in_seconds }) => ({ reminder_id: id, kind, text, due_at: due_at.toISOString(), in_seconds }));
  }

  /** What nobody has seen for a day is over. A repeated one goes on with its next time. */
  async #catchUp(userId: string): Promise<void> {
    const { rows } = await this.#database.query<Row & { time_zone: string }>(`SELECT ${COLUMNS}, ${ZONE} FROM reminders WHERE user_id = $1 AND state = 'waiting' AND due_at < now() - make_interval(hours => $2)`, [userId, MISSED_HOURS]);
    for (const row of rows) await this.#over(userId, row, row.time_zone);
  }

  async #over(userId: string, { id, repeat, begins }: Row, timeZone: string): Promise<void> {
    const next = repeat && begins ? nextAfter(begins, repeat, timeZone, new Date()) : undefined;
    await (next ? this.#database.query("UPDATE reminders SET due_at = $3 WHERE user_id = $1 AND id = $2", [userId, id, next]) : this.#database.query("UPDATE reminders SET state = 'done' WHERE user_id = $1 AND id = $2", [userId, id]));
  }

  async #one(userId: string, id: string): Promise<(Row & { time_zone: string }) | undefined> {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return undefined;
    const { rows } = await this.#database.query<Row & { time_zone: string }>(`SELECT ${COLUMNS}, ${ZONE} FROM reminders WHERE user_id = $1 AND id = $2`, [userId, id]);
    return rows[0];
  }

  /** The PC has shown it. `dueAt` says which time, because a repeated one can have moved on already. */
  async shown(userId: string, id: string, dueAt: string): Promise<void> {
    const row = await this.#one(userId, id);
    if (row?.state !== "waiting" || Math.abs(row.due_at.getTime() - Date.parse(dueAt)) > 1_000) return;
    await this.#database.query("UPDATE reminders SET shown_at = now(), shown_for = due_at WHERE user_id = $1 AND id = $2", [userId, id]);
    await this.#over(userId, row, row.time_zone);
    if (row.repeat) this.#onChange(userId);
  }

  /** A click on a button of the notification. */
  async answer(userId: string, id: string, answer: "done" | "snooze", minutes = SNOOZE_S / 60): Promise<void> {
    const row = await this.#one(userId, id);
    if (!row || row.state === "cancelled" || answer === "done") return;
    await this.#database.query("UPDATE reminders SET state = 'waiting', due_at = now() + make_interval(mins => $3) WHERE user_id = $1 AND id = $2", [userId, id, minutes]);
    this.#onChange(userId);
  }

  /** For the assistant, which says it aloud: what the PC has just shown, and nothing else. `late` if the PC was off at its time. */
  async justShown(userId: string, id: string): Promise<{ kind: Row["kind"]; text: string; for: Date; late: boolean } | undefined> {
    const row = await this.#one(userId, id);
    if (!row?.shown_at || !row.shown_for || Date.now() - row.shown_at.getTime() > JUST_SHOWN_MS) return undefined;
    return { kind: row.kind, text: row.text, for: row.shown_for, late: row.shown_at.getTime() - row.shown_for.getTime() > LATE_MS };
  }
}
