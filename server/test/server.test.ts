import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";
import type { AppConfig } from "../../shared/generated/typescript/protocol.ts";
import { checkMail } from "../src/check-keys.ts";
import { type Config, readConfig } from "../src/config.ts";
import { inTransaction, openDatabase } from "../src/db/database.ts";
import { migrate } from "../src/db/migrate.ts";
import { Outbox } from "../src/gateway/outbox.ts";
import { cleanUp } from "../src/jobs/jobs.ts";
import { createAlarms } from "../src/mail/alarms.ts";
import { createMailer } from "../src/mail/mail.ts";
import { startDatabase } from "./helpers/postgres.ts";
import { call, connect, pc, signedIn, startServer } from "./helpers/server.ts";

const GOOD = { BECKON_ENV: "staging", DATABASE_URL: "postgresql://x", TOKEN_KEY: randomBytes(32).toString("base64") };

test("settings: a missing or wrong one stops the start and is named", () => {
  const config = readConfig(GOOD);
  assert.deepEqual([config.port, config.google, config.mail.how, config.mail.perDay], [8080, undefined, { kind: "none" }, 100]);
  assert.deepEqual([config.voiceKeys, config.ownerEmail], [{}, undefined], "it runs without a voice");
  assert.deepEqual(readConfig({ ...GOOD, OPENROUTER_API_KEY: " sk-or-1 ", TOGETHER_API_KEY: "" }).voiceKeys, { openrouter: "sk-or-1" });
  const wrong: [Record<string, string>, RegExp][] = [
    [{ BECKON_ENV: "" }, /BECKON_ENV/], [{ BECKON_ENV: "test" }, /BECKON_ENV/], [{ DATABASE_URL: "" }, /DATABASE_URL/], [{ TOKEN_KEY: "c2hvcnQ=" }, /TOKEN_KEY/], [{ PORT: "80a" }, /PORT/],
    [{ GOOGLE_CLIENT_ID: "x" }, /GOOGLE_CLIENT_SECRET/], [{ MAIL_PROVIDER: "resend", MAIL_FROM: "a@b.c" }, /MAIL_API_KEY/], [{ MAIL_PROVIDER: "pigeon" }, /MAIL_PROVIDER/], [{ MAIL_PROVIDER: "folder", MAIL_FOLDER: "/x", MAIL_FROM: "a" }, /only for local use/],
  ];
  for (const [change, message] of wrong) assert.throws(() => readConfig({ ...GOOD, ...change }), message, JSON.stringify(change));
});

test("migrations run once, one server at a time, and refuse surprises", async () => {
  const postgres = await startDatabase();
  try {
    const both = await Promise.all([migrate(postgres.url), migrate(postgres.url)]);
    const files = readdirSync(new URL("../migrations", import.meta.url)).sort();
    assert.deepEqual(both.flat(), files, "the second one waited and found nothing left to do");

    const folder = mkdtempSync(join(tmpdir(), "beckon-migrations-"));
    const at = pathToFileURL(`${folder}/`);
    for (const file of files) writeFileSync(join(folder, file), readFileSync(new URL(`../migrations/${file}`, import.meta.url)));
    writeFileSync(join(folder, "0900_next.sql"), "CREATE TABLE half_done (id int); SELECT * FROM no_such_table;");
    await assert.rejects(migrate(postgres.url, at), /no_such_table/);
    const client = new pg.Client({ connectionString: postgres.url });
    await client.connect();
    assert.equal((await client.query("SELECT to_regclass('half_done') AS t")).rows[0].t, null, "a broken one leaves nothing behind");
    await client.end();

    // The way back to the version before: it does not know the newest table, and works without it.
    writeFileSync(join(folder, "0900_next.sql"), "CREATE TABLE only_new (id int);");
    assert.deepEqual(await migrate(postgres.url, at), ["0900_next.sql"]);
    assert.deepEqual(await migrate(postgres.url), []);

    rmSync(join(folder, "0900_next.sql"));
    writeFileSync(join(folder, files[0]!), "-- changed");
    await assert.rejects(migrate(postgres.url, at), /was changed after it had run/);
    rmSync(join(folder, files[0]!));
    await assert.rejects(migrate(postgres.url, at), /not in the folder/);
    rmSync(folder, { recursive: true });
  } finally { await postgres.stop(); }
});

test("the health check says when the database is down, and when it is back", async (t) => {
  const server = await startServer();
  const health = async () => { const answer = await fetch(`${server.url}/health`); return [answer.status, ((await answer.json()) as { status: string }).status]; };
  try {
    assert.deepEqual(await health(), [200, "ok"]);
    assert.equal((await fetch(`${server.url}/health`, { method: "HEAD" })).status, 200, "some checks ask with HEAD");
    if (!server.postgres.kill) return t.skip("the database of this run is shared");
    await server.postgres.kill();
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    assert.deepEqual(await health(), [503, "database_down"]);
    const { status, body } = await call(server, "GET", "/v1/app/config");
    assert.deepEqual([status, body.error.code], [500, "server_error"]);
    await server.postgres.restart!();
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    assert.deepEqual(await health(), [200, "ok"]);
  } finally { await server.stop(); }
});

