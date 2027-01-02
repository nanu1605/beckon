import { readFileSync } from "node:fs";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import type { ChangeSettings, Settings, User } from "../../../shared/generated/typescript/protocol.ts";
import type { Client, Database } from "../db/database.ts";
import { Problem } from "../lib/problem.ts";
import { startTrial } from "../plans/plans.ts";

export interface Identity {
  provider: "google" | "email";
  subject: string;
  email: string;
  /** True if this sign-in proves that the user can read email sent to the address. */
  ownsAddress: boolean;
  name: string | undefined;
}

/** Addresses that are thrown away after minutes. No trial for them (12.2). */
const THROWAWAY = new Set(readFileSync(new URL("../../data/throwaway-domains.txt", import.meta.url), "utf8").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#")));

export const isThrowaway = (email: string): boolean => {
  const parts = email.toLowerCase().split("@").at(-1)!.split(".");
  return parts.some((_, i) => i < parts.length - 1 && THROWAWAY.has(parts.slice(i).join(".")));
};

/** Finds the user behind an identity, or creates the account with its trial. */
export const findOrCreateUser = async (client: Client, identity: Identity, adultConfirmed: boolean): Promise<{ userId: string; isNew: boolean }> => {
  const { provider, subject, email, ownsAddress, name } = identity;
  // Two sign-ins with the same address at the same moment wait for each other here.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended(lower($1), 727002))", [email]);

  const { rows: known } = await client.query<{ user_id: string }>("SELECT i.user_id FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = $1 AND i.subject = $2 AND u.deleted_at IS NULL", [provider, subject]);
  if (known[0]) return { userId: known[0].user_id, isNew: false };
  // An address can change hands, and Google goes on naming it. Only a code by email shows who can read it now.
  if (!ownsAddress) throw new Problem(409, "confirm_by_email", "Google can't tell whether this address is still yours. Sign in with a code by email.");

  const { rows: same } = await client.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL", [email]);
  if (same[0]) {
    await client.query("INSERT INTO identities (provider, subject, user_id) VALUES ($1, $2, $3)", [provider, subject, same[0].id]);
    return { userId: same[0].id, isNew: false };
  }

  if (!adultConfirmed) throw new Problem(403, "adults_only", `${SHORT_NAME} is only for people of 18 or older. Confirm your age to create an account.`);
  if (isThrowaway(email)) throw new Problem(403, "address_refused", "This kind of email address can't be used for a new account. Use your usual address.");
  const { rows: made } = await client.query<{ id: string }>("INSERT INTO users (email, name, adult_confirmed_at) VALUES ($1, $2, now()) RETURNING id", [email, name ?? null]);
  const userId = made[0]!.id;
  await client.query("INSERT INTO identities (provider, subject, user_id) VALUES ($1, $2, $3)", [provider, subject, userId]);
  await startTrial(client, userId);
  return { userId, isNew: true };
};

type Row = Settings & { id: string; email: string; time_zone: string; name: string | null; city: string | null };

export const readUser = async (database: Database | Client, userId: string): Promise<{ user: User; settings: Settings }> => {
  const { rows } = await database.query<Row>("SELECT id, email, name, address, character, humour, hindi_script, time_zone, city, greeting, reply_length, greeting_weather, greeting_news, greeting_pc FROM users WHERE id = $1 AND deleted_at IS NULL", [userId]);
  const row = rows[0];
  if (!row) throw new Problem(401, "sign_in_again", "Please sign in again.");
  const { id, email, name, city, ...settings } = row;
  return {
    user: { id, email, address: settings.address, character: settings.character, ...(name ? { name } : {}) },
    settings: { ...settings, ...(name ? { name } : {}), ...(city ? { city } : {}) },
  };
};

const CHANGEABLE = ["character", "address", "name", "humour", "hindi_script", "time_zone", "city", "greeting", "reply_length", "greeting_weather", "greeting_news", "greeting_pc"] as const satisfies readonly (keyof ChangeSettings)[];

/** Windows, browsers and Node still use these names. PostgreSQL knows only the present ones, depending on how it was installed. */
const PRESENT_NAMES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata", "Asia/Katmandu": "Asia/Kathmandu", "Asia/Rangoon": "Asia/Yangon", "Asia/Saigon": "Asia/Ho_Chi_Minh", "Europe/Kiev": "Europe/Kyiv", "Atlantic/Faeroe": "Atlantic/Faroe", "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires", "America/Indianapolis": "America/Indiana/Indianapolis", "America/Louisville": "America/Kentucky/Louisville", "America/Godthab": "America/Nuuk",
};

/** Only names. Offsets such as +05:30 are left out, because PostgreSQL reads them the other way round. It has to know the zone: the day of every user begins by it. */
const isTimeZone = async (database: Database, timeZone: string): Promise<boolean> => {
  try {
    if (!/^[A-Za-z]/.test(timeZone) || !new Intl.DateTimeFormat("en", { timeZone })) return false;
    await database.query("SELECT now() AT TIME ZONE $1", [timeZone]);
    return true;
  } catch (error) {
    if (error instanceof RangeError || (error as { code?: unknown }).code === "22023") return false;
    throw error;
  }
};

export const changeSettings = async (database: Database, userId: string, wanted: ChangeSettings): Promise<void> => {
  const change = { ...wanted, ...(wanted.time_zone === undefined ? {} : { time_zone: PRESENT_NAMES[wanted.time_zone] ?? wanted.time_zone }) };
  if (change.time_zone !== undefined && !(await isTimeZone(database, change.time_zone))) throw new Problem(400, "bad_time_zone", "This time zone is not known.");
  const entries = CHANGEABLE.filter((key) => change[key] !== undefined).map((key) => [key, key === "name" || key === "city" ? change[key]?.trim() || null : change[key]] as const);
  if (!entries.length) return;
  await database.query(`UPDATE users SET ${entries.map(([key], i) => `${key} = $${i + 2}`).join(", ")} WHERE id = $1`, [userId, ...entries.map(([, value]) => value)]);
};
