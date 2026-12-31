/**
 * Measures how much memory the test server and its database take, in their real containers with their real limits, while many
 * people talk at once, have long documents read, and the database is copied. It fails if a container gets close to its limit.
 *
 *     sudo IMAGE=... node infra/staging/test/memory.mts
 *
 * IMAGE is a server that is already built, and BEFORE, if it is there, an older one that starts first, so that the database is
 * changed while it is full. PEOPLE says how many talk at once in the end. It needs Docker, openssl and the packages of server/. A stand-in plays the voice models, so
 * nothing is paid for. It uses the names of the real containers, so do not run it where Beckon really runs.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { FakePc } from "../../../server/test/helpers/pc.ts";
import { Line, type TestServer } from "../../../server/test/helpers/server.ts";
import { Talker } from "../../../server/test/helpers/talk.ts";
import { type Answer, answered, type Exchange, heard, KEY, type Message, startOpenRouter, toolCalls, written } from "../../../server/test/standins/openrouter.ts";
import type { SignedIn } from "../../../shared/generated/typescript/protocol.ts";

const [SERVER, DATABASE] = ["beckon-staging", "beckon-staging-database"] as const;
const PEOPLE = Number(process.env["PEOPLE"] ?? 40);
/** So much of its limit a container may need. The rest is for what nobody has thought of. */
const MOST = 0.8;
const MB = 1024 * 1024;

const { IMAGE, BEFORE = IMAGE } = process.env;
if (!IMAGE) throw new Error("Say which server: IMAGE=...");
const run = promisify(execFile);
const docker = async (...args: string[]): Promise<string> => (await run("docker", args, { maxBuffer: 64 * MB })).stdout.trim();
// Its database counts too, because this test deletes the one that it finds under this name.
if (existsSync("/opt/beckon-staging") || await docker("ps", "--all", "--quiet", "--filter", `name=^${SERVER}`) || await docker("volume", "ls", "--quiet", "--filter", `name=^${SERVER}_`)) throw new Error("Beckon is already on this machine. This test would change it.");

const WORK = mkdtempSync(join(tmpdir(), "beckon-memory-"));
const compose = async (...args: string[]): Promise<string> => (await run("docker", ["compose", "--profile", "jobs", ...args], { cwd: WORK, maxBuffer: 64 * MB })).stdout.trim();
/** A program inside the container of the database, as the scripts for the copies start it. */
const inDatabase = (command: string): Promise<string> => docker("exec", DATABASE, "bash", "-c", `set -o pipefail; ${command}`);
const sql = (text: string, database = "beckon"): Promise<string> => docker("exec", DATABASE, "psql", "--username", "beckon", "--dbname", database, "--no-align", "--tuples-only", "--quiet", "--set", "ON_ERROR_STOP=1", "--command", text);

// -- What a container takes --------------------------------------------------------------------

const NEW_KERNEL = existsSync("/sys/fs/cgroup/cgroup.controllers");
interface Taken {
  /** What "docker stats" shows. Files that were read or written count in it as long as nobody needs the room. */
  shown: number;
  /** What it can't do without: everything but the files, which the kernel drops as soon as the room is needed. */
  needed: number;
}

class Meter {
  readonly limit: number;
  readonly #folder: string;
  readonly #name: string;
  highest: Taken = { shown: 0, needed: 0 };
  /** Since the last look at the highest. */
  #part: Taken = { shown: 0, needed: 0 };

