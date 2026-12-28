import type { RoutinesParameters } from "../../../shared/generated/typescript/actions.ts";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import { type Action, actionOf, wrongWith } from "./catalogue.ts";
import { find } from "./match.ts";
import { again, count, cut, done, not } from "./results.ts";
import { localOf, nextRun, readSchedule, type Schedule, spoken } from "./when.ts";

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

/**
 * Nobody may be there when a routine runs at a set time. So it holds only everyday actions (10.4, rule 5), and none that looks at the
 * screen, reads the clipboard or a file, or types.
 */
const NOT_BY_ITSELF = new Set(["system.screenshot", "screen.explain", "clipboard", "files.read", "type_text"]);

/** What the model has written as a step, or what is wrong with it. */
const readStep = (step: { action: string; parameters?: string }): Step | string => {
  const action = actionOf(step.action.replaceAll(".", "_"));
  if (!action) return `there is no action "${cut(step.action, 40)}"`;
  if (action.id === "routines") return "a routine cannot run another one";
  let parameters: unknown;
  try { parameters = step.parameters?.trim() ? JSON.parse(step.parameters) : {}; } catch { parameters = undefined; }
  if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters)) return `the parameters of ${action.id} are no JSON object`;
  const wrong = wrongWith(action, parameters as Record<string, unknown>);
  return wrong ? `${action.id}: ${wrong}` : { action: action.id, parameters: parameters as Record<string, unknown> };
};
const mayRunByItself = ({ action }: Step): boolean => (actionOf(action.replaceAll(".", "_")) as Action).tier === "everyday" && !NOT_BY_ITSELF.has(action);

export class Routines {
  readonly #database: Database;
  readonly #onChange: () => void;

  /** `onChange` hears it when another one can be the next. */
  constructor(database: Database, onChange: () => void) {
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

    const when = schedule === undefined ? (old?.schedule ?? null) : schedule.trim() === "" ? null : schedule.trim();
    const plan: Schedule | undefined = when === null ? undefined : readSchedule(when);
    if (when !== null && !plan) return again(`Nothing was saved, because "${cut(when, 40)}" is no time that a routine can have. Write "daily 09:00", "weekdays 09:00", "mon,thu 18:30", or once like 2026-12-25T16:00.`);
    const next = plan && nextRun(plan, timeZone, now);
    if (plan && !next) return again(`Nothing was saved, because that time has already passed. It is ${localOf(now, timeZone)} now.`);
    if (plan && !good.every(mayRunByItself)) return not("not_supported", "Nothing was saved. At a set time, only everyday actions can run: none that needs an approval, looks at the screen, reads a file or the clipboard, or types.");

    const called = cut(op === "update" ? old!.name : name, LONGEST_NAME) || `${good[0]!.action} ${when ?? ""}`.trim();
    const says = (phrases ?? old?.phrases ?? []).map((text) => cut(text, 120)).filter(Boolean).slice(0, 10);
    const values = [userId, called, says, JSON.stringify(good), when, next ?? null];
    if (old) await this.#database.query("UPDATE routines SET name = $2, phrases = $3, steps = $4, schedule = $5, next_run = $6 WHERE user_id = $1 AND id = $7", [...values, old.id]);
    else {
      if ((await this.all(userId)).length >= MOST) return not("failed", `There are already ${MOST} routines. Some of them have to be deleted first.`);
      const { rowCount } = await this.#database.query("INSERT INTO routines (user_id, name, phrases, steps, schedule, next_run) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (user_id, lower(name)) DO NOTHING", values);
      if (rowCount === 0) return not("failed", `There is a routine called ${called} already. Change that one, or take another name.`);
    }
    this.#onChange();
    const runs = next ? ` It runs ${plan && "once" in plan ? "once, " : ""}${spoken(next, timeZone, now)}${plan && "once" in plan ? "" : `, and then ${when}`}.` : "";
    return done(`The routine ${called} ${old ? "is changed" : "is saved"} with ${count(good.length, "action")}.${runs}`, { name: called, ...(next ? { next_run: localOf(next, timeZone) } : {}) });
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
    this.#onChange();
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
      if (rowCount === 1) taken.push({ routine, late: isLate(routine.next_run!) });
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
    this.#onChange();
  }
}
