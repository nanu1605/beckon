import type { Database } from "../db/database.ts";
import type { Message } from "../voice/services.ts";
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
/** Why it is paused: the user wants it, the PC is away, a limit is reached, nobody has answered the card, or no planner can be reached. */
export type Why = "asked" | "offline" | "limit" | "no_answer" | "outage";
export interface Step { label: string; done: string; state: "waiting" | "running" | "needs_approval" | "done" | "skipped" | "failed" }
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
  /** The folders that it has made, by their name in small letters. */
  folders: Record<string, string>;
  /** What has not worked, and was not made up for. */
  failed: string[];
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

export class Store {
  readonly #database: Database;

  constructor(database: Database) { this.#database = database; }

  async add(task: Task): Promise<void> {
    await this.#database.query("INSERT INTO tasks (id, user_id, state, source, goal, title, lane, outside_text, made, work) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
      [task.id, task.userId, task.state, task.source, task.goal, task.title, task.lane, task.outside, JSON.stringify(task.made), JSON.stringify(task.work)]);
  }

  async save(task: Task): Promise<void> {
    await this.#database.query(
      `UPDATE tasks SET state = $2, why = $3, title = $4, plan = $5, lane = $6, hard = $7, result = $8, made = $9, outside_text = $10, work = $11, actions = $12, worked_ms = $13, cost_inr = $14,
         changed_at = now(), finished_at = CASE WHEN $15 THEN coalesce(finished_at, now()) END WHERE id = $1`,
      [task.id, task.state, task.why, task.title, JSON.stringify(task.plan), task.lane, task.hard, task.result, JSON.stringify(task.made), task.outside, isOver(task) ? null : JSON.stringify(task.work), task.actions, Math.round(task.workedMs), task.costInr, isOver(task)]);
  }

  /** One thing that it has done. */
  async did(task: Task, action: string, summary: string, state: string): Promise<void> {
    await this.#database.query("INSERT INTO task_steps (task_id, number, step, label, action, summary, state) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING",
      [task.id, task.actions, task.work.step, task.plan[task.work.step - 1]?.label ?? "", action, summary, state]);
  }

  /** Everything that is not over yet, the oldest first. */
  async open(): Promise<Task[]> {
    const { rows } = await this.#database.query<Row>(
      `SELECT t.id, t.user_id, t.state, t.why, t.source, t.goal, t.title, t.plan, t.lane, t.hard, t.result, t.made, t.outside_text, t.work, t.actions, t.worked_ms, t.cost_inr
       FROM tasks t JOIN users u ON u.id = t.user_id WHERE t.finished_at IS NULL AND u.deleted_at IS NULL ORDER BY t.created_at`);
    return rows.map(({ user_id, outside_text, worked_ms, cost_inr, ...rest }) => ({ ...rest, userId: user_id, outside: outside_text, workedMs: Number(worked_ms), costInr: Number(cost_inr) }));
  }

  /** What has waited for too long is over (11.6). Returns the ids. */
  async expire(hours: number): Promise<string[]> {
    const { rows } = await this.#database.query<{ id: string }>(
      "UPDATE tasks SET state = 'stopped', work = NULL, finished_at = now() WHERE state IN ('paused', 'waiting_answer') AND changed_at < now() - make_interval(hours => $1) RETURNING id", [hours]);
    return rows.map(({ id }) => id);
  }
}
