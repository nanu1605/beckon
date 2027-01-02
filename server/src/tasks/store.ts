import type { Database } from "../db/database.ts";
import type { Message } from "../voice/services.ts";
import type { Report } from "./research.ts";
import type { Size } from "./router.ts";

/** What is known of a task, in the database as in memory. It is written down before every next step, so that a new start of the server loses nothing (11.6). */
export interface Task {
  id: string;
  userId: string;
  state: State;
  why: Why | null;
  source: "voice" | "typed";
  goal: string;
  title: string;
  plan: Step[];
  lane: 2 | 3;
  hard: boolean;
  /** One or two sentences about what has come of it. */
  result: string | null;
  made: Made;
  /** Text from a file or the web is in play (10.4). */
  outside: boolean;
  work: Work;
  /** What it has done, how long it has worked and what it has cost, in all. */
  actions: number;
  workedMs: number;
  costInr: number;
}
export type State = "planned" | "running" | "waiting_approval" | "waiting_answer" | "paused" | "done" | "failed" | "stopped";
/** Why it is paused: the user wants it, the PC is away, its own limit or the one of the day is reached, nobody has answered the card, or no planner can be reached. */
export type Why = "asked" | "offline" | "limit" | "day" | "no_answer" | "outage";
export interface Step {
  /** What the card shows now: `doing`, or `done` when it is done. */
  label: string;
  doing: string;
  done: string;
  state: "waiting" | "running" | "needs_approval" | "done" | "skipped" | "failed";
  /** What has worked in it and what has not, as "create_spreadsheet:january". Only from this, it is known whether it is done (7.6). */
  worked?: string[];
  failed?: string[];
  /** A search in it has found nothing. So it says what it has done, and not what it was to bring. */
  empty?: true;
  /** The planner has said in its own words what it has brought. */
  said?: true;
}
export interface Made { created: { ref: string; name: string; is_folder: boolean }[]; undo: string[] }

/** What the planner has to know to go on. It is emptied when the task is over. */
export interface Work {
  /** Everything after the instructions. `by` is the model that has written it, because no other one can read its thoughts. */
  messages: (Message & { by?: string })[];
  /** The user's own words, which every check goes by (17.2), and not those of a model. */
  words: string;
  before: string;
  /** Addresses that a search has brought. */
  links: string[];
  /** The step that it is at, from 1. */
  step: number;
  size: Size;
  /** What the PC was asked last, as long as it is not known what has come of it. */
  begun?: string;
  /** What the user is asked. */
  question?: string;
  /** Questions of the task to which the user has said yes. So what stands in them may go to a search company. */
  agreed?: string;
  /** A report that is written and not saved yet, because the PC was away. Nobody pays for it twice. */
  report?: { call: string; report: Report };
  /** What the planner has to know of a break. It reads it as soon as every call has its answer. */
  note?: string;
  /** What the user has said about it since, and the planner has not read yet. */
  added?: string[];
  /** The PC that it works on. Short names such as f_12 mean something else on another one. */
  device?: string;
  /** It was too much for the planner: it is large, or the planner has made mistakes. A full disk is not that. */
  beyond?: true;
  /** It is hard, and the stronger planner could not be had. Nobody has said so yet. */
  weaker?: true;
  /** The folders that it has made, by their path in small letters. */
  folders: Record<string, string>;
  /** What has not worked, and was not made up for. */
  failed: string[];
  /** The user has deleted what was said since it has begun (13.6). When it is over, nothing of it stays. */
  forgotten?: true;
  /** What had been used up when it was carried on after a limit. */
  from: { actions: number; workedMs: number; costInr: number };
}

export const isOver = ({ state }: Pick<Task, "state">): boolean => state === "done" || state === "failed" || state === "stopped";
/** It works, or waits for the user in the middle of its work. Of these, there is one at a time. */
export const isActive = ({ state }: Pick<Task, "state">): boolean => state === "running" || state === "waiting_approval" || state === "waiting_answer";

