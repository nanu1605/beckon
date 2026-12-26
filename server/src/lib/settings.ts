import type { Database } from "../db/database.ts";

/** Settings of the whole server, which the owner can change without a new version (5.4). */
export interface Settings {
  min_app_version: string;
  features: Record<string, boolean>;
  device_moves_in_30_days: number;
}

/** Reads the settings, and keeps them for a short while so that not every request asks the database. */
export const createSettings = (database: Database, keepMs = 10_000): (() => Promise<Settings>) => {
  let known: { at: number; settings: Settings } | undefined;
  return async () => {
    if (known && Date.now() - known.at < keepMs) return known.settings;
    const { rows } = await database.query<{ key: string; value: unknown }>("SELECT key, value FROM settings");
    const settings = Object.fromEntries(rows.map((row) => [row.key, row.value])) as unknown as Settings;
    known = { at: Date.now(), settings };
    return settings;
  };
};
