import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Fact, FactsPage, PersonalChangedWhat, Reminder, RemindersPage, Routine, RoutineRan, RoutinesPage } from "../../shared/generated/typescript/protocol.ts";
import { inRoman, inTurns } from "../src/actions/reader.ts";
import { localOf, momentOf, nextAfter } from "../src/actions/when.ts";
import { Outbox } from "../src/gateway/outbox.ts";
import { cleanUp } from "../src/jobs/jobs.ts";
import { strict } from "../src/lib/schemas.ts";
import { type Acting, eventually, startActing } from "./helpers/acting.ts";
import { type Answer, call, connect, type TestServer, wait } from "./helpers/server.ts";
import type { Talker } from "./helpers/talk.ts";
import type { Script } from "./standins/voice.ts";

/** The user's own lists, as the pages of the app show and change them (12.6, 13.4). */
let acting: Acting;
let server: TestServer;
before(async () => { acting = await startActing(); ({ server } = acting); });
after(() => server.stop());

const INDIA = "Asia/Kolkata";
type Wrong = { error: { code: string; message: string } };
const ask = <T = Wrong>(me: Talker, method: string, path: string, body?: unknown): Promise<Answer<T>> => call<T>(server, method, `/v1/${path}`, body, me.account.tokens.access_token);
const user = async (script: Script = { turns: () => [{ say: "Yes." }] }, catalogue?: number): Promise<Talker> => (await acting.user(script, catalogue))[0];
/** By the user's clock, so many hours from now. */
const inHours = (hours: number): string => localOf(new Date(Date.now() + hours * 3_600_000), INDIA);
/** What the apps are promised (shared/protocol). */
const fits = (name: string, value: unknown): void => { const check = strict.getSchema(`http.json#/definitions/${name}`)!; assert.ok(check(value), `${name}: ${JSON.stringify(check.errors)} ${JSON.stringify(value)}`); };
/** Every refusal has a sentence for people, and none of those for the model. */
const refused = ({ status, body }: Answer<Wrong>, wanted: number, code: string, what?: string): void => {
  assert.deepEqual([status, body.error?.code], [wanted, code], what ?? JSON.stringify(body));
  assert.match(body.error.message, /^[A-Z].*[.]$/, what);
  assert.doesNotMatch(body.error.message, /the user|Ask them|JSON|call it|2026-/i, what);
};
/** The last thing that the assistant knows without having been told a word. */
const known = async (me: Talker): Promise<string | undefined> => (await server.database.query<{ text: string }>("SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.user_id = $1 ORDER BY m.id DESC LIMIT 1", [me.account.user.id])).rows[0]?.text;
/** It is written down a moment later. */
const knows = (me: Talker, wanted: string | RegExp): Promise<void> => eventually(async () => { const it = (await known(me)) ?? ""; if (typeof wanted === "string") assert.equal(it, wanted); else assert.match(it, wanted); });
/** Somebody who has just talked, so that what they do by hand has a conversation to go to. */
const talked = async (script?: Script): Promise<Talker> => {
  const me = await user(script);
  me.type("Hello.");
  await me.until("answer.panel");
  return me;
};
const lines = async (me: Talker): Promise<number> => (await acting.activity(me)).items.length;

test("reminders are set, changed, put off and deleted by hand, with the limits that count by voice", async () => {
  const me = await talked();
  const [soon, later] = [inHours(3), inHours(30)];
  const { status, body: bank } = await ask<Reminder>(me, "POST", "reminders", { text: "  Call the\n bank ", when: soon });
  assert.deepEqual([status, bank.kind, bank.text, bank.when, bank.state, bank.repeat, bank.seconds], [200, "reminder", "Call the bank", soon, "waiting", undefined, undefined]);
  fits("reminder", bank);
  await knows(me, /^You have just set a reminder yourself: "Call the bank", (?:today|tomorrow) at \d+:\d\d [AP]M\.$/);
  const { body: timer } = await ask<Reminder>(me, "POST", "reminders", { text: "", seconds: 600 });
  assert.deepEqual([timer.kind, timer.text, timer.seconds], ["timer", "", 600]);
  const { body: daily } = await ask<Reminder>(me, "POST", "reminders", { text: "Tablets", when: "2026-12-20T09:00", repeat: "daily" });
  assert.deepEqual([daily.repeat, daily.when.slice(11), Date.parse(daily.due_at) > Date.now()], ["daily", "09:00", true]);

  const { body: page } = await ask<RemindersPage>(me, "GET", "reminders");
  fits("reminders_page", page);
  assert.deepEqual([page.coming.map(({ id }) => id).sort(), page.past], [[bank.id, timer.id, daily.id].sort(), []]);
  assert.equal(page.coming[0]!.id, timer.id, "the next one comes first");

  // One thing at a time, and the rest stays as it was.
  assert.deepEqual(((await ask<Reminder>(me, "PATCH", `reminders/${bank.id}`, { text: "Call the other bank" })).body), { ...bank, text: "Call the other bank" });
  assert.equal((await ask<Reminder>(me, "PATCH", `reminders/${bank.id}`, { when: later })).body.when, later);
  await knows(me, /^You have just changed a reminder yourself: "Call the other bank" comes /);
  const weekly = (await ask<Reminder>(me, "PATCH", `reminders/${bank.id}`, { repeat: "weekly" })).body;
  assert.deepEqual([weekly.repeat, weekly.when], ["weekly", later]);
  const once = (await ask<Reminder>(me, "PATCH", `reminders/${bank.id}`, { repeat: "never" })).body;
  assert.deepEqual([once.repeat, once.when], [undefined, later]);
  // To put off what is still to come never makes it earlier.
  assert.equal(Date.parse((await ask<Reminder>(me, "PATCH", `reminders/${bank.id}`, { snooze_minutes: 60 })).body.due_at) - Date.parse(once.due_at), 3_600_000);

  for (const [what, body, code, wanted = 400] of [
    ["in the past", { text: "x", when: "2020-01-01T10:00" }, "time_passed"], ["no such day", { text: "x", when: "2027-02-30T10:00" }, "no_date"], ["before all time", { text: "x", when: "0000-01-01T10:00", repeat: "daily" }, "no_date"],
    ["far ahead", { text: "x", when: "2090-01-01T10:00" }, "too_far"], ["about nothing", { text: " \u0000 ", when: soon }, "no_text"], ["without a time", { text: "x" }, "no_time"], ["with two", { text: "x", when: soon, seconds: 60 }, "two_times"],
    ["a timer every day", { seconds: 60, repeat: "daily" }, "timer_repeats"], ["what the schema does not know", { text: "x", when: soon, secret: true }, "bad_request"], ["too long", { text: "x".repeat(501), when: soon }, "bad_request"], ["too long a timer", { seconds: 604_801 }, "bad_request"],
  ] as [string, object, string, number?][]) refused(await ask(me, "POST", "reminders", body), wanted, code, what);
  refused(await ask(me, "PATCH", `reminders/${bank.id}`, { when: "2020-01-01T10:00" }), 400, "time_passed");
  refused(await ask(me, "PATCH", `reminders/${bank.id}`, { when: soon, snooze_minutes: 10 }), 400, "two_times");
  refused(await ask(me, "PATCH", `reminders/${timer.id}`, { repeat: "daily" }), 400, "timer_repeats");
  refused(await ask(me, "PATCH", `reminders/${timer.id}`, { text: "  " }), 400, "no_text");
  assert.deepEqual((await ask<Reminder>(me, "PATCH", `reminders/${timer.id}`, {})).body, timer, "nothing was wanted, and nothing has happened");

  assert.equal((await ask(me, "DELETE", `reminders/${bank.id}`)).status, 204);
  await knows(me, /^You have just cancelled the reminder "Call the other bank" yourself, so it does not come any more\.$/);
  refused(await ask(me, "DELETE", `reminders/${bank.id}`), 404, "not_found");
  refused(await ask(me, "PATCH", `reminders/${bank.id}`, { text: "x" }), 404, "not_found");
  refused(await ask(me, "DELETE", "reminders/first"), 400, "bad_request");
  const { rows } = await server.database.query("SELECT state FROM reminders WHERE id = $1", [bank.id]);
  assert.deepEqual(rows, [{ state: "cancelled" }], "as by voice");
  assert.equal(await lines(me), 0, "the page Activity shows what the assistant did");

  await server.database.query("INSERT INTO reminders (user_id, kind, text, due_at) SELECT $1, 'timer', '', now() + interval '1 hour' FROM generate_series(1, 198)", [me.account.user.id]);
  refused(await ask(me, "POST", "reminders", { seconds: 60 }), 409, "full");
  me.close();
});