  private constructor(name: string, folder: string) {
    this.#name = name;
    this.#folder = folder;
    this.limit = Number(this.#read(NEW_KERNEL ? "memory.max" : "memory.limit_in_bytes"));
  }

  /** Nothing if it does not run at the moment. */
  static async of(name: string): Promise<Meter | undefined> {
    let groups: string;
    try { groups = readFileSync(`/proc/${await docker("inspect", "--format", "{{.State.Pid}}", name)}/cgroup`, "utf8"); } catch { return undefined; }
    return new Meter(name, NEW_KERNEL ? `/sys/fs/cgroup${/^0::(.*)$/m.exec(groups)![1]}` : `/sys/fs/cgroup/memory${/^\d+:memory:(.*)$/m.exec(groups)![1]}`);
  }

  #read(file: string): string { return readFileSync(join(this.#folder, file), "utf8"); }

  look(): void {
    let all: number;
    let stat: string;
    // The container is just being made anew.
    try { [all, stat] = [Number(this.#read(NEW_KERNEL ? "memory.current" : "memory.usage_in_bytes")), this.#read("memory.stat")]; } catch { return; }
    const of = (what: string): number => Number(new RegExp(`^${NEW_KERNEL ? "" : "total_"}${what} (\\d+)$`, "m").exec(stat)?.[1] ?? 0);
    const now = { shown: all - of("inactive_file"), needed: all - of("inactive_file") - of("active_file") - (NEW_KERNEL ? of("slab_reclaimable") : 0) };
    for (const kept of [this.highest, this.#part]) for (const key of ["shown", "needed"] as const) kept[key] = Math.max(kept[key], now[key]);
  }

  /** The highest since the last time. */
  part(): Taken {
    const part = this.#part;
    this.#part = { shown: 0, needed: 0 };
    return part;
  }

  /** How often the kernel has ended a program of it because the limit was reached. */
  ended(): number { return Number(/^oom_kill (\d+)$/m.exec(this.#read(NEW_KERNEL ? "memory.events" : "memory.oom_control"))?.[1] ?? 0); }

  get id(): string { return this.#folder; }
  toString(): string { return this.#name; }
}

let meters: Meter[] = [];
/** Looks for the containers again while they are made anew. */
const measure = async (): Promise<void> => {
  const found = await Promise.all([SERVER, DATABASE].map((name) => Meter.of(name)));
  meters = found.map((one) => meters.find((known) => known.id === one?.id) ?? one).filter((one) => one !== undefined);
};
const looking = setInterval(() => { for (const meter of meters) meter.look(); }, 50);
const inMB = (bytes: number): string => String(Math.round(bytes / MB)).padStart(5);
console.log(`${"highest use in MB, needed (shown)".padEnd(64)}  server          database        seconds`);
const step = async (what: string, work: () => Promise<unknown>): Promise<void> => {
  for (const meter of meters) meter.part();
  const from = performance.now();
  await work();
  const parts = [SERVER, DATABASE].map((name) => { const { needed, shown } = meters.find((meter) => `${meter}` === name)!.part(); return `${inMB(needed)} (${inMB(shown).trim()})`.padEnd(16); });
  console.log(`${what.padEnd(64)}  ${parts.join("")}${((performance.now() - from) / 1000).toFixed(1)}`);
};

// -- The company behind the voice, and the people ------------------------------------------------

/** What is said at the moment, whoever says it. The stand-in hears no words in the sound. */
let words = "What is the weather like in the mountains?";
const REPLY = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i + 1} of an answer that takes its time.`).join(" ");
let calls = 0;
const later = (ms: number, answer: Answer): Answer => async (call: Exchange) => { await sleep(ms); return answer(call); };
const think: Answer = (call) => {
  const last = (call.body.messages as Message[]).at(-1)!;
  const act = (name: string, args: object) => answered([toolCalls({ id: `call_${(calls += 1)}`, name, args })]);
  if (last.role === "user" && /my report/.test(last.content ?? "")) return act("files_read", { path: "C:\\Users\\Asha\\Documents\\report.pdf" })(call);
  if (last.role === "user" && /on my screen/.test(last.content ?? "")) return act("screen_explain", { question: "What is this?", area: "screen" })(call);
  return answered([REPLY])(call);
};
const often = (answer: Answer): Answer[] => Array.from({ length: 20_000 }, () => answer);

/** The app of one user, and their PC. */
class Person {
  readonly me: Talker;
  readonly pc: FakePc;
  document: string | Buffer = "";
  picture = Buffer.alloc(0);

  constructor(line: Line, account: SignedIn, url: string, headers: Record<string, string>) {
    this.me = new Talker(line, account);
    this.pc = new FakePc(line);
    // As the app does it. The server closes a connection from which it hears nothing.
    setInterval(() => { if (line.socket.readyState === line.socket.OPEN) line.send({ type: "ping" }); }, 15_000).unref();
    const send = async (id: string, type: string, body: string | Buffer): Promise<object> => {
      const { status } = await fetch(`${url}/v1/actions/${id}/content`, { method: "POST", headers: { ...headers, authorization: `Bearer ${account.tokens.access_token}`, "content-type": type }, body: body as string });
      if (status !== 204) throw new Error(`The content was refused: ${status}`);
      return {};
    };
    this.pc.answers["files.read"] = ({ id }) => send(id, "text/plain", this.document);
    this.pc.answers["screen.explain"] = ({ id }) => send(id, "image/jpeg", this.picture);
  }

  /** Says something and hears the whole answer. */
  async says(ms = 2_000): Promise<void> {
    if (!this.me.session) { this.me.start(); await this.#comes("session.ready", () => true); }
    this.me.turn += 1;
    // Not quicker than an app may send it.
    for (let sent = 0; sent < ms; sent += 1_000) { this.me.speak(1_000); if (ms > 5_000) await sleep(650); }
    this.me.speak(600, true);
    this.me.end();
    const { turn } = this.me;
    await this.#comes(`the end of turn ${turn}`, (one) => one.type === "state" && one.turn === turn && (one.state === "listening" || one.state === "idle"));
    if (this.me.heardMs(turn) < 5_000) throw new Error(`No whole answer has come, but only: ${this.#last()}`);
    this.me.line.sounds.length = 0;
  }

  #last(): string { return this.me.kinds().slice(-8).map((one) => one.slice(0, 60)).join(" | "); }

  async #comes(what: string, fits: (message: Line["received"][number]) => boolean): Promise<void> {
    for (let tries = 0; tries < 3_000; tries += 1) {
      if (this.me.line.received.some((one) => "session_id" in one && one.session_id === this.me.session && (what === "session.ready" ? one.type === what : fits(one)))) return;
      if (this.me.line.socket.readyState !== this.me.line.socket.OPEN) throw new Error(`The connection has broken off, and "${what}" has not come`);
      await sleep(20);
    }
    throw new Error(`This never came: ${what}. The last ones: ${this.#last()}`);
  }
}

const problems: string[] = [];
let refusedBy: string[] = [];
const all = (some: Person[], work: (one: Person) => Promise<unknown>): Promise<unknown> => Promise.all(some.map(work));

const clean = async (): Promise<void> => {
  clearInterval(looking);
  await compose("down", "--volumes", "--remove-orphans").catch(() => undefined);
  await docker("network", "rm", "beckon-staging-web").catch(() => undefined);
  rmSync(WORK, { recursive: true, force: true });
};

const main = async (): Promise<void> => {
  // The real openrouter.ai is never asked: inside the container, its name leads here, and the certificate is one that only this container trusts.
  const company = await startOpenRouter({
    hear: often((call) => later(600, heard(words))(call)), think: often(later(900, think)),
    single: () => later(4_000, written(`${REPLY}\n\nFACTS: The report has 50 pages.`)),
  });
  refusedBy = company.problems;
  const own = join(WORK, "own");
  await run("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "2", "-subj", "/O=Stand-in", "-addext", "subjectAltName=DNS:openrouter.ai", "-keyout", `${own}.key`, "-out", `${own}.pem`]);
  const host = await docker("network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}");
  const front = createServer({ key: readFileSync(`${own}.key`), cert: readFileSync(`${own}.pem`) }, (asked, answer) => {
    const on = request(`${company.url}${asked.url!.replace("/api/v1", "")}`, { method: asked.method, headers: { ...asked.headers, connection: "close" }, agent: false }, (came) => {
      const { connection: _, ...headers } = came.headers;
      answer.writeHead(came.statusCode!, headers);
      came.pipe(answer);
    });
    on.on("error", () => answer.destroy());
    answer.on("close", () => on.destroy());
    asked.pipe(on);
  });
  await new Promise<void>((resolve, reject) => { front.once("error", reject); front.listen(443, host, resolve); });

  const [password, tokenKey] = [randomBytes(24).toString("hex"), randomBytes(32).toString("base64")];
  const settings = (image: string): void => writeFileSync(join(WORK, ".env"), `DATABASE_PASSWORD='${password}'\nTOKEN_KEY='${tokenKey}'\nOPENROUTER_API_KEY='${KEY}'\nIMAGE='${image}'\n`);
  writeFileSync(join(WORK, "compose.yml"), readFileSync(new URL("../compose.yml", import.meta.url)));
  writeFileSync(join(WORK, "compose.override.yml"), `services:\n  ${SERVER}:\n    extra_hosts: ["openrouter.ai:${host}"]\n    environment: { NODE_EXTRA_CA_CERTS: /own.pem }\n    volumes: ["${own}.pem:/own.pem:ro"]\n`);
  await docker("network", "create", "--internal", "beckon-staging-web");
  const start = async (image: string): Promise<void> => {
    settings(image);
    let up = false;
    const started = compose("up", "--detach", "--force-recreate", "--wait", "--wait-timeout", "120", SERVER).finally(() => { up = true; });
    started.catch(() => undefined);
    while (!up) { await measure(); await sleep(50); }
    await started;
    await measure();
  };

  // With an empty database, all its tables are made now.
  await step("started, with an empty database", () => start(BEFORE!));

  // Many months of many people. The dates end today, so that the hourly clean-up has something to do.
  await step("a full database is written (1.4 million lines)", () => sql(`
    INSERT INTO users (email, adult_confirmed_at) SELECT 'user-' || n || '@example.com', now() FROM generate_series(1, 200) n;
    INSERT INTO conversations (user_id, started_at, last_at, summary) SELECT u.id, t, t, repeat('What was said before. ', 40) FROM users u, generate_series(now() - interval '60 days', now(), interval '12 hours') t;
    INSERT INTO messages (conversation_id, role, how, text, at) SELECT c.id, CASE n % 2 WHEN 0 THEN 'user' ELSE 'assistant' END, 'voice', md5(random()::text) || repeat(' some more words', 12), c.last_at FROM conversations c, generate_series(1, 16) n;
    INSERT INTO turns (id, user_id, at, how, provider, backup, voice_in_ms, voice_out_ms, interrupted) SELECT gen_random_uuid(), u.id, now() - n * interval '1 hour', 'voice', 'openrouter', false, 3000, 9000, false FROM users u, generate_series(1, 1500) n;
    INSERT INTO usage_events (user_id, turn_id, at, kind, lane, provider, model, used, cost_inr, estimated) SELECT user_id, id, at, 'voice', n, provider, 'a-model/' || n, '{"input_text": 8200, "cached_text": 7900, "output_text": 21}', 0.04, false FROM turns, generate_series(1, 3) n;
    ANALYZE;`));

  await step(BEFORE === IMAGE ? "started anew, with a full database" : "the new version changes the full database", async () => { await start(IMAGE); });
  await sql(`UPDATE settings SET value = value || '{"cap_a_day_inr": 100000, "cap_a_user_a_day_inr": 10000}' WHERE key = 'money'`);
  await step("at rest", () => sleep(3_000));

  // The people sign in. Their tokens are made inside the container, because it alone has the key for them.
  const accounts = JSON.parse(await docker("exec", SERVER, "node", "--input-type=module", "--eval", `
    const [{ readConfig }, { openDatabase, inTransaction }, { createSessions }, { startTrial }] = await Promise.all(["config", "db/database", "auth/sessions", "plans/plans"].map((name) => import("./src/" + name + ".ts")));
    const { databaseUrl, tokenKey } = readConfig(process.env);
    const database = openDatabase(databaseUrl, () => undefined);
    const accounts = [];
    for (let i = 0; i < ${PEOPLE}; i += 1) accounts.push(await inTransaction(database, async (client) => {
      const { rows: [user] } = await client.query("INSERT INTO users (email, adult_confirmed_at) VALUES ($1, now()) RETURNING id", ["asha-" + i + "@example.com"]);
      await startTrial(client, user.id);
      const { rows: [device] } = await client.query("INSERT INTO devices (user_id, kind, platform, installation, name, app_version) VALUES ($1, 'pc', 'windows', $2, 'PC', '0.3.0') RETURNING id", [user.id, "installation-" + i]);
      return { device_id: device.id, tokens: await createSessions(database, tokenKey, () => undefined).start(client, user.id, device.id) };
    }));
    console.log(JSON.stringify(accounts));
    process.exit();`)) as SignedIn[];
  const address = await docker("inspect", "--format", '{{(index .NetworkSettings.Networks "beckon-staging_outside").IPAddress}}', SERVER);
  const url = `http://${address}:8080`;
  const people = await Promise.all(accounts.map(async (account, i) => {
    // Each comes from another address, as through the web server in front.
    const headers = { "x-forwarded-for": `198.51.100.${i + 1}` };
    const line = new Line({ url } as TestServer, account.tokens.access_token, headers);
    await line.opened();
    line.hello(account.device_id, undefined, 2);
    await line.next("welcome");
    return new Person(line, account, url, headers);
  }));

  const [five, twenty] = [people.slice(0, 5), people.slice(0, 20)];
  await step("1 conversation, 3 answers", async () => { for (let i = 0; i < 3; i += 1) await people[0]!.says(); });
  await step("5 conversations at once, 3 answers each", () => all(five, async (one) => { for (let i = 0; i < 3; i += 1) await one.says(); }));
  await step("20 conversations at once, 3 answers each", () => all(twenty, async (one) => { for (let i = 0; i < 3; i += 1) await one.says(); }));

  // The longest that the app reads: 50 pages, 30,000 words. In Hindi, each letter has three bytes.
  const hindi = "रिपोर्ट के अनुसार कंपनी की बिक्री इस साल बढ़ गई है और खर्च कम हुआ है। ".repeat(1_900);
  words = "Read my report and tell me what it says.";
  for (const one of people) one.document = hindi;
  await step(`1 long document, ${hindi.split(" ").length.toLocaleString("en")} words in Hindi`, () => people[0]!.says());
  await step("5 long documents at once", () => all(five, (one) => one.says()));
  // More than any app sends: the most that the server takes.
  for (const one of people) one.document = "अ".repeat(MB - 10);
  await step("10 documents of 3 MB at once, the most that is allowed", () => all(people.slice(0, 10), (one) => one.says()));
  words = "What is on my screen?";
  for (const one of people) one.picture = randomBytes(2.9 * MB);
  await step("10 pictures of the screen of 3 MB at once", () => all(people.slice(0, 10), (one) => one.says()));

  // The database: the nightly copy, a copy that is put back, the hourly clean-up, and a change that writes the largest table anew.
  await step("the database is copied", () => inDatabase("pg_dump --username beckon --format custom beckon > /var/lib/postgresql/copy"));
  await sql("CREATE DATABASE beckon_copy", "postgres");
  await step("the copy is put back", () => inDatabase("pg_restore --username beckon --dbname beckon_copy --exit-on-error < /var/lib/postgresql/copy"));
  await sql("DROP DATABASE beckon_copy", "postgres");
  await step("a large change: a table is written anew, with its indexes", () => sql("ALTER TABLE usage_events ALTER COLUMN lane TYPE integer; CREATE INDEX for_this_test ON usage_events (model, cost_inr, at); DROP INDEX for_this_test; ALTER TABLE usage_events ALTER COLUMN lane TYPE smallint"));

  // Everything at once.
  words = "Read my report and tell me what it says.";
  for (const one of people) one.document = hindi;
  await step(`all at once: ${PEOPLE} people, documents, 1 minute of speech, copy, clean-up`, () => Promise.all([
    all(people.slice(0, 10), (one) => one.says(60_000)),
    all(people.slice(10), async (one) => { for (let i = 0; i < 4; i += 1) await one.says(); }),
    (async () => {
      await inDatabase("pg_dump --username beckon --format custom beckon > /dev/null");
      await sql("DELETE FROM messages WHERE at < now() - interval '30 days'; DELETE FROM usage_events WHERE at < now() - interval '30 days'; DELETE FROM conversations WHERE last_at < now() - interval '30 days'");
      await sql("VACUUM ANALYZE");
    })(),
  ]));
  await step("at rest again", () => sleep(3_000));

  problems.push(...company.problems);
  for (const meter of meters) {
    const { needed, shown } = meter.highest;
    console.log(`${`${meter}`.padEnd(24)} limit ${inMB(meter.limit).trim()} MB, needed ${inMB(needed).trim()} MB (${Math.round((needed / meter.limit) * 100)} %), shown ${inMB(shown).trim()} MB, ended by the kernel ${meter.ended()} times`);
    if (needed > meter.limit * MOST) problems.push(`${meter} needs more than ${MOST * 100} % of its limit`);
    if (meter.ended()) problems.push(`${meter} has reached its limit`);
  }
  const restarts = await docker("inspect", "--format", "{{.Name}} {{.RestartCount}} {{.State.OOMKilled}}", SERVER, DATABASE);
  if (restarts.split("\n").some((line) => !line.endsWith(" 0 false"))) problems.push(`something was started again: ${restarts}`);
  for (const { me } of people) me.close();
  if (problems.length > 0) throw new Error(`Not good:\n${[...new Set(problems)].join("\n")}`);
  console.log("everything fits");
};

process.on("SIGINT", () => void clean().then(() => process.exit(1)));
try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error, [...new Set(refusedBy)].slice(0, 5));
  console.error(await docker("logs", "--tail", "15", SERVER).catch(() => ""));
  process.exitCode = 1;
}
await clean();
process.exit();