test("an app learns what it needs before anybody has signed in", async () => {
  const server = await startServer();
  try {
    const { body } = await call<AppConfig>(server, "GET", "/v1/app/config");
    assert.deepEqual(body, { min_app_version: "0.1.0", protocol_version: 1, features: { typed_chat: false, voice: false, actions: false, tasks: false }, email_sign_in: true, google_client_id: "test-client.apps.example" });
  } finally { await server.stop(); }
});

test("too many tries are held back", async () => {
  const server = await startServer({ signIns: 3, perUser: 5 });
  try {
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await call(server, "POST", "/v1/auth/email/start", { email: `limit-${i}@example.com` })).status);
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
    const last = await call(server, "POST", "/v1/auth/email/start", { email: "limit-9@example.com" });
    assert.equal(last.body.error.message, "Too many tries. Try again in 10 minutes.");
    assert.ok(Number(last.headers.get("retry-after")) > 500);
  } finally { await server.stop(); }
});

test("one internet address cannot use up the emails of a whole day", async () => {
  const server = await startServer({ codesADay: 2 });
  try {
    const ask = async (address: string, email: string) => fetch(`${server.url}/v1/auth/email/start`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": address }, body: JSON.stringify({ email }) });
    assert.deepEqual([(await ask("203.0.113.1", "d1@example.com")).status, (await ask("203.0.113.1", "d2@example.com")).status], [200, 200]);
    const refused = await ask("203.0.113.1", "d3@example.com");
    assert.match(((await refused.json()) as { error: { message: string } }).error.message, /Try again in 24 hours/);
    assert.equal((await ask("203.0.113.2", "d4@example.com")).status, 200);
  } finally { await server.stop(); }
});

test("the proxy says who is asking, and nobody else can", async () => {
  // Every address has its own count, so a second one is not held back by the first.
  const server = await startServer({ signIns: 1 });
  try {
    const ask = async (address: string, email: string) => (await fetch(`${server.url}/v1/auth/email/start`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": address }, body: JSON.stringify({ email }) })).status;
    assert.deepEqual([await ask("203.0.113.1", "p1@example.com"), await ask("203.0.113.1", "p2@example.com"), await ask("203.0.113.2", "p3@example.com")], [200, 429, 200]);
    assert.equal(await ask("198.51.100.7, 203.0.113.1", "p4@example.com"), 429, "an address that the caller made up in front does not count");
  } finally { await server.stop(); }
});

test("behind Cloudflare, each visitor is counted, and nobody else can name another address", async () => {
  const server = await startServer({ signIns: 1 });
  try {
    let number = 0;
    const ask = async (near: string, named: string) => (await fetch(`${server.url}/v1/auth/email/start`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": near, "cf-connecting-ip": named }, body: JSON.stringify({ email: `c${number += 1}@example.com` }) })).status;
    assert.deepEqual([await ask("172.70.1.1", "203.0.113.3"), await ask("162.158.2.2", "203.0.113.3"), await ask("172.70.1.1", "203.0.113.4")], [200, 429, 200]);
    assert.deepEqual([await ask("203.0.113.9", "203.0.113.5"), await ask("203.0.113.9", "203.0.113.6")], [200, 429], "somebody who is not Cloudflare");
    assert.deepEqual([await ask("2606:4700:10::1", "2001:db8:1:2::1"), await ask("2606:4700:10::1", "2001:db8:1:2:3:4:5:6"), await ask("2606:4700:10::1", "2001:db8:1:3::1")], [200, 429, 200], "the many addresses of one home");
    assert.deepEqual([await ask("172.70.1.1", "nonsense"), await ask("172.70.1.1", "nonsense, too")], [200, 429]);
  } finally { await server.stop(); }
});

test("the clean-up deletes what is no longer needed, and nothing else", async () => {
  const server = await startServer();
  try {
    const me = await signedIn(server, "clean@example.com", pc());
    await server.database.query("INSERT INTO email_codes (email, hash, created_at, expires_at) VALUES ('old@example.com', '', now() - interval '3 days', now() - interval '3 days')");
    await server.database.query("INSERT INTO pending_moves (hash, user_id, device, expires_at) VALUES ('\\x01', $1, '{}', now() - interval '1 minute')", [me.user.id]);
    await server.database.query("INSERT INTO refresh_tokens (hash, session_id, expires_at) SELECT '\\x02', id, now() - interval '1 minute' FROM sessions LIMIT 1");
    // What was said goes after 30 days, together with every summary of it, and what is a little younger stays (12.10).
    const talk = "INSERT INTO conversations (user_id, summary, started_at, last_at) VALUES ($1, 'A summary', now() - interval '31 days', now() - $2::interval) RETURNING id";
    for (const [last, messages] of [["31 days", ["31 days"]], ["29 days", ["31 days", "29 days"]]] as const) {
      const { rows } = await server.database.query<{ id: string }>(talk, [me.user.id, last]);
      for (const age of messages) await server.database.query("INSERT INTO messages (conversation_id, role, how, text, at) VALUES ($1, 'user', 'voice', 'Words', now() - $2::interval)", [rows[0]!.id, age]);
    }
    await server.database.query("INSERT INTO greetings (user_id, text, at) VALUES ($1, 'Hello', now() - interval '31 days'), ($1, 'Hello again', now())", [me.user.id]);
    assert.equal(await cleanUp(server.database), 3 + 2 + 1 + 1);
    assert.equal(await cleanUp(server.database), 0);
    assert.deepEqual((await server.database.query("SELECT (SELECT count(*)::int FROM messages) AS messages, (SELECT count(*)::int FROM conversations) AS conversations, (SELECT count(*)::int FROM greetings) AS greetings")).rows, [{ messages: 1, conversations: 1, greetings: 1 }]);
    assert.equal((await call(server, "GET", "/v1/me", undefined, me.tokens.access_token)).status, 200);
    (await connect(server, me)).socket.close();
  } finally { await server.stop(); }
});

test("a database that goes away does not end the program", async (t) => {
  const postgres = await startDatabase();
  if (!postgres.kill) { await postgres.stop(); return t.skip("the database of this run is shared"); }
  let lost = 0;
  const database = openDatabase(postgres.url, () => { lost += 1; });
  await database.query("SELECT 1");
  await postgres.kill();
  await assert.rejects(database.query("SELECT 1"));
  await postgres.restart!();
  assert.equal((await database.query("SELECT 1 AS one")).rows[0].one, 1);
  assert.ok(lost >= 1);

  // Also not in the middle of a transaction, when the connection belongs to nobody but the transaction.
  const cut = inTransaction(database, async (client) => {
    await client.query("SELECT 1");
    await postgres.kill!();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await client.query("SELECT 1");
  });
  await assert.rejects(cut);
  await postgres.restart!();
  assert.equal((await database.query("SELECT 2 AS two")).rows[0].two, 2);
  await database.end();
  await postgres.stop();
});

test("the outbox keeps messages for two minutes, and knows when something is missing", () => {
  const outbox = new Outbox();
  const notice = (text: string, at: number) => outbox.add({ type: "notice", kind: "backup_voice", text }, at);
  const texts = (messages: { type: string; text?: string }[]) => messages.map((m) => m.text);
  const first = notice("one", 0);
  notice("two", 1_000);
  const state = outbox.add({ type: "state", state: "idle" }, 2_000);
  notice("three", 60_000);
  assert.deepEqual({ ...outbox.since(first.id, 61_000), messages: texts(outbox.since(first.id, 61_000).messages as never) }, { complete: true, messages: ["two", "three"] });
  assert.deepEqual(texts(outbox.since(state.id, 61_000).messages as never), ["three"], "the last thing seen can be of any kind");
  // "one" and "two" are too old now. Whoever has seen "two" misses nothing, and whoever has seen only "one" does.
  assert.equal(outbox.since(state.id, 130_000).complete, true);
  assert.equal(outbox.since(first.id, 130_000).complete, false);
  assert.equal(outbox.since("another-series-3", 61_000).complete, false);
  assert.equal(new Outbox().since(first.id).complete, false);
  for (let i = 0; i < 300; i += 1) notice(String(i), 200_000);
  assert.equal(outbox.since(first.id, 200_001).messages.length, 200);
});

test("emails go to the service in its own form, and only once", async () => {
  const requests: { headers: Record<string, unknown>; body: Record<string, unknown> }[] = [];
  let [status, answer] = [200, '{"id":"1"}'];
  const service = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += String(chunk); });
    request.on("end", () => { requests.push({ headers: request.headers, body: JSON.parse(text) as Record<string, unknown> }); response.statusCode = status; response.end(answer); });
  });
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/emails`;
  const original = globalThis.fetch;
  globalThis.fetch = (address, options) => original(String(address) === "https://api.resend.com/emails" ? url : (address as string), options);
  try {
    const config: Config["mail"] = { how: { kind: "resend", key: "re_test" }, from: "Beckon <login@example.com>", replyTo: "help@example.com", perDay: 5 };
    const mailer = createMailer(config);
    assert.equal(mailer.works, true);
    await mailer.sendCode("a@example.com", "012345", 10, "code-id-1");
    assert.deepEqual([requests[0]!.headers["authorization"], requests[0]!.headers["idempotency-key"]], ["Bearer re_test", "code-id-1"]);
    const { from, to, subject, reply_to, text } = requests[0]!.body;
    assert.deepEqual([from, to, subject, reply_to], ["Beckon <login@example.com>", ["a@example.com"], "012345 is your Beckon code", "help@example.com"]);
    assert.match(String(text), /012345/);
    assert.ok(requests[0]!.headers["user-agent"], "without a name of the sender, the service refuses everything (error 1010)");

    await mailer.sendAlert("owner@example.com", "the reserve voice speaks", "OpenRouter does not answer.", "alert-1");
    assert.deepEqual([requests.at(-1)!.body["to"], requests.at(-1)!.body["subject"]], [["owner@example.com"], "Beckon: the reserve voice speaks"]);

    // The check of the key sends one to an address that only the service itself reads.
    assert.equal(await checkMail(config, url), "works");
    assert.deepEqual(requests.at(-1)!.body["to"], ["delivered@resend.dev"]);
    [status, answer] = [403, '{"statusCode":403,"name":"validation_error","message":"The example.com domain is not verified.\\u0007"}'];
    assert.equal(await checkMail(config, url), "does not work: the email service answered with 403: The example.com domain is not verified. ");
    [status, answer] = [502, "<html>"];
    assert.equal(await checkMail(config, url), "does not work: the email service answered with 502");
    assert.match(await checkMail(config, "http://127.0.0.1:1/"), /can't be reached/);
    assert.equal(await checkMail({ ...config, how: { kind: "none" } }), "missing");

    status = 422;
    await assert.rejects(mailer.sendCode("a@example.com", "012345", 10, "code-id-2"), { code: "mail_failed" });
    const none = createMailer({ ...config, how: { kind: "none" } });
    assert.equal(none.works, false);
    await assert.rejects(none.sendCode("a@example.com", "1", 1, "x"), { code: "no_mail" });
    const folder = mkdtempSync(join(tmpdir(), "beckon-mail-"));
    await createMailer({ ...config, how: { kind: "folder", folder } }).sendCode("a@example.com", "555555", 10, "code-id-3");
    assert.match(readFileSync(join(folder, "code-id-3.txt"), "utf8"), /555555/);
    rmSync(folder, { recursive: true });
  } finally {
    globalThis.fetch = original;
    service.close();
  }
});

test("the owner reads the same news once in six hours, other news at once, and the last email is always true", () => {
  /** Passes a day. `news` says what happens in an hour. */
  const day = (news: Record<number, [kind: string, text: string][]>, every?: [kind: string, text: string]): string[] => {
    let hour = 0;
    const sent: string[] = [];
    const timers: { at: number; work: () => void }[] = [];
    const alarm = createAlarms((subject, text) => sent.push(`${hour}: ${subject}, ${text.replaceAll("\n", " ")}`), () => hour * 60 * 60_000, (work, ms) => timers.push({ at: hour + ms / 3_600_000, work }));
    for (; hour < 24; hour += 1) {
      for (const timer of timers.splice(0)) if (timer.at <= hour) timer.work(); else timers.push(timer);
      for (const [kind, text] of [...(news[hour] ?? []), ...(every ? [every] : [])]) alarm("voice", kind, kind, text);
    }
    return sent;
  };
  assert.deepEqual(day({}, ["to reserve, slow", "It was slow."]).slice(0, 2), ["0: to reserve, slow, It was slow.", "6: to reserve, slow, It was slow.  Since the last email about this, it has happened 5 more times."]);
  // Another reason is other news.
  assert.deepEqual(day({ 0: [["to reserve, outage", "A fault."]], 1: [["to main", "It works again."]], 2: [["to reserve, budget", "No money."]] }), ["0: to reserve, outage, A fault.", "1: to main, It works again.", "2: to reserve, budget, No money."]);
  // It has failed again, and stays so. The last email must not say that it works.
  assert.deepEqual(day({ 0: [["to reserve, outage", "A fault."]], 1: [["to main", "It works again."]], 2: [["to reserve, outage", "A fault."]] }), [
    "0: to reserve, outage, A fault.", "1: to main, It works again.", "6: to reserve, outage, A fault.  Since the last email about this, it has happened one more time.",
  ]);
  // What was held back is not true any more when something else could be told.
  assert.deepEqual(day({ 0: [["to reserve, outage", "A fault."]], 1: [["to reserve, outage", "A fault."]], 2: [["to main", "It works again."]] }), ["0: to reserve, outage, A fault.", "2: to main, It works again."]);
});