test("what has come stands among the past ones, can be put off again, and what was cancelled is gone", async () => {
  const me = await talked();
  const { rows } = await server.database.query<{ id: string; text: string }>(
    `INSERT INTO reminders (user_id, kind, text, due_at, state, created_at) VALUES ($1, 'reminder', 'Older', now() - interval '5 days', 'done', now() - interval '6 days'), ($1, 'timer', 'Tea', now() - interval '1 hour', 'done', now() - interval '70 minutes'),
       ($1, 'reminder', 'Cancelled', now() - interval '1 hour', 'cancelled', now()), ($1, 'reminder', 'Last year', now() - interval '40 days', 'done', now()), ($1, 'reminder', 'Nobody was there', now() - interval '3 days', 'waiting', now() - interval '4 days') RETURNING id, text`, [me.account.user.id]);
  const idOf = (text: string): string => rows.find((one) => one.text === text)!.id;
  const page = async (): Promise<RemindersPage> => (await ask<RemindersPage>(me, "GET", "reminders")).body;
  const first = await page();
  fits("reminders_page", first);
  assert.deepEqual([first.coming, first.past.map(({ text, state }) => [text, state])], [[], [["Tea", "done"], ["Nobody was there", "done"], ["Older", "done"]]]);
  assert.equal(first.past[0]!.seconds, 600);
  // Its words alone do not bring it back, and it is no mistake that the time has passed which the page has shown.
  const words = (await ask<Reminder>(me, "PATCH", `reminders/${idOf("Older")}`, { text: "Old", when: first.past[2]!.when })).body;
  assert.deepEqual([words.text, words.state, words.due_at], ["Old", "done", first.past[2]!.due_at]);
  await knows(me, /^You have just changed the words of a reminder that has already come: "Old"\.$/);
  const again = (await ask<Reminder>(me, "PATCH", `reminders/${idOf("Tea")}`, { snooze_minutes: 10 })).body;
  assert.ok(again.state === "waiting" && Math.abs(Date.parse(again.due_at) - Date.now() - 600_000) < 5_000, "from now on");
  // The PC hears of it, or it would never come.
  await me.until("reminders.upcoming", ({ reminders }) => reminders.some(({ text, in_seconds }) => text === "Tea" && in_seconds > 590));
  const daily = (await ask<Reminder>(me, "PATCH", `reminders/${idOf("Older")}`, { repeat: "daily" })).body;
  assert.deepEqual([daily.state, daily.repeat, Date.parse(daily.due_at) > Date.now()], ["waiting", "daily", true]);
  refused(await ask(me, "PATCH", `reminders/${idOf("Cancelled")}`, { snooze_minutes: 10 }), 404, "not_found");
  assert.equal((await ask(me, "DELETE", `reminders/${idOf("Nobody was there")}`)).status, 204);
  await knows(me, /^You have just deleted the reminder "Nobody was there" yourself, which had already come\.$/);
  assert.deepEqual((await page()).past, []);
  me.close();
});

test("with another rhythm, the first time is the one that the page has shown, and a day at the end of the month stays what it was", async () => {
  const me = await user();
  /** Somebody has set it long ago, and the page shows this time. Returns what it shows after the change, and from when on the others are counted. */
  const after = async (begins: string, repeat: string, shown: string, change: object): Promise<[string, string]> => {
    const { rows: [row] } = await server.database.query<{ id: string }>("INSERT INTO reminders (user_id, kind, text, due_at, repeat, begins) VALUES ($1, 'reminder', 'Tablets', $2, $3, $4) RETURNING id", [me.account.user.id, momentOf(shown, INDIA), repeat, begins]);
    const { body: { when } } = await ask<Reminder>(me, "PATCH", `reminders/${row!.id}`, change);
    const { rows: [now] } = await server.database.query<{ begins: string }>("SELECT to_char(begins, 'YYYY-MM-DD\"T\"HH24:MI') AS begins FROM reminders WHERE id = $1", [row!.id]);
    return [when, now!.begins];
  };
  const YEAR = new Date().getFullYear() + 1;
  for (const repeat of ["weekly", "monthly", "yearly"]) assert.deepEqual(await after("2026-12-01T09:00", "daily", `${YEAR}-01-03T09:00`, { repeat }), [`${YEAR}-01-03T09:00`, `${YEAR}-01-03T09:00`], repeat);
  // The 31st shows the last day of a shorter month. With another hour, it is the 31st again in the next one.
  assert.deepEqual(await after("2026-08-31T09:00", "monthly", `${YEAR}-04-30T09:00`, { when: `${YEAR}-04-30T10:00` }), [`${YEAR}-04-30T10:00`, "2026-08-31T10:00"]);
  // Whoever takes another day means that one from now on.
  assert.deepEqual(await after("2026-08-31T09:00", "monthly", `${YEAR}-04-30T09:00`, { when: `${YEAR}-05-30T09:00` }), [`${YEAR}-05-30T09:00`, `${YEAR}-05-30T09:00`]);
  // To move the next one to the evening does not bring it a day sooner.
  assert.deepEqual(await after("2026-12-01T09:00", "daily", `${YEAR}-01-03T09:00`, { when: `${YEAR}-01-03T20:00` }), [`${YEAR}-01-03T20:00`, "2026-12-01T20:00"]);
  me.close();
});

