import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";

const FOLDER = new URL("../../migrations/", import.meta.url);
/** Any fixed number. Whoever holds this lock runs the migrations, and a second server that starts waits. */
const LOCK = 727_001;

/** Runs every new file of the folder, each in a transaction of its own together with its entry. */
export const migrate = async (connectionString: string, folder: URL = FOLDER): Promise<string[]> => {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, lock_timeout: 60_000, application_name: "beckon-migrate" });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK]);
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    const { rows } = await client.query<{ name: string; sha256: string }>("SELECT name, sha256 FROM schema_migrations ORDER BY name");
    const before = new Map(rows.map((row) => [row.name, row.sha256]));
    const files = readdirSync(folder).filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/.test(file)).sort();
    // A name after the last file comes from a newer version. The way back has to work, so this version lives with it: a
    // migration only ever adds what the version before can do without.
    for (const name of before.keys()) if (!files.includes(name) && name < (files.at(-1) ?? "")) throw new Error(`Migration ${name} is in the database but not in the folder`);
    const last = rows.at(-1)?.name ?? "";
    const done: string[] = [];
    for (const name of files) {
      const sql = readFileSync(new URL(name, folder), "utf8");
      const sha256 = createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");
      const known = before.get(name);
      if (known !== undefined) {
        if (known !== sha256) throw new Error(`Migration ${name} was changed after it had run. Write a new one instead`);
        continue;
      }
      if (name < last) throw new Error(`Migration ${name} would run out of order`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [name, sha256]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      done.push(name);
    }
    return done;
  } finally {
    await client.end(); // gives the lock back too
  }
};
