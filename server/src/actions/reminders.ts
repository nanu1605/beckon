import type { ActionResult, UpcomingReminder } from "../../../shared/generated/typescript/protocol.ts";
import type { RemindersParameters } from "../../../shared/generated/typescript/actions.ts";
import type { Database } from "../db/database.ts";
import { find, type Found, meansAll, tellingWords } from "./match.ts";
import { again, count, cut, done, not, telling } from "./results.ts";
import { localOf, momentOf, nextAfter, type Repeat, secondsIn, spoken, withoutTimes } from "./when.ts";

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
  created_at: Date;
}
const COLUMNS = "id, kind, text, due_at, repeat, to_char(begins, 'YYYY-MM-DD\"T\"HH24:MI') AS begins, state, shown_at, shown_for, created_at";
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
/** So exactly the server knows when something was put off on a PC, whose clock can show another time. */
const PUT_OFF_MS = 5_000;
/** "Put it off" means the one that has come this lately. */
const LATELY_MS = 60 * 60_000;
/** The PC knows what is due for this long. */
const AHEAD_HOURS = 7 * 24;
/** So many are named when the user has to choose. */
const MOST_NAMED = 10;

const TIMER = /(?<![\p{L}\p{M}])(?:timers?|taimar|tymer|टाइमर|टाइमरों|टायमर)(?![\p{L}\p{M}])/giu;
const REMINDER = /(?<![\p{L}\p{M}])(?:reminders?|alarms?|alerts?|रिमाइंडर|रिमाइंडरों|रिमाइन्डर|अलार्म)(?![\p{L}\p{M}])/giu;
/** "The first one" and "the next one" name none. The user has to be asked, unless there is only one. */
const PLACE = /(?<![\p{L}\p{M}])(?:first|second|third|next|last|latest|other|old|new|running|current|only|single|pehla|pehli|doosra|doosri|agla|agli|aakhri|today's|tomorrow's|today|tomorrow|tonight|tonight's|aaj|kal|पहला|पहली|दूसरा|दूसरी|अगला|अगली|आख़िरी|आखिरी|आज|कल)(?![\p{L}\p{M}])/giu;
/** The day can stand in the words alone: "all reminders for today". Nobody cancels what was yesterday, so "kal" is tomorrow. */
const DAYS: [RegExp, number][] = [[/(?<![\p{L}\p{M}])(?:today|today's|tonight|tonight's|aaj|आज)(?![\p{L}\p{M}])/iu, 0], [/(?<![\p{L}\p{M}])(?:tomorrow|tomorrow's|kal|कल)(?![\p{L}\p{M}])/iu, 1]];
const OF = /(?<![\p{L}\p{M}])(?:for|on|of|ke|ka|ki|के|का|की)(?![\p{L}\p{M}])/giu;
/** "Today's reminders" are all of that day, and "today's reminder" is one. */
const SEVERAL = /(?<![\p{L}\p{M}])(?:timers|reminders|alarms|alerts|टाइमरों|रिमाइंडरों)(?![\p{L}\p{M}])/iu;
const ALARM = /(?<![\p{L}\p{M}])(?:alarms?|अलार्म)(?![\p{L}\p{M}])/iu;
/** What an alarm is for. Here it is a reminder like the others, but whoever cancels all alarms does not mean the rent. */
const WAKES = /(?<![\p{L}\p{M}])(?:alarm|wak\p{L}*|get up|utha\p{L}*|uth ja\p{L}*|jaga\p{L}*|अलार्म|उठ[\p{L}\p{M}]*|जगा[\p{L}\p{M}]*)(?![\p{L}\p{M}])/iu;
const AND = /(?<![\p{L}\p{M}])(?:and|or|aur|और)(?![\p{L}\p{M}])/giu;
/** Short enough for a model, and one of four thousand million. */
const REFERENCE = /\br_([0-9a-f]{8})\b/;
const referenceOf = ({ id }: Pick<Row, "id">): string => `r_${id.slice(0, 8)}`;
/** What it was set for. A timer that was put off since has another end. */
const secondsOf = ({ due_at, created_at }: Row): number => Math.round((due_at.getTime() - created_at.getTime()) / 1000);
const isAbout = (seconds: number, wanted: number): boolean => Math.abs(seconds - wanted) <= Math.max(2, wanted * 0.02);

const EVERY: Record<Repeat, string> = { daily: "daily", weekdays: "every weekday", weekly: "weekly", monthly: "monthly", yearly: "yearly" };
/** Keeps those that also fit in this. If none does, they only come near, and before them those that fit nearly. */
const narrow = ({ sure, near }: Found<Row>, fits: (one: Row) => boolean, nearly: (one: Row) => boolean = () => false): Found<Row> => {
  const all = [...sure, ...near];
  if (sure.some(fits)) return { sure: sure.filter(fits), near: [] };
  const close = all.filter((one) => fits(one) || nearly(one));
  return { sure: [], near: close.length > 0 ? close : all };
};
/** One of them for the model. */
const named = (one: Row, timeZone: string, now: Date): Record<string, unknown> => ({
  ref: referenceOf(one), kind: one.kind, ...(one.text ? { text: one.text } : {}), when: localOf(one.due_at, timeZone), ...(one.repeat ? { repeat: one.repeat } : {}),
  ...(one.kind === "timer" ? { set_for: lasting(secondsOf(one)), seconds_left: Math.max(0, Math.round((one.due_at.getTime() - now.getTime()) / 1000)) } : {}),
});
const called = (one: Row, timeZone: string, now: Date): string => (one.kind === "timer" ? `the timer${one.text ? ` "${cut(one.text, 80)}"` : ""} that was set for ${lasting(secondsOf(one))}` : `the reminder "${cut(one.text, 80)}" ${spoken(one.due_at, timeZone, now)}`);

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
      if (duration === undefined) return not("needs_choice", "Nothing was set yet, because the time is missing. Ask the user when.");
      if (duration > LONGEST_TIMER_S) return not("failed", "A timer can run for a week at most. Set a reminder with a date instead.");
      const ref = await this.#insert(userId, "timer", about, new Date(now.getTime() + duration * 1000), null, null);
      return done(`The timer runs for ${lasting(duration)}.`, { ref, seconds: duration, ...(about ? { text: about } : {}) });
    }
    if (!about) return not("needs_choice", "Nothing was set yet, because it is not clear what to remind the user of. Ask them.");
    let due = momentOf(when, timeZone);
    if (!due) return again(`"${cut(when, 40)}" is no date with a time. Write it like 2026-12-25T16:00.`);
    if (due.getTime() - now.getTime() > FURTHEST_MS) return not("failed", "That is more than five years ahead.");
    // "Every weekday", said on a Friday evening, begins on Monday.
    if (repeat) due = nextAfter(when, repeat, timeZone, new Date(Math.max(now.getTime(), due.getTime() - 1)))!;
    else if (due.getTime() < now.getTime() - JUST_NOW_MS) return again(`Nothing was set, because that time has already passed. It is ${localOf(now, timeZone)} now.`);
    const ref = await this.#insert(userId, "reminder", about, due, repeat ?? null, repeat ? when : null);
    return done(`The reminder is set for ${spoken(due, timeZone, now)}${repeat ? `, and then ${EVERY[repeat]}` : ""}.`, { ref, text: about, when: localOf(due, timeZone), ...(repeat ? { repeat } : {}) });
  }

  /** Returns its reference. */
  async #insert(userId: string, kind: Row["kind"], text: string, due: Date, repeat: Repeat | null, begins: string | null): Promise<string> {
    const { rows } = await this.#database.query<{ id: string }>("INSERT INTO reminders (user_id, kind, text, due_at, repeat, begins) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [userId, kind, text, due, repeat, begins]);
    this.#onChange(userId);
    return referenceOf(rows[0]!);
  }

  async #list(userId: string, timeZone: string, now: Date): Promise<ActionResult> {
    const all = await this.#waiting(userId);
    const [reminders, timers] = [all.filter(({ kind }) => kind === "reminder"), all.filter(({ kind }) => kind === "timer")];
    if (all.length === 0) return done("There are no reminders and no timers.", { reminders: [], timers: [] });
    const today = localOf(now, timeZone).slice(0, 10);
    const dueToday = reminders.filter(({ due_at }) => localOf(due_at, timeZone).startsWith(today)).length;
    return done(`There ${all.length === 1 ? "is" : "are"} ${[reminders.length ? count(reminders.length, "reminder") : "", timers.length ? count(timers.length, "timer") : ""].filter(Boolean).join(" and ")}, ${dueToday === 0 ? "none of the reminders" : dueToday} for today.`, {
      reminders: reminders.slice(0, 30).map((one) => named(one, timeZone, now)),
      timers: timers.map((one) => named(one, timeZone, now)),
    });
  }

  async #waiting(userId: string): Promise<Row[]> {
    const { rows } = await this.#database.query<Row>(`SELECT ${COLUMNS} FROM reminders WHERE user_id = $1 AND state = 'waiting' ORDER BY due_at LIMIT $2`, [userId, MOST]);
    return rows;
  }

  /**
   * The ones that the user means, by a reference from a result or in their own words: "the bank reminder", "the ten-minute timer", "das minute
   * wala timer". Without any words that tell them apart, all of that kind. `when` and `duration` are those of the one that is looked for.
   */
  #meant({ text = "", when, duration }: Pick<RemindersParameters, "text" | "when" | "duration">, all: Row[], timeZone: string): Found<Row> & { kind: Row["kind"] | undefined; everything: boolean } {
    const reference = REFERENCE.exec(text)?.[1];
    if (reference) return { sure: all.filter(({ id }) => id.startsWith(reference)), near: [], kind: undefined, everything: false };
    const seconds = secondsIn(text) ?? duration;
    const [isTimer, isReminder] = [text.search(TIMER) >= 0, text.search(REMINDER) >= 0];
    // "All timers and reminders" names no kind.
    const kind = isTimer && isReminder ? undefined : isTimer ? "timer" as const : isReminder ? "reminder" as const : seconds !== undefined && when === undefined ? "timer" as const : undefined;
    const some = kind ? all.filter((one) => one.kind === kind) : all;
    const rest = withoutTimes(text).replace(TIMER, " ").replace(REMINDER, " ").replace(PLACE, " ");
    const plain = (isTimer && isReminder ? rest.replace(AND, " ") : rest).replace(OF, " ");
    const everything = meansAll(plain) || (when !== undefined && SEVERAL.test(text) && tellingWords(plain).length === 0);
    let found: Found<Row> = everything || tellingWords(rest).length === 0 ? { sure: some, near: [] } : find(rest, some, (one) => one.text);
    // A timer that has no name cannot have another one. So with only one of them, it is meant.
    const nameless = some.filter((one) => one.kind === "timer" && !one.text);
    if (found.sure.length === 0 && found.near.length === 0 && kind === "timer") found = nameless.length === 1 && some.length === 1 ? { sure: nameless, near: [] } : { sure: [], near: some };
    if (seconds !== undefined) found = narrow(found, (one) => one.kind === "timer" && isAbout(secondsOf(one), seconds));
    const at = when === undefined ? undefined : momentOf(when, timeZone);
    if (at) {
      const [day, time] = localOf(at, timeZone).split("T") as [string, string];
      const localParts = (one: Row): [string, string] => localOf(one.due_at, timeZone).split("T") as [string, string];
      // At midnight, only the day is meant.
      found = narrow(found, (one) => { const [d, t] = localParts(one); return d === day && (t === time || time === "00:00"); }, (one) => localParts(one)[1] === time);
    }
    return { ...found, kind, everything };
  }

  /** Which one is meant is not clear, or only something else comes near. */
  #choose(options: Row[], timeZone: string, now: Date, near = false): ActionResult {
    const [one] = options;
    const what = options.length === 1 ? `Only this one comes near: ${called(one!, timeZone, now)}. Nothing was changed. Ask whether it is meant.` : `${options.length} ${near ? "come near" : "fit"}. Nothing was changed. Ask which one is meant.`;
    return not("needs_choice", what, { options: options.slice(0, MOST_NAMED).map((one) => named(one, timeZone, now)) });
  }

  #none(all: Row[], timeZone: string, now: Date): ActionResult {
    return not("not_found", all.length === 0 ? "There are no reminders and no timers." : "No reminder or timer like that is set.", all.length === 0 ? {} : { there_are: all.slice(0, MOST_NAMED).map((one) => named(one, timeZone, now)) });
  }

  async #cancel(userId: string, timeZone: string, { text = "", when: said, ...rest }: RemindersParameters, now: Date): Promise<ActionResult> {
    const inDays = said === undefined && !REFERENCE.test(text) ? DAYS.find(([word]) => word.test(text))?.[1] : undefined;
    const when = inDays === undefined ? said : `${localOf(new Date(now.getTime() + inDays * 86_400_000), timeZone).slice(0, 10)}T00:00`;
    const wish = { ...rest, text, ...(when === undefined ? {} : { when }) };
    const all = await this.#waiting(userId);
    if (all.length === 0) return this.#none(all, timeZone, now);
    const { sure, near, kind, everything } = this.#meant(wish, all, timeZone);
    if (sure.length === 0) return near.length > 0 ? this.#choose(near, timeZone, now, true) : this.#none(all, timeZone, now);
    if (sure.length > 1 && !everything) return this.#choose(sure, timeZone, now);
    if (everything && ALARM.test(text) && !sure.every(({ text }) => WAKES.test(text))) return this.#choose(sure, timeZone, now);
    // "Cancel today's tablets reminder", and "cancel everything for today", do not mean those of tomorrow.
    const often = sure.filter((one): one is Row & { repeat: Repeat; begins: string } => one.repeat !== null && one.begins !== null);
    const leftOut = when === undefined ? [] : often.map((one) => ({ ...one, next: nextAfter(one.begins, one.repeat, timeZone, one.due_at)! }));
    const gone = sure.filter(({ id }) => !leftOut.some((one) => one.id === id));
    for (const { id, next } of leftOut) await this.#database.query("UPDATE reminders SET due_at = $3 WHERE user_id = $1 AND id = $2", [userId, id, next]);
    if (gone.length > 0) await this.#database.query("UPDATE reminders SET state = 'cancelled' WHERE user_id = $1 AND id = ANY($2)", [userId, gone.map(({ id }) => id)]);
    this.#onChange(userId);
    const [one] = sure as [Row];
    if (sure.length > 1) {
      const names = (all: Row[]): string => `${all.slice(0, MOST_NAMED).map(({ text }) => `"${cut(text, 60)}"`).join(", ")}${all.length > MOST_NAMED ? " and others" : ""}`;
      if (leftOut.length > 0) return telling(done(`${gone.length > 0 ? `${count(gone.length, "reminder")} ${gone.length === 1 ? "is" : "are"} cancelled. ` : ""}Of those that come again and again, only this one time is left out: ${names(leftOut)}.`));
      const all = `All ${sure.length} ${kind === "timer" ? "timers" : kind === "reminder" ? "reminders" : "reminders and timers"} are cancelled`;
      return often.length > 0 ? telling(done(`${all} for good, also what came again and again: ${names(often)}.`)) : done(`${all}.`);
    }
    if (leftOut[0]) return telling(done(`Only the one for ${spoken(one.due_at, timeZone, now)} is left out. "${cut(one.text, 80)}" comes again ${spoken(leftOut[0].next, timeZone, now)}, and then ${EVERY[leftOut[0].repeat]}.`, { ref: referenceOf(one) }));
    if (one.kind === "timer") return done(`The timer${one.text ? ` "${cut(one.text, 80)}"` : ""} is cancelled.`);
    if (one.repeat) return telling(done(`The reminder "${cut(one.text, 80)}" is cancelled for good. It came ${EVERY[one.repeat]}.`));
    return done(`The reminder "${cut(one.text, 80)}" for ${spoken(one.due_at, timeZone, now)} is cancelled.`);
  }

  /** Mostly it is the one that has just come. One that is still to come is put off from its own time on, and with `when` to this time. */
  async #snooze(userId: string, timeZone: string, { text = "", duration = SNOOZE_S, when }: RemindersParameters, now: Date): Promise<ActionResult> {
    const { rows: recent } = await this.#database.query<Row>(
      `SELECT ${COLUMNS} FROM reminders WHERE user_id = $1 AND (state = 'waiting' OR (state = 'done' AND shown_at > now() - interval '1 day')) ORDER BY shown_at DESC NULLS LAST, due_at LIMIT 50`, [userId]);
    const lately = (one: Row): boolean => one.shown_at !== null && now.getTime() - one.shown_at.getTime() < LATELY_MS;
    const { sure, near } = text ? this.#meant({ text }, recent, timeZone) : { sure: recent.filter(lately).slice(0, 1), near: recent.filter(({ state }) => state === "waiting").slice(0, 1) };
    // Of several that fit, the one that has just come is meant.
    const justCome = sure.filter(lately);
    const meant = sure.length > 1 && justCome.length === 1 ? justCome : sure;
    if (meant.length === 0) return near.length > 0 ? this.#choose(near, timeZone, now, true) : not("not_found", "There is no reminder like that to put off.");
    if (meant.length > 1) return this.#choose(meant, timeZone, now);
    const [one] = meant as [Row];
    const at = when === undefined ? undefined : momentOf(when, timeZone);
    if (when !== undefined && (!at || at < now)) return again(at ? `Nothing was changed, because that time has already passed. It is ${localOf(now, timeZone)} now.` : `"${cut(when, 40)}" is no date with a time. Write it like 2026-12-25T16:00.`);
    const isAhead = one.state === "waiting" && one.due_at > now && !lately(one);
    const due = at ?? new Date((isAhead ? one.due_at : now).getTime() + Math.min(duration, LONGEST_TIMER_S) * 1000);
    await this.#database.query("UPDATE reminders SET state = 'waiting', due_at = $3 WHERE user_id = $1 AND id = $2", [userId, one.id, due]);
    this.#onChange(userId);
    const said = done(`${one.text ? `"${cut(one.text, 80)}"` : "It"} comes ${isAhead ? "" : "again "}${spoken(due, timeZone, now)}${isAhead ? ` now, and no longer ${spoken(one.due_at, timeZone, now)}` : ""}.`, { ref: referenceOf(one), when: localOf(due, timeZone) });
    return isAhead ? telling(said) : said;
  }

  /** The user's clock shows another time now, so "every day at nine" is another moment. What comes once keeps the moment that it was set for. */
  async moved(userId: string, timeZone: string, now = new Date()): Promise<void> {
    for (const { id, repeat, begins, due_at } of await this.#waiting(userId)) {
      if (repeat && begins && due_at > now) await this.#database.query("UPDATE reminders SET due_at = $3 WHERE user_id = $1 AND id = $2", [userId, id, nextAfter(begins, repeat, timeZone, now)]);
    }
    this.#onChange(userId);
  }

  /** What is still to come today, for the first greeting of the day (7.4). */
  async today(userId: string, timeZone: string, now = new Date()): Promise<string[]> {
    const day = localOf(now, timeZone).slice(0, 10);
    const all = (await this.#waiting(userId)).filter(({ kind, due_at }) => kind === "reminder" && due_at > now && localOf(due_at, timeZone).startsWith(day));
    return all.slice(0, 3).map(({ text, due_at }) => `A reminder that the user has set, ${spoken(due_at, timeZone, now)}: "${cut(text, 100).replaceAll('"', "'")}".`);
  }

  /** What the PC has to know: everything that is due in the next days, with each time of a repeated one, and what was missed since yesterday. */
  async upcoming(userId: string): Promise<UpcomingReminder[]> {
    await this.#catchUp(userId);
    const { rows } = await this.#database.query<Row & { time_zone: string; now: Date }>(
      `SELECT ${COLUMNS}, ${ZONE}, now() AS now FROM reminders WHERE user_id = $1 AND state = 'waiting' AND due_at < now() + make_interval(hours => $2) ORDER BY due_at LIMIT $3`, [userId, AHEAD_HOURS, MOST]);
    // Without a connection, one that comes every day has to come on each of them.
    const all = rows.flatMap((row) => {
      const [until, times] = [row.now.getTime() + AHEAD_HOURS * 3_600_000, [row.due_at]];
      for (let next: Date | undefined = row.due_at; row.repeat && row.begins; times.push(next)) {
        next = nextAfter(row.begins, row.repeat, row.time_zone, next);
        if (!next || next.getTime() > until) break;
      }
      return times.map((due) => ({ row, due }));
    });
    return all.sort((a, b) => a.due.getTime() - b.due.getTime()).slice(0, MOST)
      .map(({ row: { id, kind, text, now }, due }) => ({ reminder_id: id, kind, text, due_at: due.toISOString(), in_seconds: Math.round((due.getTime() - now.getTime()) / 1000) }));
  }

  /** What nobody has seen for a day is over. A repeated one goes on with the next time after that, which can have been missed as well. */
  async #catchUp(userId: string): Promise<void> {
    const { rows } = await this.#database.query<Row & { time_zone: string }>(`SELECT ${COLUMNS}, ${ZONE} FROM reminders WHERE user_id = $1 AND state = 'waiting' AND due_at < now() - make_interval(hours => $2)`, [userId, MISSED_HOURS]);
    for (const row of rows) await this.#over(userId, row, row.time_zone, new Date(Date.now() - MISSED_HOURS * 3_600_000));
  }

  async #over(userId: string, { id, repeat, begins }: Row, timeZone: string, from = new Date()): Promise<void> {
    const next = repeat && begins ? nextAfter(begins, repeat, timeZone, from) : undefined;
    await (next ? this.#database.query("UPDATE reminders SET due_at = $3 WHERE user_id = $1 AND id = $2", [userId, id, next]) : this.#database.query("UPDATE reminders SET state = 'done' WHERE user_id = $1 AND id = $2", [userId, id]));
  }

  async #one(userId: string, id: string): Promise<(Row & { time_zone: string }) | undefined> {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return undefined;
    const { rows } = await this.#database.query<Row & { time_zone: string }>(`SELECT ${COLUMNS}, ${ZONE} FROM reminders WHERE user_id = $1 AND id = $2`, [userId, id]);
    return rows[0];
  }

  /**
   * The PC has shown it. `dueAt` says which time, because a repeated one can have moved on already, or the PC was off at the times before. If
   * it was put off there, this time comes from the clock of the PC, which is `behindMs` behind.
   */
  async shown(userId: string, id: string, dueAt: string, behindMs = 0): Promise<void> {
    const row = await this.#one(userId, id);
    const said = Date.parse(dueAt);
    if (row?.state !== "waiting" || Number.isNaN(said)) return;
    const [due, { repeat, begins }] = [row.due_at.getTime(), row];
    const isIt = Math.abs(due - said) <= 1_000 || (row.shown_at !== null && Math.abs(due - said - behindMs) <= PUT_OFF_MS);
    const isAnother = (): boolean => repeat !== null && begins !== null && said <= Date.now() + PUT_OFF_MS && Math.abs((nextAfter(begins, repeat, row.time_zone, new Date(said - 1_000))?.getTime() ?? 0) - said) <= 1_000;
    if (!isIt && !isAnother()) return;
    await this.#database.query("UPDATE reminders SET shown_at = now(), shown_for = $3 WHERE user_id = $1 AND id = $2", [userId, id, isIt ? row.due_at : new Date(said)]);
    await this.#over(userId, row, row.time_zone);
    if (row.repeat) this.#onChange(userId);
  }

  /** A click on a button of the notification, `at` this moment. Without a connection, the server hears of it much later, and it may have come again by then. */
  async answer(userId: string, id: string, answer: "done" | "snooze", minutes = SNOOZE_S / 60, at = new Date()): Promise<void> {
    const row = await this.#one(userId, id);
    if (!row || row.state === "cancelled" || answer === "done") return;
    await this.#database.query("UPDATE reminders SET state = 'waiting', due_at = $3 WHERE user_id = $1 AND id = $2", [userId, id, new Date(at.getTime() + minutes * 60_000)]);
    this.#onChange(userId);
  }

  /** For the assistant, which says it aloud: what the PC has just shown, and nothing else. `late` if the PC was off at its time. */
  async justShown(userId: string, id: string): Promise<{ kind: Row["kind"]; text: string; for: Date; late: boolean } | undefined> {
    const row = await this.#one(userId, id);
    if (!row?.shown_at || !row.shown_for || Date.now() - row.shown_at.getTime() > JUST_SHOWN_MS) return undefined;
    return { kind: row.kind, text: row.text, for: row.shown_for, late: row.shown_at.getTime() - row.shown_for.getTime() > LATE_MS };
  }
}