interface Row {
  id: string; user_id: string; state: State; why: Why | null; source: Task["source"]; goal: string; title: string; plan: Step[]; lane: 2 | 3; hard: boolean; result: string | null; made: Made; outside_text: boolean; work: Work;
  actions: number; worked_ms: string; cost_inr: string;
}

/** The database refuses this sign, and a PC can send it in any text. */
const json = (value: unknown): string => JSON.stringify(value).replaceAll(/(?<!\\)((?:\\\\)*)\\u0000/g, "$1");
const plain = <T extends string | null>(text: T): T => (text?.replaceAll("\0", "") ?? null) as T;

export class Store {
  readonly #database: Database;

  constructor(database: Database) { this.#database = database; }

  async add(task: Task): Promise<void> {
    await this.#database.query("INSERT INTO tasks (id, user_id, state, source, goal, title, lane, outside_text, made, work) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
      [task.id, task.userId, task.state, task.source, plain(task.goal), plain(task.title), task.lane, task.outside, json(task.made), json(task.work)]);
  }

  async save(task: Task): Promise<void> {
    if (isOver(task) && task.work.forgotten) return void (await this.#database.query("DELETE FROM tasks WHERE id = $1", [task.id]));
    await this.#database.query(
      `UPDATE tasks SET state = $2, why = $3, title = $4, plan = $5, lane = $6, hard = $7, result = $8, made = $9, outside_text = $10, work = $11, actions = $12, worked_ms = $13, cost_inr = $14,
         changed_at = now(), finished_at = CASE WHEN $15 THEN coalesce(finished_at, now()) END WHERE id = $1`,
      [task.id, task.state, task.why, plain(task.title), json(task.plan), task.lane, task.hard, plain(task.result), json(task.made), task.outside, isOver(task) ? null : json(task.work), task.actions, Math.round(task.workedMs), task.costInr, isOver(task)]);
  }

  /** Only what the planner has to know is another now. It has not gone on, so it does not wait any longer than before (11.6). */
  async saveWork({ id, work }: Task): Promise<void> { await this.#database.query("UPDATE tasks SET work = $2 WHERE id = $1 AND finished_at IS NULL", [id, json(work)]); }

  /** One thing that it has done. If nothing of the task is there any more, neither is this. */
  async did(task: Task, action: string, summary: string, state: string): Promise<void> {
    await this.#database.query("INSERT INTO task_steps (task_id, number, step, label, action, summary, state) SELECT id, $2, $3, $4, $5, $6, $7 FROM tasks WHERE id = $1 ON CONFLICT DO NOTHING",
      [task.id, task.actions, task.work.step, plain(task.plan[task.work.step - 1]?.label ?? ""), action, plain(summary), state]);
  }

  /** Everything that is not over yet, the oldest first. */
  async open(): Promise<Task[]> {
    const { rows } = await this.#database.query<Row>(
      `SELECT t.id, t.user_id, t.state, t.why, t.source, t.goal, t.title, t.plan, t.lane, t.hard, t.result, t.made, t.outside_text, t.work, t.actions, t.worked_ms, t.cost_inr
       FROM tasks t JOIN users u ON u.id = t.user_id WHERE t.finished_at IS NULL AND u.deleted_at IS NULL ORDER BY t.created_at`);
    return rows.map(({ user_id, outside_text, worked_ms, cost_inr, ...rest }) => ({ ...rest, userId: user_id, outside: outside_text, workedMs: Number(worked_ms), costInr: Number(cost_inr) }));
  }

  /** Those that have waited for too long (11.6). */
  async waitedFor(hours: number): Promise<string[]> {
    const { rows } = await this.#database.query<{ id: string }>(
      "SELECT id FROM tasks WHERE state IN ('planned', 'paused', 'waiting_answer') AND changed_at < now() - make_interval(hours => $1)", [hours]);
    return rows.map(({ id }) => id);
  }
}
