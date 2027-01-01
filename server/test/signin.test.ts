import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { checkGoogle } from "../src/check-keys.ts";
import { openForTests } from "../src/plans/plans.ts";
import { call, codeFor, pc, phone, signInByGoogle, signInByMail, startServer, type TestServer } from "./helpers/server.ts";

let server: TestServer;
before(async () => { server = await startServer({}, { mailPerDay: 10_000 }); });
after(() => server.stop());

const start = (email: string) => call<{ code_id: string; expires_in_seconds: number; resend_after_seconds: number; error: { code: string; message: string } }>(server, "POST", "/v1/auth/email/start", { email });
const verify = (code_id: string, code: string, more: object = {}) => call(server, "POST", "/v1/auth/email/verify", { code_id, code, device: pc(), adult_confirmed: true, ...more });
const wrong = (code: string): string => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

test("a code by email creates an account with a trial", async () => {
  const { status, body } = await signInByMail(server, "Asha@example.com", pc("ASHA-PC"));
  assert.equal(status, 200);
  assert.ok(body.type === "signed_in");
  assert.equal(body.new_account, true);
  assert.equal(body.user.email, "Asha@example.com");
  assert.equal(body.user.address, "", "nobody guesses how to address somebody");

  const me = await call<{ plan: { id: string; ends_at: string; limits: object }; settings: { time_zone: string } }>(server, "GET", "/v1/me", undefined, body.tokens.access_token);
  assert.equal(me.body.plan.id, "trial");
  assert.deepEqual(me.body.plan.limits, { voice_minutes_a_day: 10, typed_messages_a_day: 15, live_answers_a_day: 1, complex_tasks_a_day: 2, hard_tasks_a_month: 0 });
  const days = (Date.parse(me.body.plan.ends_at) - Date.now()) / 86_400_000;
  assert.ok(days > 6.99 && days <= 7, `${days} days`);
  assert.equal(me.body.settings.time_zone, "Asia/Kolkata");
});

test("the plans hold what the owner has decided", async () => {
  const { rows } = await server.database.query("SELECT id, voice_minutes_a_day AS voice, typed_messages_a_day AS typed, live_answers_a_day AS live, complex_tasks_a_day AS tasks, hard_tasks_a_month AS hard FROM plans ORDER BY voice, id DESC");
  assert.deepEqual(rows, [
    { id: "trial", voice: 10, typed: 15, live: 1, tasks: 2, hard: 0 },
    { id: "standard", voice: 10, typed: 15, live: 1, tasks: 2, hard: 0 },
    { id: "premium", voice: 20, typed: 50, live: 2, tasks: 8, hard: 30 },
  ]);
});

test("the test server gives its users more than a trial, also those who are there already", async () => {
  const { body } = await signInByMail(server, "tester@example.com", pc("TEST-PC"));
  assert.ok(body.type === "signed_in");
  await openForTests(server.database);
  const { body: { plan } } = await call<{ plan: { ends_at: string; limits: Record<string, number> } }>(server, "GET", "/v1/me", undefined, body.tokens.access_token);
  assert.deepEqual([plan.limits["voice_minutes_a_day"], plan.limits["typed_messages_a_day"]], [60, 200]);
  assert.ok(Date.parse(plan.ends_at) > Date.now() + 390 * 86_400_000);
  await server.database.query("UPDATE plans SET trial_days = 7, voice_minutes_a_day = 10, typed_messages_a_day = 15 WHERE id = 'trial'");
});

test("the same address in other letters is the same account", async () => {
  const first = await signInByMail(server, "same@example.com", pc());
  const second = await signInByMail(server, "SAME@example.com", phone());
  assert.ok(first.body.type === "signed_in" && second.body.type === "signed_in");
  assert.equal(second.body.user.id, first.body.user.id);
  assert.equal(second.body.new_account, false);
});

test("a wrong code is counted, and after five the code is dead", async () => {
  const { body } = await start("guess@example.com");
  const right = codeFor(server, "guess@example.com");
  for (const expected of ["code_wrong", "code_wrong", "code_wrong", "code_wrong", "too_many_tries"]) assert.equal((await verify(body.code_id, wrong(right))).body.error.code, expected);
  const late = await verify(body.code_id, right);
  assert.equal(late.status, 401);
  assert.equal(late.body.error.code, "too_many_tries");
});

test("five wrong tries at the same moment do not give more than five", async () => {
  const { body } = await start("rush@example.com");
  const right = codeFor(server, "rush@example.com");
  const answers = await Promise.all(Array.from({ length: 12 }, () => verify(body.code_id, wrong(right))));
  assert.equal(answers.filter((a) => a.body.error.code === "code_wrong").length, 4);
  assert.equal((await verify(body.code_id, right)).body.error.code, "too_many_tries");
});

