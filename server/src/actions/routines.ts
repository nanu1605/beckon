import type { RoutinesParameters } from "../../../shared/generated/typescript/actions.ts";
import type { ActionResult, Routine as OnThePage, WriteRoutine } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import { Problem } from "../lib/problem.ts";
import { type Action, actionOf, wrongWith } from "./catalogue.ts";
import { find } from "./match.ts";
import { asRead, inRoman, inTurns, type Reader, typed } from "./reader.ts";
import { again, count, cut, done, not } from "./results.ts";
import { localOf, nextRun, readSchedule, type Schedule, scheduleInWords, spoken } from "./when.ts";

/** Named sets of actions, which run when the user asks for them or at a set time (10.3, action 32). */

export interface Step { action: string; parameters: Record<string, unknown> }
export interface Routine {
  id: string;
  user_id: string;
  name: string;
  phrases: string[];
  steps: Step[];
  schedule: string | null;
  next_run: Date | null;
}
const COLUMNS = "id, user_id, name, phrases, steps, schedule, next_run";

/** "Start the game" does not mean "Start my work day". */
const TO_RUN = ["start", "run", "begin", "launch", "do", "play", "shuru", "chalu", "chala", "chalao", "karo", "kar"];

const MOST = 50;
const MOST_STEPS = 20;
/** So many are run in one go, of all users. The next go follows at once. */
const AT_ONCE = 200;
const LONGEST_NAME = 80;
const LONGEST_PHRASE = 120;
/** So many letters, and no more, can stand in all its actions together. A longer text belongs into a file, and every page with routines has to show all of it. */
const MOST_LETTERS = 4_000;
const MOST_PHRASES = 10;

/**
 * Nobody may be there when a routine runs at a set time. So it holds only everyday actions (10.4, rule 5), and none that looks at the
 * screen, reads the clipboard or a file, or types.
 */
const NOT_BY_ITSELF = new Set(["system.screenshot", "screen.explain", "clipboard", "files.read", "type_text"]);

/** A step as it is kept, or what is wrong with it. */
const stepOf = (name: string, parameters: unknown): Step | string => {
  const action = actionOf(name.replaceAll(".", "_"));
  if (!action) return `there is no action "${cut(name, 40)}"`;
  if (action.id === "routines") return "a routine cannot run another one";
  if (action.id === "start_task" || action.id === "task.control") return "a routine cannot begin or change a longer task";
  if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters)) return `the parameters of ${action.id} are no JSON object`;
  const wrong = wrongWith(action, parameters as Record<string, unknown>);
  return wrong ? `${action.id}: ${wrong}` : { action: action.id, parameters: parameters as Record<string, unknown> };
};
/** The model writes the parameters as a text. */
const readStep = (step: { action: string; parameters?: string }): Step | string => {
  let parameters: unknown;
  try { parameters = step.parameters?.trim() ? JSON.parse(step.parameters) : {}; } catch { parameters = undefined; }
  return stepOf(step.action, parameters);
};
const mayRunByItself = ({ action }: Step): boolean => (actionOf(action.replaceAll(".", "_")) as Action).tier === "everyday" && !NOT_BY_ITSELF.has(action);

/** When it runs by itself, and when next, or why it can't. It counts for what is said and for what is made on the page. */
const planFor = (schedule: string | null, steps: Step[], timeZone: string, now: Date): { plan?: Schedule; next?: Date } | "no_time" | "time_passed" | "not_by_itself" => {
  if (schedule === null) return {};
  const plan = readSchedule(schedule);
  if (!plan) return "no_time";
  const next = nextRun(plan, timeZone, now);
  if (!next) return "time_passed";
  return steps.every(mayRunByItself) ? { plan, next } : "not_by_itself";
};

/** Every text in the parameters of an action, wherever it stands. */
const mapTexts = (value: unknown, change: (text: string) => string): unknown =>
  typeof value === "string" ? change(value) : Array.isArray(value) ? value.map((one) => mapTexts(one, change)) : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([name, one]) => [name, mapTexts(one, change)])) : value;
