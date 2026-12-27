import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createLog, onlyAllowed } from "../src/lib/log.ts";
import { call, codeFor, connect, pc, signedIn, signInByGoogle, startServer, type TestServer } from "./helpers/server.ts";
import { choose, Talker } from "./helpers/talk.ts";
import { createMockVoice, usageOf } from "./standins/voice.ts";

let server: TestServer;
before(async () => { server = await startServer(); });
after(() => server.stop());

test("no log line ever holds an address, a name, a code, a token or a text (5.5)", async () => {
  const email = "very.private@example.com";
  const me = await signedIn(server, email, pc("SECRET-PC"));
  const code = codeFor(server, email);
  await signInByGoogle(server, { sub: "secret-subject", email: "private@gmail.com", given_name: "Secretname" }, pc());
  await call(server, "POST", "/v1/auth/email/start", { email, extra: "secret-extra" });
  await call(server, "POST", "/v1/auth/email/verify", { code_id: "x".repeat(36), code: "987654", device: pc("SECRET-PC"), adult_confirmed: true });
  await call(server, "GET", `/v1/secret-path?email=${email}`);
  await call(server, "PATCH", "/v1/me", { name: "Secretname", city: "Secretcity" }, me.tokens.access_token);
  await call(server, "GET", "/v1/me", undefined, "secret.token.value");
  const line = await connect(server, me);
  line.send({ type: "text.input", text: "my secret text" });
  await line.next("answer.panel");
  line.socket.send('{"broken": "secret json');
  await line.next("error");
  line.socket.close();
  await line.closed;
  // An error of the database quotes the row that it is about.
  await server.database.query("ALTER TABLE users ADD CONSTRAINT no_city CHECK (city IS NULL OR city <> 'Forbidden')");
  assert.equal((await call(server, "PATCH", "/v1/me", { city: "Forbidden" }, me.tokens.access_token)).status, 500);

  const all = server.log.join("");
  assert.ok(server.log.length > 10);
  assert.match(all, /"msg":"http\.failed"/);
  for (const secret of [email, "example.com", "gmail", "SECRET-PC", code, "987654", "secret", "Secretname", "Secretcity", "Forbidden", me.tokens.access_token, me.tokens.refresh_token, "127.0.0.1"]) {
    assert.ok(!all.includes(secret), `the log holds "${secret}"`);
  }
  assert.doesNotMatch(all, /"dropped"/, "nothing even tried to get into the log");
});

test("nor does it hold anything that was spoken, typed or answered, also when the voice fails", async () => {
  const main = createMockVoice({ id: "main", turns: [
    [{ heard: "my secret question" }, { usage: usageOf("no-price") }, { say: "a secret answer" }], [{ say: "a written secret" }], [{ heard: "another secret" }, { fail: "outage", code: "http_503" }],
  ], write: () => "a secret summary" });
  const own = await startServer({}, { voices: choose(main, createMockVoice({ id: "reserve", connect: () => { throw new Error("the secret of the service"); } })) });
  await own.database.query("UPDATE settings SET value = '{\"typed_chat\": true, \"voice\": true}' WHERE key = 'features'");
  const me = await Talker.on(own, "talks@example.com");
  await call(own, "PATCH", "/v1/me", { name: "Secretname", address: "secret title" }, me.account.tokens.access_token);
  await me.ready();
  me.say();
  await me.replied();
  me.type("my secret text");
  await me.until("answer.panel");
  me.say();
  await me.until("notice", (m) => m.kind === "voice_down");
  me.close();
  await own.stop();
  const all = own.log.join("");
  for (const event of ["voice.turn_failed", "voice.not_opened", "usage.no_price"]) assert.ok(all.includes(`"msg":"${event}"`), event);
  assert.doesNotMatch(all, /secret|Secretname|example\.com|"dropped"/);
});

test("whatever else is given to the log is dropped at the last step", () => {
  const lines: string[] = [];
  const log = createLog({ write: (line) => { lines.push(line); } });
  log.child({ email: "a@example.com" }).info({ user: "not-an-id", text: "hello", code: "ok" }, "a sentence with content");
  log.error({ err: Object.assign(new Error("quotes the secret"), { code: "23505", detail: "Key (email)=(a@example.com)" }) }, "database.failed");
  const [first, second] = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(Object.keys(first!).sort(), ["code", "dropped", "level", "time"]);
  assert.equal(first!["dropped"], 4);
  assert.deepEqual([(second!["err"] as { type: string }).type, (second!["err"] as { code: string }).code], ["Error", "23505"]);
  assert.ok(!lines.join("").includes("secret") && !lines.join("").includes("example.com"));
  assert.equal(onlyAllowed('{"msg":"x.y","password":"p"}'), '{"msg":"x.y","dropped":1}\n');
});

test("an error on our side tells the app nothing about it", async () => {
  const me = await signedIn(server, "curious@example.com", pc());
  const { body } = await call(server, "PATCH", "/v1/me", { city: "Forbidden" }, me.tokens.access_token);
  assert.deepEqual(body, { error: { code: "server_error", message: "Something went wrong on our side. Try again in a minute." } });
});

test("the answers carry the headers that a browser needs to be careful", async () => {
  const { headers } = await fetch(`${server.url}/v1/app/config`);
  assert.equal(headers.get("content-security-policy"), "default-src 'none';frame-ancestors 'none'");
  assert.match(headers.get("strict-transport-security") ?? "", /max-age=\d{7,}/);
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("access-control-allow-origin"), null);
});