test("a code works once, and only for ten minutes", async () => {
  const first = await start("once@example.com");
  assert.deepEqual([first.body.expires_in_seconds, first.body.resend_after_seconds], [600, 60]);
  const code = codeFor(server, "once@example.com");
  assert.equal((await verify(first.body.code_id, code)).status, 200);
  assert.equal((await verify(first.body.code_id, code)).body.error.code, "code_expired");

  const second = await start("late@example.com");
  await server.database.query("UPDATE email_codes SET expires_at = now() - interval '1 second' WHERE id = $1", [second.body.code_id]);
  assert.equal((await verify(second.body.code_id, codeFor(server, "late@example.com"))).body.error.code, "code_expired");
  assert.equal((await verify("no-such-code", "123456")).body.error.code, "code_expired");
});

test("a code belongs to the sign-in that asked for it", async () => {
  const one = await start("one@example.com");
  const two = await start("two@example.com");
  assert.equal((await verify(one.body.code_id, codeFor(server, "two@example.com") === codeFor(server, "one@example.com") ? "x" : codeFor(server, "two@example.com"))).status, 401);
  assert.equal((await verify(two.body.code_id, codeFor(server, "two@example.com"))).status, 200);
});

test("codes can't be asked for without end", async () => {
  assert.equal((await start("many@example.com")).status, 200);
  const soon = await start("MANY@example.com");
  assert.equal(soon.status, 429);
  assert.match(soon.body.error.message, /in \d+ seconds/);
  await server.database.query("INSERT INTO email_codes (email, hash, created_at, expires_at) SELECT 'many@example.com', '', now() - interval '5 minutes', now() FROM generate_series(1, 4)");
  await server.database.query("UPDATE email_codes SET created_at = now() - interval '5 minutes' WHERE email = 'many@example.com'");
  assert.equal((await start("many@example.com")).body.error.code, "too_many_codes");
});

test("codes asked for at the same moment count one after the other", async () => {
  const before = server.mails.length;
  const answers = await Promise.all(Array.from({ length: 20 }, () => call(server, "POST", "/v1/auth/email/start", { email: "flood@example.com" })));
  assert.equal(answers.filter((answer) => answer.status === 200).length, 1);
  assert.equal(server.mails.length - before, 1);
});

test("a failed email leaves no code behind, so the user can try again at once", async () => {
  server.breakMail(true);
  const failed = await start("broken@example.com");
  server.breakMail(false);
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error.code, "mail_failed");
  assert.equal((await start("broken@example.com")).status, 200);
});

test("nobody under 18, and no throwaway address", async () => {
  const young = await signInByMail(server, "young@example.com", pc(), false) as unknown as { status: number; body: { error: { code: string } } };
  assert.deepEqual([young.status, young.body.error.code], [403, "adults_only"]);
  const thrown = await signInByMail(server, "x@mail.mailinator.com", pc()) as unknown as { status: number; body: { error: { code: string } } };
  assert.deepEqual([thrown.status, thrown.body.error.code], [403, "address_refused"]);
  const { rows } = await server.database.query("SELECT 1 FROM users WHERE email IN ('young@example.com', 'x@mail.mailinator.com')");
  assert.equal(rows.length, 0);
});

test("Google signs in, and the account hangs on Google's own number, not on the address", async () => {
  const claims = { sub: "google-1", email: "ravi@gmail.com", given_name: "Ravi" };
  const first = await signInByGoogle(server, claims, pc());
  assert.equal(first.status, 200);
  assert.ok(first.body.type === "signed_in");
  assert.equal(first.body.new_account, true);
  assert.equal(first.body.user.name, "Ravi");
  assert.equal(server.google.lastExchange()?.get("redirect_uri"), "http://127.0.0.1:51234/callback");
  assert.match(server.google.lastExchange()?.get("code_verifier") ?? "", /^[\w-]{43}$/);

  const later = await signInByGoogle(server, { ...claims, email: "ravi.new@gmail.com" }, phone());
  assert.ok(later.body.type === "signed_in");
  assert.equal(later.body.user.id, first.body.user.id);
});