const mapStep = ({ action, parameters }: Step, change: (text: string) => string): Step => ({ action, parameters: mapTexts(parameters, change) as Record<string, unknown> });
/** The database takes no zero byte and no half of a letter in these. */
const canBeKept = (step: Step): boolean => { let good = true; mapStep(step, (text) => { good &&= !text.includes("\0") && text.isWellFormed(); return text; }); return good; };

/** With the names of the parameters, because a list of a thousand empty texts is long as well. One from before this limit may stay as long as it is. */
const isTooLong = (steps: Step[], old: Step[] = []): boolean => JSON.stringify(steps).length > Math.max(MOST_LETTERS, JSON.stringify(old).length);

/** Whether the routine is there for one time only, and then gone. */
export const isOnce = (schedule: string | null | undefined): boolean => { const plan = schedule ? readSchedule(schedule) : undefined; return plan !== undefined && "once" in plan; };

/** What has happened to the routines of a user: somebody has changed one, or one has run at its time, and is gone if that was the only one. */
export type RoutineChange = "changed" | "ran" | "gone";

export class Routines {
  readonly #database: Database;
  readonly #onChange: (userId: string, what: RoutineChange) => void;

  /** `onChange` hears it when something is not as it was. After "changed", another one can be the next. */
  constructor(database: Database, onChange: (userId: string, what: RoutineChange) => void) {
    this.#database = database;
    this.#onChange = onChange;
  }

  /** Everything but running one. */
  async act(userId: string, timeZone: string, wish: RoutinesParameters, now = new Date()): Promise<ActionResult> {
    switch (wish.op) {
      case "create": case "update": return this.#write(userId, timeZone, wish, now);
      case "list": return this.#list(userId, timeZone);
      case "delete": return this.#delete(userId, wish);
      case "run": return not("failed", "It was not run.");
    }
  }

  async all(userId: string): Promise<Routine[]> {
    const { rows } = await this.#database.query<Routine>(`SELECT ${COLUMNS} FROM routines WHERE user_id = $1 ORDER BY name LIMIT $2`, [userId, MOST]);
    return rows;
  }

  /** The routine that the user means by its name or by one of its phrases, or why there is none. */
  async find(userId: string, asked: string): Promise<Routine | ActionResult> {
    const all = await this.all(userId);
    const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
    const same = all.filter(({ name, phrases }) => [name, ...phrases].some((text) => plain(text) === plain(asked)));
    const { sure, near } = same.length > 0 ? { sure: same, near: [] } : find(asked, all, ({ name, phrases }) => [name, ...phrases].join(" "), TO_RUN);
    const options = { options: [...sure, ...near].map(({ name }) => name) };
    if (sure.length === 1) return sure[0]!;
    if (sure.length > 1) return not("needs_choice", `${sure.length} routines fit. Ask which one is meant.`, options);
    if (near.length > 0) return not("needs_choice", `There is no routine like that, and ${near.length === 1 ? "only this one comes" : "these come"} near. Nothing was done. Ask whether ${near.length === 1 ? "it" : "one of them"} is meant.`, options);
    return not("not_found", all.length === 0 ? "There are no routines yet." : "There is no routine like that.", all.length === 0 ? {} : { routines: all.map(({ name }) => name) });
  }

  async #write(userId: string, timeZone: string, { op, name = "", phrases, schedule, steps }: RoutinesParameters, now: Date): Promise<ActionResult> {
    let old: Routine | undefined;
    if (op === "update") {
      const found = await this.find(userId, name);
      if ("ok" in found) return found;
      old = found;
    }
    const read = steps?.map(readStep) ?? old?.steps ?? [];
    const wrong = read.filter((step) => typeof step === "string");
    if (wrong.length > 0) return again(`Nothing was saved. ${wrong.slice(0, 3).join("; ")}.`);
    const good = read as Step[];
    if (good.length === 0) return not("needs_choice", "Nothing was saved yet, because a routine needs at least one action. Ask the user what it is to do.");
    if (good.length > MOST_STEPS) return not("failed", `Nothing was saved, because a routine has at most ${MOST_STEPS} actions.`);
    if (isTooLong(good, old?.steps)) return not("not_supported", "Nothing was saved, because the texts in it are too long for a routine. Offer to put the long text into a document, and to let the routine open that.");