test("one that nobody has seen stays on the page for 30 days from its time on, however long ago it was set", async () => {
  const me = await user();
  await server.database.query(
    `INSERT INTO reminders (user_id, kind, text, due_at, state, created_at, shown_at) VALUES ($1, 'reminder', 'Renew the passport', now() - interval '2 days', 'waiting', now() - interval '40 days', NULL), ($1, 'reminder', 'Over for long', now() - interval '31 days', 'done', now() - interval '40 days', now() - interval '31 days'),
       ($1, 'reminder', 'Cancelled, and years ahead', now() + interval '400 days', 'cancelled', now() - interval '40 days', NULL), ($1, 'reminder', 'Cancelled lately', now() + interval '400 days', 'cancelled', now(), NULL)`, [me.account.user.id]);
  const past = async (): Promise<string[]> => (await ask<RemindersPage>(me, "GET", "reminders")).body.past.map(({ text }) => text);
  assert.deepEqual(await past(), ["Renew the passport"]);
  await cleanUp(server.database);
  assert.deepEqual(await past(), ["Renew the passport"]);
  const { rows } = await server.database.query<{ text: string }>("SELECT text FROM reminders WHERE user_id = $1 ORDER BY text", [me.account.user.id]);
  assert.deepEqual(rows.map(({ text }) => text), ["Cancelled lately", "Renew the passport"]);
  me.close();
});

test("one on the last day of each month stays there, whatever the page sends back with it", async () => {
  const me = await user();
  const { body: rent } = await ask<Reminder>(me, "POST", "reminders", { text: "Rent", when: "2026-08-31T09:00", repeat: "monthly" });
  await server.database.query("UPDATE reminders SET due_at = '2027-02-28T03:30:00Z' WHERE id = $1", [rent.id]);
  await ask(me, "PATCH", `reminders/${rent.id}`, { text: "Pay the rent", when: "2027-02-28T09:00", repeat: "monthly" });
  const { rows } = await server.database.query("SELECT text, to_char(begins, 'MM-DD') AS begins FROM reminders WHERE id = $1", [rent.id]);
  assert.deepEqual(rows, [{ text: "Pay the rent", begins: "08-31" }]);
  me.close();
});

test("Hindi is read in the letters that the user has chosen, and an edit that leaves it as it was read changes nothing", async () => {
  const me = await user();
  const mine = me.account.user.id;
  const kept = async (sql: string): Promise<unknown> => (await server.database.query<{ it: unknown }>(sql, [mine])).rows[0]!.it;
  const text = "बैंक को call करना है";
  await server.database.query("INSERT INTO reminders (user_id, kind, text, due_at) VALUES ($1, 'reminder', $2, now() + interval '2 hours')", [mine, text]);
  const { body: { coming: [one] } } = await ask<RemindersPage>(me, "GET", "reminders");
  assert.match(one!.text, /^Bank ko call karna hai$/);
  // The page sends the text along although only the time was changed.
  assert.equal((await ask<Reminder>(me, "PATCH", `reminders/${one!.id}`, { text: one!.text, when: inHours(5) })).body.text, one!.text);
  assert.equal(await kept("SELECT text AS it FROM reminders WHERE user_id = $1"), text, "the voices can only read it in its own letters");
  await ask(me, "PATCH", `reminders/${one!.id}`, { text: `${one!.text} kal` });
  assert.equal(await kept("SELECT text AS it FROM reminders WHERE user_id = $1"), "Bank ko call karna hai kal", "these are the user's own words now");

  const long = "मीरा को चाय पसंद है और वह सुबह जल्दी उठती है ".repeat(7).slice(0, 300).trim();
  await server.database.query("INSERT INTO memories (user_id, text, source) VALUES ($1, $2, 'asked')", [mine, long]);
  const { body: page } = await ask<FactsPage>(me, "GET", "memories");
  fits("facts_page", page);
  assert.ok(page.facts[0]!.text.length <= 300 && !/[ऀ-ॿ]/.test(page.facts[0]!.text), "it needs more room in Roman letters, and has to fit all the same");
  assert.deepEqual((await ask<Fact>(me, "PATCH", `memories/${page.facts[0]!.id}`, { text: page.facts[0]!.text })).body, page.facts[0]);
  assert.equal(await kept("SELECT text AS it FROM memories WHERE user_id = $1"), long);

  // In a routine, the same words can stand there twice, in both scripts, and "on" can be a word and a choice.
  const steps = [{ action: "web.search_play", parameters: { query: "सुबह के गाने", where: "youtube", play: true } }, { action: "type_text", parameters: { text: "ऑन" } }, { action: "system.bluetooth", parameters: { state: "on" } }];
  await server.database.query("INSERT INTO routines (user_id, name, phrases, steps) VALUES ($1, 'सुबह', $2, $3)", [mine, ["chai", "चाय"], JSON.stringify(steps)]);
  const { body: { routines: [routine] } } = await ask<RoutinesPage>(me, "GET", "routines");
  const { id, next_run: _, ...shown } = routine!;
  assert.deepEqual([shown.name, shown.phrases.map((phrase) => phrase.toLowerCase())], ["Subah", ["chai", "chai"]]);
  assert.ok(!/[ऀ-ॿ]/.test(JSON.stringify(shown)));
  assert.deepEqual((await ask<Routine>(me, "PUT", `routines/${id}`, shown)).body, routine);
  assert.deepEqual([await kept("SELECT name AS it FROM routines WHERE user_id = $1"), await kept("SELECT phrases AS it FROM routines WHERE user_id = $1"), await kept("SELECT steps AS it FROM routines WHERE user_id = $1")], ["सुबह", ["chai", "चाय"], steps]);
  // Another order, one step less and one new one.
  const fewer = (await ask<Routine>(me, "PUT", `routines/${id}`, { ...shown, steps: [shown.steps[2], shown.steps[0], { action: "app.open", parameters: { name: "Chrome" } }] })).body;
  assert.equal(fewer.steps.length, 3);
  assert.deepEqual(await kept("SELECT steps AS it FROM routines WHERE user_id = $1"), [steps[2], steps[0], { action: "app.open", parameters: { name: "Chrome" } }]);

  await call(server, "PATCH", "/v1/me", { hindi_script: "devanagari" }, me.account.tokens.access_token);
  assert.equal((await ask<FactsPage>(me, "GET", "memories")).body.facts[0]!.text, long);
  me.close();
});