test("answers that are not from Google, or not for this sign-in, are refused", async () => {
  const claims = { sub: "google-2", email: "mallory@gmail.com" };
  const refused = async (expected: string, answer: Promise<unknown>): Promise<void> => {
    const { status, body } = await answer as { status: number; body: { error: { code: string } } };
    assert.deepEqual([status, body.error?.code], [401, expected]);
  };
  await refused("google_token", signInByGoogle(server, claims, pc(), { key: "foreign" }));
  await refused("google_token", signInByGoogle(server, claims, pc(), { expired: true }));
  await refused("google_token", signInByGoogle(server, { ...claims, aud: "another-app" }, pc()));
  await refused("google_token", signInByGoogle(server, { ...claims, iss: "https://evil.example" }, pc()));
  await refused("google_nonce", signInByGoogle(server, claims, pc(), { nonce: "from-another-sign-in" }));
  await refused("google_invalid_grant", call(server, "POST", "/v1/auth/google", { code: "made-up", code_verifier: "a".repeat(43), redirect_uri: "http://127.0.0.1:51234/callback", nonce: "n".repeat(20), device: pc(), adult_confirmed: true }));
  const unverified = await signInByGoogle(server, { ...claims, email_verified: false }, pc());
  assert.equal(unverified.status, 403);
  const { rows } = await server.database.query("SELECT 1 FROM users WHERE email = 'mallory@gmail.com'");
  assert.equal(rows.length, 0);
});

test("the browser may only lead back to this PC", async () => {
  for (const redirect_uri of ["https://evil.example/callback", "http://127.0.0.1.evil.example:80/callback", "http://localhost:51234/callback", "http://127.0.0.1:51234/other"]) {
    const { status } = await call(server, "POST", "/v1/auth/google", { code: "x", code_verifier: "a".repeat(43), redirect_uri, nonce: "n".repeat(20), device: pc(), adult_confirmed: true });
    assert.equal(status, 400, redirect_uri);
  }
});

test("Google opens an account only if the address surely belongs to the same person", async () => {
  const own = await signInByMail(server, "old@company.example", pc());
  assert.ok(own.body.type === "signed_in");
  const stranger = await signInByGoogle(server, { sub: "google-3", email: "old@company.example" }, phone()) as unknown as { status: number; body: { error: { code: string } } };
  assert.deepEqual([stranger.status, stranger.body.error.code], [409, "confirm_by_email"]);

  const company = await signInByGoogle(server, { sub: "google-4", email: "old@company.example", hd: "company.example" }, phone());
  assert.ok(company.body.type === "signed_in");
  assert.equal(company.body.user.id, own.body.user.id);

  // An address like this can go to somebody else later, and Google would still name it. So it opens no new account either:
  // the person before would keep a key to it.
  const other = await signInByGoogle(server, { sub: "google-5", email: "someone@else.example" }, pc()) as unknown as { status: number; body: { error: { code: string; message: string } } };
  assert.deepEqual([other.status, other.body.error.code], [409, "confirm_by_email"]);
  assert.match(other.body.error.message, /Sign in with a code by email/);
  assert.equal((await signInByMail(server, "someone@else.example", phone())).status, 200);
});

test("two first sign-ins at the same moment make one account", async () => {
  const claims = { sub: "google-6", email: "twice@gmail.com" };
  const both = await Promise.all([signInByGoogle(server, claims, pc()), signInByGoogle(server, claims, phone())]);
  assert.deepEqual(both.map((answer) => answer.status), [200, 200]);
  const { rows } = await server.database.query("SELECT 1 FROM users WHERE email = 'twice@gmail.com'");
  assert.equal(rows.length, 1);
});

test("the daily number of emails has an end", async () => {
  const small = await startServer({}, { mailPerDay: 2 });
  try {
    const ask = (email: string) => call(small, "POST", "/v1/auth/email/start", { email });
    assert.equal((await ask("a@example.com")).status, 200);
    assert.equal((await ask("b@example.com")).status, 200);
    const third = await ask("c@example.com");
    assert.deepEqual([third.status, third.body.error.code], [503, "mail_limit"]);
  } finally { await small.stop(); }
});

test("what the app must not send is refused, and unknown fields too", async () => {
  for (const body of [{}, { email: "not an address" }, { email: "a@example.com", admin: true }, []]) assert.equal((await call(server, "POST", "/v1/auth/email/start", body)).status, 400, JSON.stringify(body));
  const { body } = await call(server, "GET", "/v1/nothing");
  assert.equal(body.error.code, "not_found");
});

test("Google's keys can be checked before anybody signs in", async () => {
  const { clientId, tokenUrl, keysUrl } = server.google;
  const settings = { clientId, clientSecret: "test-secret", tokenUrl, keysUrl };
  assert.equal(await checkGoogle(settings), "works");
  assert.match(await checkGoogle({ ...settings, clientSecret: "wrong" }), /^does not work: Google does not know/);
  assert.match(await checkGoogle({ ...settings, clientId: "wrong" }), /^does not work: Google does not know/);
  assert.match(await checkGoogle({ ...settings, tokenUrl: "http://127.0.0.1:1/" }), /can't be reached/);
  assert.equal(await checkGoogle(undefined), "missing");
});
