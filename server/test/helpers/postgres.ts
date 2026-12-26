import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chownSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

/**
 * A database of its own for one test file. With TEST_DATABASE_URL it is made on that server, as on GitHub. Without it, a
 * private PostgreSQL is started from the programs on this machine. It can be reached only through a file in its own folder.
 */
export interface TestDatabase {
  url: string;
  /** Kills the server and starts it again. Not possible with TEST_DATABASE_URL. */
  kill?: () => Promise<void>;
  restart?: () => Promise<void>;
  stop(): Promise<void>;
}

const programs = (): string => {
  const base = "/usr/lib/postgresql";
  const newest = existsSync(base) ? readdirSync(base).map(Number).filter(Number.isFinite).sort((a, b) => b - a)[0] : undefined;
  if (newest === undefined) throw new Error("No PostgreSQL found. Install one, or set TEST_DATABASE_URL");
  return join(base, String(newest), "bin");
};

const query = async (url: string, sql: string): Promise<void> => {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2_000 });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
};

const onServer = async (server: string): Promise<TestDatabase> => {
  const name = `test_${randomBytes(6).toString("hex")}`;
  await query(server, `CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  return { url: url.href, stop: () => query(server, `DROP DATABASE ${name} WITH (FORCE)`) };
};

export const startDatabase = async (): Promise<TestDatabase> => {
  const given = process.env["TEST_DATABASE_URL"];
  if (given) return onServer(given);

  const bin = programs();
  const folder = mkdtempSync(join(tmpdir(), "beckon-test-"));
  // PostgreSQL refuses to run as root, so root takes the user "postgres" for it.
  const id = (what: "-u" | "-g"): number => Number(execFileSync("id", [what, "postgres"]));
  const other = process.getuid?.() === 0 ? { uid: id("-u"), gid: id("-g") } : undefined;
  if (other) chownSync(folder, other.uid, other.gid);
  const as = other ?? {};
  const data = join(folder, "data");
  execFileSync(join(bin, "initdb"), ["-D", data, "-U", "test", "--auth=trust", "--encoding=UTF8", "--locale=C", "--no-sync", "--no-instructions"], { ...as, cwd: folder, stdio: ["ignore", "ignore", "inherit"] });
  const url = `postgresql://test@/postgres?host=${encodeURIComponent(folder)}`;
  let child: ChildProcess;
  const ended = (): Promise<void> => new Promise((resolve) => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once("exit", () => resolve()); });
  const start = async (): Promise<void> => {
    child = spawn(join(bin, "postgres"), ["-D", data, "-k", folder, "-c", "listen_addresses=", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"], { ...as, cwd: folder, stdio: "ignore" });
    for (let tries = 0; ; tries += 1) {
      try { return await query(url, "SELECT 1"); } catch (error) {
        if (tries > 100 || child.exitCode !== null) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  };
  await start();
  return {
    url,
    kill: async () => { child.kill("SIGINT"); await ended(); },
    restart: start,
    stop: async () => { child.kill("SIGINT"); await ended(); rmSync(folder, { recursive: true, force: true }); },
  };
};
