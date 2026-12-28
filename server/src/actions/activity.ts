import type { ActionResult, ActivityItem, ActivityPage, Source } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import { cut } from "./results.ts";

/** Everything that the assistant has done or was asked to do, for the page "Activity" (10.4, rule 6). It is deleted after 30 days. */

interface Row { id: string; at: Date; source: Source; action: string; summary: string; code: ActionResult["code"]; undo_id: string | null }
const PAGE = 50;
const item = ({ id, at, ...rest }: Row): ActivityItem => ({ activity_id: Number(id), at: at.toISOString(), ...rest });

export class Activity {
  readonly #database: Database;
  readonly #onNew: (userId: string, item: ActivityItem) => void;

  constructor(database: Database, onNew: (userId: string, item: ActivityItem) => void) {
    this.#database = database;
    this.#onNew = onNew;
  }

  async write(userId: string, source: Source, action: string, { summary, code, undo_id }: Pick<ActionResult, "summary" | "code" | "undo_id">): Promise<void> {
    const { rows } = await this.#database.query<Row>("INSERT INTO activity (user_id, source, action, summary, code, undo_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, at, source, action, summary, code, undo_id", [userId, source, action, cut(summary, 500), code, undo_id]);
    this.#onNew(userId, item(rows[0]!));
  }

  async page(userId: string, before?: number): Promise<ActivityPage> {
    const { rows } = await this.#database.query<Row>("SELECT id, at, source, action, summary, code, undo_id FROM activity WHERE user_id = $1 AND ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT $3", [userId, before ?? null, PAGE + 1]);
    return { items: rows.slice(0, PAGE).map(item), more: rows.length > PAGE };
  }
}