    const when = schedule === undefined ? (old?.schedule ?? null) : schedule.trim() === "" ? null : schedule.trim();
    const planned = planFor(when, good, timeZone, now);
    if (planned === "no_time") return again(`Nothing was saved, because "${cut(when!, 40)}" is no time that a routine can have. Write "daily 09:00", "weekdays 09:00", "mon,thu 18:30", or once like 2026-12-25T16:00.`);
    if (planned === "time_passed") return again(`Nothing was saved, because that time has already passed. It is ${localOf(now, timeZone)} now.`);
    if (planned === "not_by_itself") return not("not_supported", "Nothing was saved. At a set time, only everyday actions can run: none that needs an approval, looks at the screen, reads a file or the clipboard, or types.");
    const { plan, next } = planned;

    const called = cut(op === "update" ? old!.name : name, LONGEST_NAME) || `${good[0]!.action} ${when ?? ""}`.trim();
    const says = (phrases ?? old?.phrases ?? []).map((text) => cut(text, LONGEST_PHRASE)).filter(Boolean).slice(0, MOST_PHRASES);
    const saved = await this.#save(userId, { name: called, phrases: says, steps: good, schedule: when, next_run: next ?? null }, old?.id);
    if (saved === "full") return not("failed", `There are already ${MOST} routines. Some of them have to be deleted first.`);
    if (saved === "taken") return not("failed", `There is a routine called ${called} already. Change that one, or take another name.`);
    if (saved === "gone") return not("not_found", "There is no routine like that any more.");
    const runs = next ? ` It runs ${plan && "once" in plan ? "once, " : ""}${spoken(next, timeZone, now)}${plan && "once" in plan ? "" : `, and then ${when}`}.` : "";
    return done(`The routine ${called} ${old ? "is changed" : "is saved"} with ${count(good.length, "action")}.${runs}`, { name: called, ...(next ? { next_run: localOf(next, timeZone) } : {}) });
  }

  /** Writes down a new one, or the one with this id anew. */
  async #save(userId: string, { name, phrases, steps, schedule, next_run }: Omit<Routine, "id" | "user_id">, id?: string): Promise<Routine | "full" | "taken" | "gone"> {
    const values = [userId, name, phrases, JSON.stringify(steps), schedule, next_run];
    if (!id && (await this.all(userId)).length >= MOST) return "full";
    const { rows } = await this.#database.query<Routine>(id
      ? `UPDATE routines SET name = $2, phrases = $3, steps = $4, schedule = $5, next_run = $6 WHERE user_id = $1 AND id = $7 RETURNING ${COLUMNS}`
      : `INSERT INTO routines (user_id, name, phrases, steps, schedule, next_run) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (user_id, lower(name)) DO NOTHING RETURNING ${COLUMNS}`, id ? [...values, id] : values)
      // Another one has this name.
      .catch((error: unknown) => { if ((error as { code?: unknown }).code === "23505") return { rows: undefined }; throw error; });
    if (!rows?.[0]) return rows && id ? "gone" : "taken";
    this.#onChange(userId, "changed");
    return rows[0];
  }

  async #list(userId: string, timeZone: string): Promise<ActionResult> {
    const all = await this.all(userId);
    return done(all.length === 0 ? "There are no routines yet." : `There ${all.length === 1 ? "is" : "are"} ${count(all.length, "routine")}.`, {
      routines: all.map(({ name, phrases, steps, schedule, next_run }) => ({ name, ...(phrases.length ? { phrases } : {}), actions: steps.map(({ action }) => action), ...(schedule ? { schedule } : {}), ...(next_run ? { next_run: localOf(next_run, timeZone) } : {}) })),
    });
  }

  async #delete(userId: string, { name = "" }: RoutinesParameters): Promise<ActionResult> {
    const found = await this.find(userId, name);
    if ("ok" in found) return found;
    await this.#database.query("DELETE FROM routines WHERE user_id = $1 AND id = $2", [userId, found.id]);
    this.#onChange(userId, "changed");
    return done(`The routine ${found.name} is deleted.`);
  }

  /** When the next one is due, of all users. */
  async next(): Promise<Date | undefined> {
    const { rows } = await this.#database.query<{ next: Date | null }>("SELECT min(next_run) AS next FROM routines WHERE next_run IS NOT NULL");
    return rows[0]?.next ?? undefined;
  }

  /**
   * Takes the ones that are due, and sets the next time of each. Whoever takes one runs it, so that two servers never do it twice. One
   * that was to run only once is gone. If its PC is not here, it waits until `lateMs` are over: a PC comes back within seconds after a new
   * start of the server, or it is connected to another one. Then it is late, and only a surprise. `waits`: there are such ones. The
   * database counts finer than milliseconds, and nothing else does.
   */
  async take(now: Date, lateMs: number, isHere: (userId: string) => boolean): Promise<{ taken: { routine: Routine; late: boolean }[]; waits: boolean }> {
    const isLate = (at: Date): boolean => now.getTime() - at.getTime() > lateMs;
    const { rows: due } = await this.#database.query<{ id: string; user_id: string; next_run: Date }>("SELECT id, user_id, next_run FROM routines WHERE next_run <= $1 ORDER BY next_run LIMIT 10000", [now]);
    const ready = due.filter(({ user_id, next_run }) => isLate(next_run) || isHere(user_id));
    const { rows } = await this.#database.query<Routine & { time_zone: string }>(
      `SELECT ${COLUMNS.split(", ").map((name) => `r.${name}`).join(", ")}, u.time_zone FROM routines r JOIN users u ON u.id = r.user_id WHERE r.id = ANY($1) AND r.next_run <= $2 ORDER BY r.next_run`, [ready.slice(0, AT_ONCE).map(({ id }) => id), now]);
    const taken: { routine: Routine; late: boolean }[] = [];
    for (const { time_zone, ...routine } of rows) {
      const plan = routine.schedule ? readSchedule(routine.schedule) : undefined;
      const next = plan && !("once" in plan) ? nextRun(plan, time_zone, now) : undefined;
      const { rowCount } = next
        ? await this.#database.query("UPDATE routines SET next_run = $3 WHERE id = $1 AND date_trunc('milliseconds', next_run) = $2", [routine.id, routine.next_run, next])
        : await this.#database.query("DELETE FROM routines WHERE id = $1 AND date_trunc('milliseconds', next_run) = $2", [routine.id, routine.next_run]);
      if (rowCount !== 1) continue;
      taken.push({ routine, late: isLate(routine.next_run!) });
      this.#onChange(routine.user_id, next ? "ran" : "gone");
    }
    return { taken, waits: due.length > rows.length };
  }

  /** The user's clock shows another time now, so "daily 09:00" is another moment. */
  async moved(userId: string, timeZone: string, now = new Date()): Promise<void> {
    for (const { id, schedule } of (await this.all(userId)).filter(({ next_run }) => next_run !== null)) {
      const plan = schedule ? readSchedule(schedule) : undefined;
      const next = plan && nextRun(plan, timeZone, now);
      if (next) await this.#database.query("UPDATE routines SET next_run = $3 WHERE user_id = $1 AND id = $2", [userId, id, next]);
    }
    this.#onChange(userId, "changed");
  }

  // -- By hand, on the page "Routines" (13.4) -------------------------------------------------------

  async page(userId: string, reader: Reader): Promise<OnThePage[]> { return inTurns(await this.all(userId), (one) => onThePage(one, reader)); }

  async one(userId: string, id: string): Promise<Routine> {
    const { rows } = await this.#database.query<Routine>(`SELECT ${COLUMNS} FROM routines WHERE user_id = $1 AND id = $2`, [userId, id]);
    if (!rows[0]) throw gone();
    return rows[0];
  }

  /** Makes a new one, or writes the one with this id anew. `told` is what the assistant has to know of it. */
  async write(userId: string, wish: WriteRoutine, reader: Reader, id?: string, now = new Date()): Promise<{ routine: OnThePage; told: string }> {
    const old = id === undefined ? undefined : await this.one(userId, id);
    const was = old ? originals(old, reader) : { name: itself, phrase: itself, text: itself };
    const name = was.name(typed(wish.name, LONGEST_NAME));
    if (!name) throw new Problem(400, "no_name", "Give the routine a name.");
    const phrases = wish.phrases.map((text) => was.phrase(typed(text, LONGEST_PHRASE))).filter(Boolean);
    const steps = wish.steps.map(({ action, parameters }, at) => {
      const step = stepOf(action, parameters);
      if (typeof step === "string" || !canBeKept(step)) throw new Problem(400, "bad_step", `Action ${at + 1} can't be done like that, or something is missing in it. Change it, or take it out.`);
      const before = mapStep(step, was.text);
      // The word "on" can be a text in one action and a choice in another one.
      return typeof stepOf(before.action, before.parameters) === "string" ? step : before;
    });
    if (isTooLong(steps, old?.steps)) throw new Problem(400, "too_long", "The texts in these actions are too long for a routine. Make them shorter, or put the long one into a file and let the routine open it.");
    const schedule = wish.schedule?.trim() || null;
    const planned = planFor(schedule, steps, reader.timeZone, now);
    if (planned === "no_time") throw new Problem(400, planned, "There is no such time. Choose the days and the time again.");
    if (planned === "time_passed") throw new Problem(400, planned, "That time has already passed. Choose another one.");
    if (planned === "not_by_itself") {
      const at = steps.findIndex((step) => !mayRunByItself(step)) + 1;
      throw new Problem(400, planned, `At a set time, nobody may be there, so only everyday actions can run. Action ${at} needs your approval, or it looks at the screen, reads something or types. Take it out, or leave out the time.`);
    }
    const saved = await this.#save(userId, { name, phrases, steps, schedule, next_run: planned.next ?? null }, old?.id);
    if (saved === "gone") throw gone();
    if (saved === "full") throw new Problem(409, saved, `There are already ${MOST} routines. Delete some of them first.`);
    if (saved === "taken") throw new Problem(409, saved, `There is already a routine called ${asRead(name, LONGEST_NAME, reader)}. Take another name.`);
    const runs = planned.next ? `, and it runs ${scheduleInWords(schedule!, reader.timeZone, now, false)}` : "";
    return { routine: onThePage(saved, reader), told: `You have just ${old ? "changed" : "made"} the routine "${quoted(name)}" yourself, with ${count(steps.length, "action")}${runs}.` };
  }

  async remove(userId: string, id: string): Promise<{ told: string }> {
    const { rows } = await this.#database.query<{ name: string }>("DELETE FROM routines WHERE user_id = $1 AND id = $2 RETURNING name", [userId, id]);
    if (!rows[0]) throw gone();
    this.#onChange(userId, "changed");
    return { told: `You have just deleted the routine "${quoted(rows[0].name)}" yourself.` };
  }
}

