import type { ActionResult, ActivityItem, ActivityPage, Source } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import { cut, forTheUser } from "./results.ts";

/** Everything that the assistant has done or was asked to do, for the page "Activity" (10.4, rule 6). It is deleted after 30 days. */

interface Row { id: string; at: Date; source: Source; action: string; summary: string; code: ActionResult["code"]; undo_id: string | null }
const PAGE = 50;
const COLUMNS = "id, at, source, action, summary, code, undo_id";
const item = ({ id, at, ...rest }: Row): ActivityItem => ({ activity_id: Number(id), at: at.toISOString(), ...rest });

export class Activity {
  readonly #database: Database;
  readonly #onNew: (userId: string, item: ActivityItem) => void;

  constructor(database: Database, onNew: (userId: string, item: ActivityItem) => void) {
    this.#database = database;
    this.#onNew = onNew;
  }

  /**
   * With `requestId`, the line can still be corrected when the PC reports later how it really ended. There is only one line for each: an app
   * sends once more what it is not sure of, and gives the id of its message. Returns whether it is a new one.
   */
  async write(userId: string, source: Source, action: string, { summary, code, undo_id }: Pick<ActionResult, "summary" | "code" | "undo_id">, requestId?: string): Promise<boolean> {
    const { rows } = await this.#database.query<Row>(
      `INSERT INTO activity (user_id, source, action, summary, code, undo_id, request_id) SELECT $1, $2, $3, $4, $5, $6, $7 WHERE NOT EXISTS (SELECT 1 FROM activity WHERE user_id = $1 AND request_id = $7) RETURNING ${COLUMNS}`,
      [userId, source, action, cut(forTheUser(summary), 500), code, undo_id, requestId ?? null]);
    if (rows[0]) this.#onNew(userId, item(rows[0]));
    return rows[0] !== undefined;
  }

  /**
   * The PC has reported something for which this server has given up waiting, or which another one had asked for. Its line says only that
   * nobody knows, so it is corrected (10.4, rule 6). Returns whether there was such a line, and how old it is.
   */
  async correct(userId: string, requestId: string, { summary, code, undo_id }: ActionResult): Promise<{ ageMs: number } | undefined> {
    const { rows } = await this.#database.query<Row>(
      `UPDATE activity SET summary = $3, code = $4, undo_id = $5 WHERE user_id = $1 AND request_id = $2 AND code IN ('timeout', 'offline', 'cancelled') AND code <> $4 RETURNING ${COLUMNS}`, [userId, requestId, cut(forTheUser(summary), 500), code, undo_id]);
    if (!rows[0]) return undefined;
    this.#onNew(userId, item(rows[0]));
    return { ageMs: Date.now() - rows[0].at.getTime() };
  }

  async page(userId: string, before?: number): Promise<ActivityPage> {
    const { rows } = await this.#database.query<Row>(`SELECT ${COLUMNS} FROM activity WHERE user_id = $1 AND ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT $3`, [userId, before ?? null, PAGE + 1]);
    return { items: rows.slice(0, PAGE).map(item), more: rows.length > PAGE };
  }

  /**
   * The user wants none of it to be known any more. What can be undone is known to the PC, and can still be undone. A longer task that is over
   * has written down the same once more, step by step. What it has cost stays, without any of this.
   */
  async empty(userId: string): Promise<void> {
    await this.#database.query("DELETE FROM activity WHERE user_id = $1", [userId]);
    await this.#database.query("DELETE FROM tasks WHERE user_id = $1 AND finished_at IS NOT NULL", [userId]);
  }
}