test("facts are written, corrected and deleted by hand, secrets never get in, and the next answer knows the new ones", async () => {
  const me = await talked();
  const { body: tea } = await ask<Fact>(me, "POST", "memories", { text: "I like tea" });
  fits("fact", tea);
  await knows(me, 'You have just written down something for me to remember: "I like tea".');
  assert.deepEqual((await ask<Fact>(me, "POST", "memories", { text: "i like TEA!" })).body, tea, "it is there already, and only once");
  const { body: car } = await ask<Fact>(me, "POST", "memories", { text: "My car is a blue one" });
  assert.deepEqual((await ask<FactsPage>(me, "GET", "memories")).body.facts.map(({ text }) => text), ["My car is a blue one", "I like tea"], "the newest first");

  for (const secret of ["My PIN is 4821", "wifi ka password tiger hai", "my card 4111 1111 1111 1111", "aadhaar number 1234 5678 9012"]) {
    refused(await ask(me, "POST", "memories", { text: secret }), 400, "secret", secret);
    refused(await ask(me, "PATCH", `memories/${tea.id}`, { text: secret }), 400, "secret", secret);
  }
  refused(await ask(me, "POST", "memories", { text: " . " }), 400, "no_text");
  refused(await ask(me, "POST", "memories", { text: "x".repeat(301) }), 400, "bad_request");
  refused(await ask(me, "PATCH", `memories/${car.id}`, { text: "I like tea." }), 409, "known");
  assert.equal(JSON.stringify((await server.database.query("SELECT text FROM memories WHERE user_id = $1", [me.account.user.id])).rows).includes("4821"), false);

  // The conversation is still going on. It hears what was done, and from the next words on it knows what counts.
  const { sessions } = acting.voice;
  assert.ok(!sessions.at(-1)!.options.context.includes("tea"));
  assert.equal((await ask<Fact>(me, "PATCH", `memories/${tea.id}`, { text: "I like green tea" })).body.text, "I like green tea");
  await knows(me, 'You have just corrected something that I remember about you, and now it is: "I like green tea".');
  await ask(me, "DELETE", `memories/${car.id}`);
  await knows(me, "You have just deleted one of the things that I remembered about you, so I do not use it any more.");
  const asked = sessions.flatMap((one) => one.asked).length;
  me.type("What do you know about me?");
  await eventually(() => assert.equal(sessions.flatMap((one) => one.asked).length, asked + 1));
  const { options } = sessions.at(-1)!;
  assert.match(options.context, /remember about them[^\n]*: "I like green tea"$/m);
  assert.doesNotMatch(options.context, /blue|like tea/);
  assert.match(JSON.stringify(options.history), /Hello\..*You have just corrected something/, "and it knows what was said before");

  assert.equal((await ask(me, "DELETE", "memories")).status, 204);
  await knows(me, "You have just deleted everything that I remembered about you, so I do not use any of it any more.");
  assert.deepEqual((await ask<FactsPage>(me, "GET", "memories")).body, { facts: [] });
  assert.equal((await ask(me, "DELETE", "memories")).status, 204, "twice is no mistake");
  refused(await ask(me, "PATCH", `memories/${tea.id}`, { text: "x" }), 404, "not_found");
  refused(await ask(me, "DELETE", `memories/${tea.id}`), 404, "not_found");
  await server.database.query("INSERT INTO memories (user_id, text, source) SELECT $1, 'Fact ' || i, 'asked' FROM generate_series(1, 200) i", [me.account.user.id]);
  refused(await ask(me, "POST", "memories", { text: "One more" }), 409, "full");
  assert.equal(await lines(me), 0);
  acting.fine();
  me.close();
});

test("in the middle of talking, the next spoken question is answered with what the user has just changed", async () => {
  const me = await user({ turns: [[{ heard: "What do I drink?" }, { say: "I don't know." }], [{ heard: "And now?" }, { say: "Tea." }], [{ heard: "Thanks." }, { say: "Welcome." }]] });
  await me.ready();
  me.say();
  await me.replied();
  await ask(me, "POST", "memories", { text: "I drink tea" });
  me.say();
  await me.replied();
  me.say();
  await me.replied();
  const { sessions } = acting.voice;
  assert.deepEqual(sessions.map(({ asked }) => asked.length), [1, 2], "it is told anew once, and not with every question");
  assert.match(sessions[1]!.options.context, /"I drink tea"/);
  assert.deepEqual(sessions[1]!.options.history.map(({ text }) => text), ["What do I drink?", "I don't know.", 'You have just written down something for me to remember: "I drink tea".']);
  acting.fine();
  me.close();
});

test("a routine that has run its only time is not known any more in a conversation that goes on", async () => {
  const me = await user({ turns: [[{ heard: "Hello." }, { say: "Yes." }], [{ heard: "Lock." }, { say: "Hm." }]] });
  await server.database.query("INSERT INTO routines (user_id, name, steps, schedule, next_run) VALUES ($1, 'Lock once', '[{\"action\": \"system.lock\", \"parameters\": {}}]', '2026-12-25T10:34', now() + interval '1 hour')", [me.account.user.id]);
  await me.ready();
  me.say();
  await me.replied();
  await server.database.query("UPDATE routines SET next_run = now() - interval '1 second' WHERE user_id = $1", [me.account.user.id]);
  await server.app.actions!.look();
  me.say();
  await me.replied();
  assert.deepEqual(acting.voice.sessions.map(({ options }) => options.context.includes("Lock once")), [true, false]);
  me.close();
});