const gone = (): Problem => new Problem(404, "not_found", "This routine is not there any more.");
const quoted = (text: string): string => text.replaceAll('"', "'");
const onThePage = ({ id, name, phrases, steps, schedule, next_run }: Routine, reader: Reader): OnThePage => ({
  id, name: asRead(name, LONGEST_NAME, reader), phrases: phrases.map((text) => asRead(text, LONGEST_PHRASE, reader)), steps: reader.roman ? steps.map((step) => mapStep(step, inRoman)) : steps,
  ...(schedule ? { schedule } : {}), ...(next_run ? { next_run: next_run.toISOString() } : {}),
});
const itself = (text: string): string => text;
/**
 * Finds for each text that comes back from the page the one that is kept, if it is still as the user has read it. The same words can stand
 * there twice, once in each script, so each of them is given back in its turn.
 */
const originals = (old: Routine, reader: Reader): Record<"name" | "phrase" | "text", (sent: string) => string> => {
  const among = (texts: string[], read: (text: string) => string): ((sent: string) => string) => {
    const kept = new Map<string, string[]>();
    for (const text of texts) if (!kept.get(read(text))?.push(text)) kept.set(read(text), [text]);
    return (sent) => { const all = kept.get(sent); return (all && all.length > 1 ? all.shift() : all?.[0]) ?? sent; };
  };
  const texts: string[] = [];
  for (const step of old.steps) mapStep(step, (text) => { texts.push(text); return text; });
  return { name: among([old.name], (text) => asRead(text, LONGEST_NAME, reader)), phrase: among(old.phrases, (text) => asRead(text, LONGEST_PHRASE, reader)), text: among(texts, reader.roman ? inRoman : itself) };
};
