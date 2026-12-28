import type { RoutinesParameters } from "../../../shared/generated/typescript/actions.ts";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import { type Action, actionOf, wrongWith } from "./catalogue.ts";
import { bestOf } from "./match.ts";
import { count, cut, done, not } from "./results.ts";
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

const MOST = 50;
const MOST_STEPS = 20;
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
    const meant = same.length > 0 ? same : bestOf(asked, all, ({ name, phrases }) => [name, ...phrases].join(" "));
    if (meant.length === 1) return meant[0]!;
    if (meant.length === 0) return not("not_found", all.length === 0 ? "There are no routines yet." : "There is no routine like that.", all.length === 0 ? {} : { routines: all.map(({ name }) => name) });
    return not("needs_choice", `${meant.length} routines fit. Ask which one is meant.`, { options: meant.map(({ name }) => name) });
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
    if (wrong.length > 0) return not("failed", `Nothing was saved. ${wrong.slice(0, 3).join("; ")}.`);
    const good = read as Step[];
    if (good.length === 0) return not("failed", "Nothing was saved, because a routine needs at least one action. Ask the user what it is to do.");
    if (good.length > MOST_STEPS) return not("failed", `Nothing was saved, because a routine has at most ${MOST_STEPS} actions.`);

    const when = schedule === undefined ? (old?.schedule ?? null) : schedule.trim() === "" ? null : schedule.trim();
    const plan: Schedule | undefined = when === null ? undefined : readSchedule(when);
    if (when !== null && !plan) return not("failed", `Nothing was saved, because "${cut(when, 40)}" is no time that a routine can have. Write "daily 09:00", "weekdays 09:00", "mon,thu 18:30", or once like 2026-12-25T16:00.`);
    const next = plan && nextRun(plan, timeZone, now);
    if (plan && !next) return not("failed", `Nothing was saved, because that time has already passed. It is ${localOf(now, timeZone)} now.`);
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
   * that was to run only once is gone. After `lateMs`, for example after the server was off, it is late. The database counts finer than
   * milliseconds, and nothing else does.
   */
  async take(now: Date, lateMs: number): Promise<{ routine: Routine; late: boolean }[]> {
    const { rows } = await this.#database.query<Routine & { time_zone: string }>(
      `SELECT ${COLUMNS.split(", ").map((name) => `r.${name}`).join(", ")}, u.time_zone FROM routines r JOIN users u ON u.id = r.user_id WHERE r.next_run <= $1 ORDER BY r.next_run LIMIT 100`, [now]);
    const mine: { routine: Routine; late: boolean }[] = [];
    for (const { time_zone, ...routine } of rows) {
      const plan = routine.schedule ? readSchedule(routine.schedule) : undefined;
      const next = plan && !("once" in plan) ? nextRun(plan, time_zone, now) : undefined;
      const taken = next
        ? await this.#database.query("UPDATE routines SET next_run = $3 WHERE id = $1 AND date_trunc('milliseconds', next_run) = $2", [routine.id, routine.next_run, next])
        : await this.#database.query("DELETE FROM routines WHERE id = $1 AND date_trunc('milliseconds', next_run) = $2", [routine.id, routine.next_run]);
      if (taken.rowCount === 1) mine.push({ routine, late: now.getTime() - routine.next_run!.getTime() > lateMs });
    }
    return mine;
  }
}