test("routines are made and changed by hand with the checks that count by voice", async () => {
  const me = await talked();
  const steps = [{ action: "app.open", parameters: { name: "Outlook" } }, { action: "system.volume", parameters: { level: 30 } }];
  const { status, body: work } = await ask<Routine>(me, "POST", "routines", { name: " Start my work day ", phrases: ["kaam shuru karo", "  "], steps, schedule: "weekdays 09:00" });
  assert.deepEqual([status, work.name, work.phrases, work.steps, work.schedule], [200, "Start my work day", ["kaam shuru karo"], steps, "weekdays 09:00"]);
  assert.ok(Date.parse(work.next_run!) > Date.now() && localOf(new Date(work.next_run!), INDIA).endsWith("T09:00"));
  fits("routine", work);
  await knows(me, 'You have just made the routine "Start my work day" yourself, with 2 actions, and it runs every weekday at 9:00 AM.');

  const write = (more: object): Promise<Answer<Wrong>> => ask(me, "POST", "routines", { name: "Other", phrases: [], steps, ...more });
  const step = (action: string, parameters: object = {}): object => ({ steps: [steps[0], { action, parameters }] });
  refused(await write({ name: "start my WORK day" }), 409, "taken");
  refused(await write({ name: " \n" }), 400, "no_name");
  for (const [what, more] of [["no action", step("shell.run")], ["a wrong value", step("system.volume", { level: 500 })], ["one that it has not", step("app.open", { name: "x", as_admin: true })], ["a routine in it", step("routines", { op: "run", name: "x" })], ["a longer task", step("start_task", { goal: "x" })],
    ["one for the phone", step("phone.send_file", { path: "x" })], ["a zero byte", step("type_text", { text: "a\u0000b" })], ["half a letter", step("type_text", { text: "a\ud800b" })]] as [string, object][]) {
    const answer = await write(more);
    refused(answer, 400, "bad_step", what);
    assert.match(answer.body.error.message, /^Action 2 /, what);
  }
  // Nobody may be there at a set time (10.4, rule 5).
  for (const [action, parameters] of [["system.power", { mode: "shutdown" }], ["files.delete", { items: ["f_1"] }], ["screen.explain", { area: "screen" }], ["clipboard", { op: "read" }], ["type_text", { text: "x" }], ["files.read", {}], ["system.screenshot", { area: "screen" }]] as [string, object][]) {
    const answer = await write({ ...step(action, parameters), schedule: "daily 09:00" });
    refused(answer, 400, "not_by_itself", action);
    assert.match(answer.body.error.message, /Action 2 needs your approval, or it looks/);
    const allowed = await ask<Routine>(me, "POST", "routines", { name: `By hand ${action}`, phrases: [], ...step(action, parameters) });
    assert.equal(allowed.status, 200, `${action} may run when the user is there`);
    // And no time can be given to it later.
    refused(await ask(me, "PUT", `routines/${allowed.body.id}`, { name: "x", phrases: [], ...step(action, parameters), schedule: "daily 09:00" }), 400, "not_by_itself", action);
  }
  refused(await write({ schedule: "at nine" }), 400, "no_time");
  refused(await write({ schedule: "2020-01-01T10:00" }), 400, "time_passed");
  // Every page with routines has to read all of it, so nobody can fill them.
  const LONG = "याद रखना ".repeat(500);
  refused(await write(step("create.note", { title: "x", text: LONG })), 400, "too_long");
  refused(await write(step("create.spreadsheet", { title: "x", sheets: [{ name: "x", columns: ["A"], rows: Array.from({ length: 1_000 }, () => [""]) }] })), 400, "too_long");
  assert.equal((await write({ name: "Long enough", ...step("create.note", { title: "x", text: LONG.slice(0, 3_000) }) })).status, 200);
  // One from before keeps what it has, and grows no more.
  const { rows: [old] } = await server.database.query<{ id: string }>("INSERT INTO routines (user_id, name, steps) VALUES ($1, 'From before', $2) RETURNING id", [me.account.user.id, JSON.stringify([{ action: "create.note", parameters: { title: "x", text: LONG } }])]);
  const same = (await ask<RoutinesPage>(me, "GET", "routines")).body.routines.find(({ id }) => id === old!.id)!;
  assert.equal((await ask(me, "PUT", `routines/${old!.id}`, { name: "Renamed", phrases: [], steps: same.steps })).status, 200);
  refused(await ask(me, "PUT", `routines/${old!.id}`, { name: "Renamed", phrases: [], steps: [...same.steps, steps[0]] }), 400, "too_long");
  for (const name of ["Long enough", "Renamed"]) await server.database.query("DELETE FROM routines WHERE user_id = $1 AND name = $2", [me.account.user.id, name]);
  refused(await write({ steps: [] }), 400, "bad_request");
  refused(await write({ steps: Array.from({ length: 21 }, () => steps[0]) }), 400, "bad_request");

  // PUT writes all of it: without a time, it runs only when the user says so.
  const { body: changed } = await ask<Routine>(me, "PUT", `routines/${work.id}`, { name: "Work", phrases: [], steps: [steps[1]] });
  assert.deepEqual(changed, { id: work.id, name: "Work", phrases: [], steps: [steps[1]] });
  await knows(me, 'You have just changed the routine "Work" yourself, with 1 action.');
  const { body: other } = await ask<Routine>(me, "POST", "routines", { name: "Evening", phrases: [], steps });
  refused(await ask(me, "PUT", `routines/${other.id}`, { name: "work", phrases: [], steps }), 409, "taken");
  const { body: page } = await ask<RoutinesPage>(me, "GET", "routines");
  fits("routines_page", page);
  assert.deepEqual(page.routines.filter(({ name }) => !name.startsWith("By hand")).map(({ name }) => name), ["Evening", "Work"]);

  assert.equal((await ask(me, "DELETE", `routines/${other.id}`)).status, 204);
  await knows(me, 'You have just deleted the routine "Evening" yourself.');
  refused(await ask(me, "DELETE", `routines/${other.id}`), 404, "not_found");
  refused(await ask(me, "PUT", `routines/${other.id}`, { name: "x", phrases: [], steps }), 404, "not_found");
  me.type("Which routines do I have?");
  await eventually(() => assert.match(acting.voice.sessions.at(-1)!.options.context, /The user's routines[^\n]*"Work"/));
  assert.doesNotMatch(acting.voice.sessions.at(-1)!.options.context, /Evening/);
  await server.database.query("INSERT INTO routines (user_id, name, steps) SELECT $1, 'Routine ' || i, '[]' FROM generate_series(1, 50) i", [me.account.user.id]);
  refused(await write({}), 409, "full");
  assert.equal(await lines(me), 0);
  me.close();
});

test("a routine runs by a click as it does by voice, and says what has come of it", async () => {
  const [me, pc] = await acting.user({ turns: () => [{ say: "Yes." }] });
  me.type("Hello.");
  await me.until("answer.panel");
  acting.helpers = { live: async (asked) => { asked.spent("openrouter", { model: "mock", input: { text: 1_000_000, audio: 0, cached_text: 0, cached_audio: 0 }, output: { text: 0, audio: 0 } }); return { say: "Gold is up, says Mint.", sources: [{ title: "Mint", url: "https://livemint.com/" }], found: true }; } };
  pc.answers["app.open"] = ({ parameters }) => (parameters["name"] === "Spotify" ? { code: "not_found", summary: "No app called Spotify was found on this PC." } : { summary: "Opened Outlook." });
  const make = async (name: string, ...steps: [string, object][]): Promise<string> => (await ask<Routine>(me, "POST", "routines", { name, phrases: [], steps: steps.map(([action, parameters]) => ({ action, parameters })) })).body.id;
  const run = async (id: string): Promise<RoutineRan> => { const { status, body } = await ask<RoutineRan>(me, "POST", `routines/${id}/run`); assert.equal(status, 200, JSON.stringify(body)); fits("routine_ran", body); return body; };

  const good = await run(await make("Morning", ["app.open", { name: "Outlook" }], ["web.live_answer", { question: "gold news" }], ["reminders", { op: "list" }]));
  assert.deepEqual(good, { ok: true, summary: "The routine Morning ran: all 3 actions worked. Gold is up, says Mint. There are no reminders and no timers." });
  assert.deepEqual(pc.asked.map(({ action, source, unattended, untrusted_content }) => [action, source, unattended, untrusted_content]), [["app.open", "routine", undefined, false]]);
  await eventually(async () => assert.deepEqual((await acting.activity(me)).items.map(({ source, action, code }) => [source, action, code]).sort(), [["routine", "app.open", "done"], ["routine", "reminders", "done"], ["routine", "routines", "done"], ["routine", "web.live_answer", "done"]]));
  await knows(me, 'You have just clicked on "Run now". The routine Morning ran: all 3 actions worked.');
  const { rows: [paid] } = await server.database.query<{ inr: string; outside: boolean }>("SELECT (SELECT cost_inr FROM usage_daily WHERE user_id = $1) AS inr, (SELECT outside_text FROM conversations WHERE user_id = $1) AS outside", [me.account.user.id]);
  assert.ok(Number(paid!.inr) > 90, "what it costs counts for the one who has clicked");
  assert.equal(paid!.outside, false, "no word of the page is in the conversation");
  // It has used up the money of this user for the day.
  const again = await make("Evening", ["app.open", { name: "Outlook" }]);
  await server.database.query("UPDATE usage_daily SET cost_inr = 100 WHERE user_id = $1", [me.account.user.id]);
  refused(await ask(me, "POST", `routines/${again}/run`), 403, "cap");
  await server.database.query("UPDATE usage_daily SET cost_inr = 0 WHERE user_id = $1", [me.account.user.id]);

  const half = await run(await make("Half", ["app.open", { name: "Spotify" }], ["app.open", { name: "Outlook" }]));
  assert.deepEqual(half, { ok: false, summary: "The routine Half ran: 1 of 2 actions worked. No app called Spotify was found on this PC." });

  // Something in it waits for a yes on the card.
  let answer: (outcome: "once") => void;
  pc.answers["files.delete"] = (request) => { answer = pc.asks(request, "Move one file to the Recycle Bin?"); return undefined; };
  const waits = await run(await make("Clean", ["files.delete", { items: ["f_1"] }]));
  assert.deepEqual(waits, { ok: false, summary: "The routine Clean is not done yet: 1 action still needs your approval on the card, by holding the button." });
  await knows(me, 'You have just made the routine "Clean" yourself, with 1 action.'); // nothing has come of it yet
  answer!("once");
  pc.result(pc.asked.at(-1)!.id, { summary: "Moved 1 file to the Recycle Bin." });
  await knows(me, 'You have just clicked on "Run now". The routine Clean ran: its action worked.');
  await eventually(async () => assert.ok((await acting.activity(me)).items.some(({ action, summary }) => action === "routines" && /Clean ran/.test(summary))));

  await server.database.query("UPDATE settings SET value = value || '{\"actions\": false}' WHERE key = 'features'");
  refused(await ask(me, "POST", `routines/${again}/run`), 503, "not_now");
  await server.database.query("UPDATE settings SET value = value || '{\"actions\": true}' WHERE key = 'features'");
  me.close();
  await eventually(async () => refused(await ask(me, "POST", `routines/${again}/run`), 409, "pc_offline"));
  await server.database.query("UPDATE subscriptions SET ends_at = now() WHERE user_id = $1", [me.account.user.id]);
  refused(await ask(me, "POST", `routines/${again}/run`), 403, "plan_ended");
  assert.equal(pc.asked.length, 4, "nothing of it has reached the PC");
});

test("a routine that runs again and again does not search for videos without end", async () => {
  const [me, pc] = await acting.user({ turns: () => [{ say: "Yes." }] });
  let searched = 0;
  acting.helpers = { video: async () => { searched += 1; return { url: "https://www.youtube.com/watch?v=Umqb9KENgmk", title: "Song" }; } };
  const { body: { id } } = await ask<Routine>(me, "POST", "routines", { name: "Songs", phrases: [], steps: Array.from({ length: 12 }, () => ({ action: "web.search_play", parameters: { query: "song", where: "youtube", play: true } })) });
  for (let i = 0; i < 2; i += 1) assert.equal((await ask<RoutineRan>(me, "POST", `routines/${id}/run`)).body.ok, true);
  assert.equal(searched, 20);
  assert.deepEqual(pc.asked.slice(-5).map(({ action }) => action), ["web.open", ...Array.from({ length: 4 }, () => "web.search_play")], "the others open the results");
  me.close();
});

test("whoever deletes what was said still hears how something has ended, and the next conversation knows it", async () => {
  const [me, pc] = await acting.user({ turns: [[{ call: "files_delete", args: { items: ["f_1"] } }, { say: "Please approve it." }], [{ say: "Yes." }], [{ call: "app_open", args: { name: "Chrome" } }, { say: "It is open." }], [{ heard: "Delete them." }, { call: "files_delete", args: { items: ["f_2"] } }, { say: "Please approve it." }], [{ say: "They are gone." }]] });
  let answer: (outcome: "once") => void = () => undefined;
  pc.answers["files.delete"] = (request) => { answer = pc.asks(request, "Move the old invoices to the Recycle Bin?"); return undefined; };
  const forget = async (): Promise<void> => assert.equal((await ask(me, "DELETE", "conversations")).status, 204);
  const approve = (): void => { answer("once"); pc.result(pc.asked.at(-1)!.id, { summary: "Moved 12 files to the Recycle Bin." }); };
  me.type("Delete the old invoices.");
  await me.until("answer.panel");
  await forget();
  me.type("Hello.");
  await me.until("answer.panel", ({ text }) => text === "Yes.");
  approve();
  await me.until("answer.panel", ({ text }) => text === "Moved 12 files to the Recycle Bin.");
  await knows(me, "Moved 12 files to the Recycle Bin.");

  // It was still being done, so the typed words had no answer yet.
  let opened: () => void = () => undefined;
  pc.answers["app.open"] = () => new Promise((resolve) => { opened = () => resolve({ summary: "Opened Google Chrome." }); });
  me.type("Open Chrome.");
  await eventually(() => assert.equal(pc.asked.at(-1)!.action, "app.open"));
  await forget();
  opened();
  await me.until("answer.panel", ({ text }) => text === "Opened Google Chrome.");

  // By voice, the assistant says it, in a conversation of its own.
  await me.ready();
  me.say();
  await me.replied();
  await forget();
  approve();
  me.start("announcement", (await me.until("announce")).announcement_id);
  await me.until("caption", ({ text }) => text === "They are gone.");
  assert.match(acting.voice.sessions.at(-1)!.asked.at(-1)!.text, /Moved 12 files to the Recycle Bin/);
  me.close();
});

test("nobody waits for a routine that takes long, nobody changes more in a minute than a person can, and the end still reaches the assistant", async () => {
  const own = await startActing(undefined, undefined, { routineMs: 60, changes: 4, looks: undefined });
  try {
    const [me, pc] = await own.user({ turns: () => [{ say: "Yes." }] });
    const on = <T>(method: string, path: string, body?: unknown): Promise<Answer<T>> => call<T>(own.server, method, `/v1/${path}`, body, me.account.tokens.access_token);
    me.type("Hello.");
    await me.until("answer.panel");
    pc.answers["app.open"] = async () => { await wait(200); return { summary: "Opened Outlook." }; };
    const { body: { id } } = await on<Routine>("POST", "routines", { name: "Slow", phrases: [], steps: [{ action: "app.open", parameters: { name: "Outlook" } }] });
    assert.deepEqual((await on<RoutineRan>("POST", `routines/${id}/run`)).body, { ok: false, summary: "The routine Slow is still going on. The page Activity shows how it ends." });
    await eventually(async () => assert.ok((await own.activity(me)).items.some(({ summary }) => summary === "The routine Slow ran: its action worked.")));
    await eventually(async () => assert.deepEqual((await own.server.database.query("SELECT text FROM messages WHERE text LIKE 'You have just clicked on%'")).rows, [{ text: 'You have just clicked on "Run now". The routine Slow ran: its action worked.' }]));

    for (let i = 0; i < 2; i += 1) assert.equal((await on("POST", "memories", { text: `Fact ${i}` })).status, 200);
    refused(await on<Wrong>("POST", "memories", { text: "One more" }), 429, "too_many_requests");
    assert.equal((await on<FactsPage>("GET", "memories")).body.facts.length, 2, "looking is no change");
    // To read a whole list is work, and a page wants it only when something has changed.
    for (const [list, most] of [["routines", 30], ["reminders", 60]] as const) {
      for (let i = 0; i < most; i += 1) assert.equal((await on("GET", list)).status, 200);
      refused(await on<Wrong>("GET", list), 429, "too_many_requests", list);
    }
    assert.equal((await on("GET", "memories")).status, 200);
    const [other] = await own.user({ turns: () => [{ say: "Yes." }] });
    assert.equal((await call(own.server, "POST", "/v1/memories", { text: "Mine" }, other.account.tokens.access_token)).status, 200, "each has their own count");
    for (const one of [me, other]) one.close();
  } finally { await own.server.stop(); }
});

test("the long list of one user keeps nobody else waiting", async () => {
  // There is one thread for everybody, so others get their turn in between.
  let [others, over] = [0, false];
  const turn = (): void => { others += 1; if (!over) setImmediate(turn); };
  setImmediate(turn);
  const busy = (ms: number): number => { const from = performance.now(); while (performance.now() - from < ms); return ms; };
  assert.deepEqual(await inTurns(Array.from({ length: 20 }, () => 4), busy), Array.from({ length: 20 }, () => 4));
  over = true;
  assert.ok(others >= 8, `${others} times`);

  // What was written in Roman letters once is not written again with every request.
  const word = (): string => Array.from({ length: 4 }, () => "कखगचजटडतदनपबमरलसह"[Math.floor(Math.random() * 17)]! + "ािीुूेैोौं"[Math.floor(Math.random() * 10)]!).join("");
  const texts = Array.from({ length: 40 }, () => Array.from({ length: 400 }, word).join(" "));
  const time = (): [number, string[]] => { const from = performance.now(); const all = texts.map(inRoman); return [performance.now() - from, all]; };
  const [[first, one], [second, two]] = [time(), time()];
  assert.deepEqual(one, two);
  assert.ok(second < first / 5, `${first} ms, and then ${second} ms`);

  // To make a clock for a time zone takes longer than all the rest of it. 200 reminders that come every day need over a thousand times.
  const { DateTimeFormat } = Intl;
  let made = 0;
  Intl.DateTimeFormat = new Proxy(DateTimeFormat, { construct: (target, args) => { made += 1; return new target(...(args as [])); } });
  try { for (let i = 0; i < 200; i += 1) assert.ok(nextAfter("2026-12-01T09:00", "daily", "Asia/Kolkata", new Date(Date.now() + i * 3_600_000))); } finally { Intl.DateTimeFormat = DateTimeFormat; }
  assert.ok(made <= 1, `${made} were made`);
  // Nobody fills the memory with names of zones, and a zone that was left out works again.
  for (let i = 0; i < 2 ** 7; i += 1) assert.ok(localOf(new Date(), [..."Asia/Kolkata"].map((letter, at) => (i & (1 << at) ? letter.toUpperCase() : letter.toLowerCase())).join("")));
  assert.equal(localOf(new Date("2026-12-25T04:54:00Z"), INDIA), "2026-12-25T10:24");
});

test("nobody reaches the lists of somebody else, and without a sign-in nobody reaches any", async () => {
  const [me, other] = [await user(), await user()];
  const { body: reminder } = await ask<Reminder>(me, "POST", "reminders", { text: "Mine", when: inHours(2) });
  const { body: fact } = await ask<Fact>(me, "POST", "memories", { text: "Mine alone" });
  const { body: routine } = await ask<Routine>(me, "POST", "routines", { name: "Mine", phrases: [], steps: [{ action: "system.lock", parameters: {} }] });
  const before = JSON.stringify([(await ask(me, "GET", "reminders")).body, (await ask(me, "GET", "memories")).body, (await ask(me, "GET", "routines")).body]);
  for (const [method, path, body] of [
    ["PATCH", `reminders/${reminder.id}`, { text: "Taken" }], ["PATCH", `reminders/${reminder.id}`, { snooze_minutes: 5 }], ["DELETE", `reminders/${reminder.id}`], ["PATCH", `memories/${fact.id}`, { text: "Taken" }], ["DELETE", `memories/${fact.id}`],
    ["PUT", `routines/${routine.id}`, { name: "Taken", phrases: [], steps: [{ action: "system.lock", parameters: {} }] }], ["DELETE", `routines/${routine.id}`], ["POST", `routines/${routine.id}/run`],
  ] as [string, string, object?][]) refused(await ask(other, method, path, body), 404, "not_found", `${method} ${path}`);
  for (const path of ["reminders", "memories", "routines"]) assert.doesNotMatch(JSON.stringify((await ask(other, "GET", path)).body), /Mine/);
  assert.equal((await ask(other, "DELETE", "memories")).status, 204);
  assert.equal((await ask(other, "DELETE", "activity")).status, 204);
  assert.equal((await ask(other, "DELETE", "conversations")).status, 204);
  assert.equal(JSON.stringify([(await ask(me, "GET", "reminders")).body, (await ask(me, "GET", "memories")).body, (await ask(me, "GET", "routines")).body]), before);
  for (const [method, path] of [["GET", "reminders"], ["POST", "memories"], ["DELETE", "memories"], ["DELETE", "activity"], ["DELETE", "conversations"], ["POST", `routines/${routine.id}/run`]] as const) {
    assert.equal((await call(server, method, `/v1/${path}`, method === "POST" ? { text: "x" } : undefined)).status, 401, `${method} ${path}`);
  }
  for (const one of [me, other]) one.close();
});

test("the app hears once that a list has changed, whoever has changed it", async () => {
  const me = await user({ turns: [[{ heard: "Remind me of the bank, and remember that I like tea." }, { call: "reminders", args: { op: "create", text: "Bank", duration: 900 } }, { call: "memory", args: { op: "remember", text: "The user likes tea" } }, { say: "Yes." }]] });
  const told = (): PersonalChangedWhat[] => me.line.received.flatMap((one) => (one.type === "personal.changed" ? [one.what] : []));
  /** What comes in the next moment, and nothing of before. */
  const during = async (work: () => Promise<unknown>): Promise<string[]> => { await wait(200); const from = told().length; await work(); await wait(350); return told().slice(from).sort(); };
  assert.deepEqual(await during(async () => { await me.ready(); me.say(); await me.replied(); }), ["memories", "reminders"], "by voice");
  assert.deepEqual(await during(() => Promise.all([1, 2, 3].map((n) => ask(me, "POST", "memories", { text: `Fact ${n}` })))), ["memories"], "several at once are one");
  const { body: { coming: [bank] } } = await ask<RemindersPage>(me, "GET", "reminders");
  assert.deepEqual(await during(() => ask(me, "GET", "reminders")), []);
  assert.deepEqual(await during(() => ask(me, "PATCH", `reminders/${bank!.id}`, { text: "The bank" })), ["reminders"]);
  const upcoming = me.line.received.filter(({ type }) => type === "reminders.upcoming").length;
  assert.deepEqual(await during(async () => { me.line.send({ type: "reminder.shown", reminder_id: bank!.id, due_at: bank!.due_at }); }), ["reminders"], "it has come");
  assert.equal(me.line.received.filter(({ type }) => type === "reminders.upcoming").length, upcoming, "which the PC knows best");
  assert.deepEqual((await ask<RemindersPage>(me, "GET", "reminders")).body.past.map(({ text }) => text), ["The bank"]);

  // The clock runs a routine that is there for one time, and it is gone.
  const lock = { name: "Lock", phrases: [], steps: [{ action: "system.lock", parameters: {} }] };
  assert.deepEqual(await during(() => ask(me, "POST", "routines", { ...lock, schedule: inHours(1) })), ["routines"]);
  assert.deepEqual(await during(async () => { await server.database.query("UPDATE routines SET next_run = now() - interval '1 second' WHERE user_id = $1", [me.account.user.id]); await server.app.actions!.look(); }), ["routines"]);
  assert.deepEqual((await ask<RoutinesPage>(me, "GET", "routines")).body.routines, []);
  assert.deepEqual(await during(() => call(server, "PATCH", "/v1/me", { time_zone: "Europe/London" }, me.account.tokens.access_token)), ["reminders", "routines"], "the same moment is another time now");

  // Nobody gets it later: whoever comes back asks for the lists anyway.
  const box = new Outbox();
  const { id } = box.add({ type: "usage", usage: { voice_seconds_left_today: 1, top_up_seconds_left: 0, typed_messages_left_today: 1 } });
  box.add({ type: "personal.changed", what: "routines" });
  assert.deepEqual(box.since(id).messages, []);
  me.close();
  await wait(50);
  await ask(me, "POST", "memories", { text: "While nobody was there" });
  await wait(300);
  const line = await connect(server, me.account, undefined, 2);
  assert.ok(!line.received.some(({ type }) => type === "personal.changed"));
  line.socket.close();
});

test("an app that knows none of this goes on as before", async () => {
  // One from before the actions gets nothing that it has not asked for. One with them reads over what it does not know.
  const old = await user({ turns: [[{ say: "Hello." }]] }, 0);
  await ask(old, "POST", "memories", { text: "I like tea" });
  await wait(250);
  assert.ok(!old.line.received.some(({ type }) => type === "personal.changed"));
  const { settings } = await old.until("welcome");
  assert.deepEqual([settings.reply_length, settings.greeting_weather, settings.greeting_news, settings.greeting_pc], ["normal", true, false, true]);
  // It sends only the settings that it knows, and the others stay.
  await call(server, "PATCH", "/v1/me", { reply_length: "short", greeting_news: true, greeting_weather: false, greeting_pc: false }, old.account.tokens.access_token);
  const { body } = await call<{ settings: Record<string, unknown> }>(server, "PATCH", "/v1/me", { humour: "serious" }, old.account.tokens.access_token);
  assert.deepEqual([body.settings["humour"], body.settings["reply_length"], body.settings["greeting_weather"], body.settings["greeting_news"], body.settings["greeting_pc"]], ["serious", "short", false, true, false]);
  refused(await call(server, "PATCH", "/v1/me", { reply_length: "tiny" }, old.account.tokens.access_token), 400, "bad_request");
  old.close();
});

test("the page Activity can be emptied, and only one's own", async () => {
  const [me, other] = [await user(), await user()];
  for (const one of [me, other]) { one.line.send({ type: "activity.report", action: "files.open", summary: "Opened a file.", code: "done" }); await eventually(async () => assert.equal(await lines(one), 1)); }
  const answer = await ask(me, "DELETE", "activity");
  assert.deepEqual([answer.status, answer.body], [204, undefined]);
  assert.deepEqual([await lines(me), await lines(other)], [0, 1]);
  for (const one of [me, other]) one.close();
});

test("nothing of what stands in the lists gets into the log, also when the database refuses it", async () => {
  const me = await user();
  await server.database.query("ALTER TABLE memories ADD CONSTRAINT no_secret CHECK (text <> 'Forbidden thing')");
  const { status, body } = await ask(me, "POST", "memories", { text: "Forbidden thing" });
  assert.deepEqual([status, body.error.code], [500, "server_error"]);
  me.close();
  const all = server.log.join("");
  assert.match(all, /"route":"\/v1\/routines\/:id\/run"/);
  assert.doesNotMatch(all, /Forbidden thing|green tea|the bank|Tablets|work day|PIN is|Spotify|Gold is up|"dropped"/i);
});
