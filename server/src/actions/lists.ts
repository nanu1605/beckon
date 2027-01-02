import type { ActionResult, ChangeReminder, Fact, NewReminder, Reminder, RemindersPage, Routine, RoutineRan, WriteRoutine } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import type { Log } from "../lib/log.ts";
import { Problem } from "../lib/problem.ts";
import { romanise } from "../lib/romanise.ts";
import type { UsageBook } from "../usage/usage.ts";
import { readUser } from "../users/users.ts";
import type { Desk } from "./desk.ts";
import type { Facts } from "./facts.ts";
import type { Reader } from "./reader.ts";
import type { Reminders } from "./reminders.ts";
import { cut, forTheUser } from "./results.ts";
import type { Routines } from "./routines.ts";

export interface ListParts {
  database: Database;
  log: Log;
  usage: UsageBook;
  desk: Desk;
  reminders: Reminders;
  facts: Facts;
  routines: Routines;
  /** The assistant has to know what was done without it. `known`: what it knows of the user in every conversation is another now. */
  byHand(userId: string, what: string, known: boolean): Promise<void>;
  /** How long somebody who has clicked on a routine waits for its end. Only the tests change it. */
  waitMs?: number | undefined;
}

/** So long the page waits for a routine. The app gives up after a minute, and a page that stands still for longer looks broken. */
const WAIT_MS = 25_000;
/** What fits into one answer about a routine. */
const MOST_LETTERS = 1_000;

/**
 * The user's own lists as the pages "Reminders", "Memory" and "Routines" show them, and what is changed there by hand (12.6, 13.4). The same
 * limits count as by voice, because the same classes look at them. What was done by a click stands in no line of the page "Activity", which
 * shows what the assistant did. But the assistant hears of it, or it would go on believing what was so before.
 */
export class Lists {
  readonly #parts: ListParts;

  constructor(parts: ListParts) { this.#parts = parts; }

  async #reader(userId: string): Promise<Reader> {
    const { settings: { time_zone: timeZone, hindi_script } } = await readUser(this.#parts.database, userId);
    return { timeZone, roman: hindi_script === "roman" };
  }

  /** It was changed in any case, so nobody has to hear that something went wrong here. */
  async #tell(userId: string, told: string | undefined, known = false): Promise<void> {
    if (told) await this.#parts.byHand(userId, told, known).catch((err: unknown) => this.#parts.log.error({ err }, "lists.not_told"));
  }

  async reminders(userId: string): Promise<RemindersPage> { return this.#parts.reminders.page(userId, await this.#reader(userId)); }

  async addReminder(userId: string, wish: NewReminder): Promise<Reminder> {
    const { reminder, told } = await this.#parts.reminders.add(userId, wish, await this.#reader(userId));
    await this.#tell(userId, told);
    return reminder;
  }

  async changeReminder(userId: string, id: string, change: ChangeReminder): Promise<Reminder> {
    const { reminder, told } = await this.#parts.reminders.change(userId, id, change, await this.#reader(userId));
    await this.#tell(userId, told);
    return reminder;
  }

  async deleteReminder(userId: string, id: string): Promise<void> { await this.#tell(userId, (await this.#parts.reminders.remove(userId, id)).told); }

  async facts(userId: string): Promise<Fact[]> { return this.#parts.facts.page(userId, await this.#reader(userId)); }

  async addFact(userId: string, text: string): Promise<Fact> {
    const { fact, told } = await this.#parts.facts.add(userId, text, await this.#reader(userId));
    await this.#tell(userId, told, true);
    return fact;
  }

  async changeFact(userId: string, id: string, text: string): Promise<Fact> {
    const { fact, told } = await this.#parts.facts.change(userId, id, text, await this.#reader(userId));
    await this.#tell(userId, told, true);
    return fact;
  }

  async deleteFact(userId: string, id: string): Promise<void> { await this.#tell(userId, (await this.#parts.facts.remove(userId, id)).told, true); }

  async deleteFacts(userId: string): Promise<void> { await this.#tell(userId, (await this.#parts.facts.removeAll(userId)).told, true); }

  async routines(userId: string): Promise<Routine[]> { return this.#parts.routines.page(userId, await this.#reader(userId)); }

  /** With an id, the whole of this one is another now. */
  async writeRoutine(userId: string, wish: WriteRoutine, id?: string): Promise<Routine> {
    const { routine, told } = await this.#parts.routines.write(userId, wish, await this.#reader(userId), id);
    await this.#tell(userId, told, true);
    return routine;
  }

  async deleteRoutine(userId: string, id: string): Promise<void> { await this.#tell(userId, (await this.#parts.routines.remove(userId, id)).told, true); }

  /** "Run now". Without a plan, the assistant does nothing, also not for a click (12.7). The same holds when the money of the day is used up. */
  async run(userId: string, id: string): Promise<RoutineRan> {
    const { desk, usage, routines, database, log, waitMs = WAIT_MS } = this.#parts;
    const routine = await routines.one(userId, id);
    if ((await usage.left(userId)).plan.id === "none") throw new Problem(403, "plan_ended", "Your plan has ended. Choose a plan to carry on.");
    if (await usage.capReached(userId)) throw new Problem(403, "cap", "I have reached my limit for today. Please try again tomorrow.");
    if (!desk.mayAct(userId)) throw new Problem(409, "pc_offline", "Your PC is not connected, so the routine was not run. Try again in a moment.");
    const { settings: { time_zone: timeZone, city, hindi_script } } = await readUser(database, userId);
    const running = desk.byAClick(routine, {
      timeZone, city, roman: hindi_script === "roman", spent: (kind, provider, used) => void usage.writeCost(userId, undefined, kind, provider, used).catch((err: unknown) => log.error({ err }, "lists.not_paid")),
    });
    // However long it takes, the assistant knows in the end what has come of it.
    void running.then(({ over }) => over).then((result) => this.#tell(userId, `You have just clicked on "Run now". ${cut(forTheUser(result.summary), 300)}`))
      .catch((err: unknown) => log.error({ err }, "lists.routine_failed"));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), waitMs); });
    const ended = await Promise.race([running, late]).finally(() => clearTimeout(timer));
    const summary = ended ? [forTheUser(ended.first.summary), ...ended.brought].join(" ") : `The routine ${routine.name} is still going on. The page Activity shows how it ends.`;
    return { ok: ended !== undefined && isWhole(ended.first), summary: cut(hindi_script === "roman" ? romanise(summary) : summary, MOST_LETTERS) };
  }
}

/** If one of several actions has not worked, the routine has not done what it is there for. */
const isWhole = ({ ok, data }: ActionResult): boolean => ok && (data["results"] as { ok: boolean }[]).every((one) => one.ok);
