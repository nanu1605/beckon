import { type Client, type Database, inTransaction } from "../db/database.ts";
import type { Said } from "../voice/provider.ts";

/** One thing that was said, with its place in the database once it is written down. */
export interface Remembered extends Said {
  id?: string;
}

/** What is still known of a conversation: a summary, and the latest part word by word. */
export interface Memory {
  conversationId: string;
  summary: string;
  said: Remembered[];
  /** Text from a web page, a file, the screen or the clipboard is in play (10.4). */
  outside: boolean;
}

/** After a crash there can be much that was never summed up. More than this would only cost money. */
const MOST_WORD_BY_WORD = 20;
/** A conversation goes on for a day at most. So its summary never holds anything that is older, and all of it can be deleted in time (12.10). */
const LONGEST_HOURS = 24;
const PAUSE_AFTER_A_DAY = "30 minutes";

const lastOne = async (database: Database, userId: string, hours: number): Promise<{ id: string; summary: string | null; outside_text: boolean } | undefined> => {
  const { rows } = await database.query<{ id: string; summary: string | null; outside_text: boolean }>(
    `SELECT id, summary, outside_text FROM conversations WHERE user_id = $1 AND last_at > now() - make_interval(hours => $2)
       AND (started_at > now() - make_interval(hours => $3) OR last_at > now() - interval '${PAUSE_AFTER_A_DAY}') ORDER BY last_at DESC LIMIT 1`, [userId, hours, LONGEST_HOURS]);
  return rows[0];
};

/** Goes on with the last conversation if it is not long ago, or begins a new one (8.4). */
export const recall = async (database: Database, userId: string, hours: number): Promise<Memory> => {
  const last = await lastOne(database, userId, hours);
  if (!last) {
    const { rows: made } = await database.query<{ id: string }>("INSERT INTO conversations (user_id) VALUES ($1) RETURNING id", [userId]);
    return { conversationId: made[0]!.id, summary: "", said: [], outside: false };
  }
  const { rows: said } = await database.query<{ id: string; role: Said["who"]; text: string }>("SELECT id, role, text FROM messages WHERE conversation_id = $1 AND NOT summed_up ORDER BY id DESC LIMIT $2", [last.id, MOST_WORD_BY_WORD]);
  return { conversationId: last.id, summary: last.summary ?? "", said: said.reverse().map(({ id, role, text }) => ({ id, who: role, text })), outside: last.outside_text };
};

export const markOutside = async (database: Database, conversationId: string): Promise<void> => { await database.query("UPDATE conversations SET outside_text = true WHERE id = $1", [conversationId]); };

/** Writes down what was said in a turn. The entries get their place in the database. */
export const writeDown = async (client: Client, conversationId: string, how: "voice" | "typed" | "greeting", said: Remembered[]): Promise<void> => {
  for (const one of said) {
    const { rows } = await client.query<{ id: string }>("INSERT INTO messages (conversation_id, role, how, text) VALUES ($1, $2, $3, $4) RETURNING id", [conversationId, one.who, how, one.text]);
    one.id = rows[0]!.id;
  }
  await client.query("UPDATE conversations SET last_at = now() WHERE id = $1", [conversationId]);
};

/** Something has happened after the last word of a conversation that may go on later. If it will not go on, nobody has to know. */
export const addLater = async (database: Database, userId: string, hours: number, what: string, outside = false): Promise<void> => {
  const last = await lastOne(database, userId, hours);
  if (last) await database.query("INSERT INTO messages (conversation_id, role, how, text) VALUES ($1, 'assistant', 'typed', $2)", [last.id, what]);
  if (last && outside) await markOutside(database, last.id);
};

/** The user has not heard all of it, so it was not all said. */
export const shorten = async (database: Database, { id, text }: Remembered): Promise<void> => {
  if (!id) return;
  await (text ? database.query("UPDATE messages SET text = $2 WHERE id = $1", [id, text]) : database.query("DELETE FROM messages WHERE id = $1", [id]));
};

/** The summary takes the place of these messages. They stay in the database until they are 30 days old. */
export const keepSummary = async (client: Client, conversationId: string, summary: string, instead: Remembered[]): Promise<void> => {
  await client.query("UPDATE conversations SET summary = $2 WHERE id = $1", [conversationId, summary]);
  await client.query("UPDATE messages SET summed_up = true WHERE conversation_id = $1 AND id = ANY($2)", [conversationId, instead.flatMap(({ id }) => id ?? [])]);
};

/**
 * The user has deleted everything that was said (13.6). What they have asked to be remembered, and their reminders and routines, are none of it.
 * A longer task that is over holds what they had asked for. One that is still open is told of it by itself (`Tasks.forget`).
 */
export const forgetAll = (database: Database, userId: string): Promise<void> => inTransaction(database, async (client) => {
  await client.query("DELETE FROM conversations WHERE user_id = $1", [userId]);
  await client.query("DELETE FROM greetings WHERE user_id = $1", [userId]);
  await client.query("DELETE FROM tasks WHERE user_id = $1 AND finished_at IS NOT NULL", [userId]);
});

const KEPT_GREETINGS = 10;

/** The last greetings, the newest first, and whether this is the first one today in the user's time zone (7.4). `outside`: it held a headline. */
export const lastGreetings = async (database: Database, userId: string): Promise<{ first: boolean; recent: { text: string; outside: boolean }[] }> => {
  const { rows } = await database.query<{ text: string; outside_text: boolean; today: boolean }>(
    "SELECT g.text, g.outside_text, (g.at AT TIME ZONE u.time_zone)::date = (now() AT TIME ZONE u.time_zone)::date AS today FROM greetings g JOIN users u ON u.id = g.user_id WHERE u.id = $1 ORDER BY g.id DESC LIMIT $2", [userId, KEPT_GREETINGS]);
  return { first: !rows[0]?.today, recent: rows.map(({ text, outside_text }) => ({ text, outside: outside_text })) };
};

export const writeGreeting = async (client: Client, userId: string, text: string, outside: boolean): Promise<void> => {
  await client.query("INSERT INTO greetings (user_id, text, outside_text) VALUES ($1, $2, $3)", [userId, text, outside]);
  await client.query("DELETE FROM greetings WHERE user_id = $1 AND id NOT IN (SELECT id FROM greetings WHERE user_id = $1 ORDER BY id DESC LIMIT $2)", [userId, KEPT_GREETINGS]);
};
