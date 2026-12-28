import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ActionResult } from "../../shared/generated/typescript/protocol.ts";
import { Facts, isSecret } from "../src/actions/facts.ts";
import { bestOf, meansAll } from "../src/actions/match.ts";
import { isNamedBy, isYes, siteOf, wantsEnter } from "../src/actions/outside.ts";
import { lasting, Reminders } from "../src/actions/reminders.ts";
import { Routines } from "../src/actions/routines.ts";
import { addressOf } from "../src/actions/sites.ts";
import { localOf, momentOf, nextAfter, nextRun, readSchedule, spoken } from "../src/actions/when.ts";
import { beginsDictation, endsDictation } from "../src/conversation/dictation.ts";
import { isNo } from "../src/conversation/stop-words.ts";
import { cleanUp } from "../src/jobs/jobs.ts";
import { FakePc } from "./helpers/pc.ts";
import { connect, pc, signedIn, startServer, type TestServer, wait } from "./helpers/server.ts";
import { choose, type Chooser, Talker } from "./helpers/talk.ts";
import { createMockVoice, type MockVoice, type Script } from "./standins/voice.ts";

const INDIA = "Asia/Kolkata";
/** 10:24 on a Friday in India. */
const NOW = new Date("2026-12-25T04:54:00Z");

let server: TestServer;
let voice: MockVoice;
let chooser: Chooser;
before(async () => {
  server = await startServer({}, { voices: { pick: (...a) => chooser.pick(...a), report: (...a) => chooser.report(...a), write: (...a) => chooser.write(...a), voiceId: (...a) => chooser.voiceId(...a) } });
  await server.database.query("UPDATE settings SET value = value || '{\"typed_chat\": true, \"voice\": true, \"actions\": true}' WHERE key = 'features'");
});
after(() => server.stop());
const script = (turns: Script): void => {
  voice = createMockVoice(turns);
  chooser = choose(voice);
};

let number = 0;
const someone = async (): Promise<string> => (await signedIn(server, `personal-${(number += 1)}@example.com`, pc())).user.id;
const eventually = async (check: () => Promise<void> | void): Promise<void> => {
  for (let tries = 0; ; tries += 1) try { return await check(); } catch (error) { if (tries > 150) throw error; await wait(10); }
};
const said = ({ ok, code, summary }: ActionResult): [boolean, string, string] => [ok, code, summary];

test("times are read as the user's clock shows them, and repeated ones keep to it", () => {
  assert.equal(localOf(NOW, INDIA), "2026-12-25T10:24");
  assert.equal(momentOf("2026-12-25T16:00", INDIA)?.toISOString(), "2026-12-25T10:30:00.000Z");
  assert.equal(momentOf("2026-12-25 16:00:30", INDIA)?.toISOString(), "2026-12-25T10:30:00.000Z");
  for (const wrong of ["2026-02-30T10:00", "tomorrow", "2026-12-25", "2026-12-25T24:10", "2026-12-25T16:00Z"]) assert.equal(momentOf(wrong, INDIA), undefined, wrong);
  // In New York, 2:30 does not exist on the 14th of March, and 1:30 comes twice on the 7th of November.
  assert.equal(momentOf("2027-03-14T02:30", "America/New_York")?.toISOString(), "2027-03-14T07:30:00.000Z");
  assert.equal(momentOf("2027-11-07T01:30", "America/New_York")?.toISOString(), "2027-11-07T05:30:00.000Z");
  const next = (begins: string, repeat: Parameters<typeof nextAfter>[1], after = NOW, zone = INDIA): string => localOf(nextAfter(begins, repeat, zone, after)!, zone);
  assert.deepEqual([next("2026-12-20T09:00", "daily"), next("2026-12-25T18:00", "daily"), next("2026-12-25T18:00", "weekdays", new Date("2026-12-25T13:00:00Z")), next("2026-12-01T10:00", "weekly"), next("2024-02-29T08:00", "yearly")],
    ["2026-12-26T09:00", "2026-12-25T18:00", "2026-12-28T18:00", "2026-12-29T10:00", "2027-02-28T08:00"]);
  // The last day of a month stays the last one, and does not wander to the 28th for good.
  assert.deepEqual([next("2026-01-31T08:00", "monthly", new Date("2027-02-05T00:00:00Z")), next("2026-01-31T08:00", "monthly", new Date("2027-03-05T00:00:00Z"))], ["2027-02-28T08:00", "2027-03-31T08:00"]);
  // Nine in the morning stays nine in the morning when the clocks change.
  assert.equal(next("2027-03-12T09:00", "daily", new Date("2027-03-14T00:00:00Z"), "America/New_York"), "2027-03-14T09:00");
  const run = (text: string): string | undefined => { const plan = readSchedule(text); const at = plan && nextRun(plan, INDIA, NOW); return at && localOf(at, INDIA); };
  assert.deepEqual(["daily 09:00", "weekdays 9:05", "mon,thu 18:30", "Saturday 10:00", "2026-12-25T10:34", "2020-01-01T10:00", "at nine", "daily 25:00", "mon,xyz 10:00"].map(run),
    ["2026-12-26T09:00", "2026-12-28T09:05", "2026-12-28T18:30", "2026-12-26T10:00", "2026-12-25T10:34", undefined, undefined, undefined, undefined]);
  assert.deepEqual(["2026-12-25T16:00", "2026-12-26T00:05", "2026-12-24T09:00", "2027-01-01T16:00"].map((local) => spoken(momentOf(local, INDIA)!, INDIA, NOW)), ["today at 4:00 PM", "tomorrow at 12:05 AM", "yesterday at 9:00 AM", "Friday, 1 January 2027, 4:00 PM"]);
  assert.deepEqual([600, 5_400, 45, 3_601].map(lasting), ["10 minutes", "1 hour 30 minutes", "45 seconds", "1 hour 1 second"]);
});

test("what the user means is found in any order and in both scripts, and several are a question", () => {
  const all = ["Call the bank", "Collect the parcel from the gate", "Meera ka birthday", "बिजली का बिल भरना है", "Call Rahul"];
  const find = (asked: string): string[] => bestOf(asked, all, (text) => text);
  assert.deepEqual([find("bank"), find("the parcel one"), find("bijli bill"), find("Meera's birthday"), find("call Rahul"), find("dentist"), find("")], [["Call the bank"], ["Collect the parcel from the gate"], ["बिजली का बिल भरना है"], ["Meera ka birthday"], ["Call Rahul"], [], []]);
  assert.deepEqual(find("call"), ["Call the bank", "Call Rahul"]);
  assert.deepEqual(["all", "all my reminders", "sab kuch", "everything"].map(meansAll), [true, true, true, true]);
  assert.deepEqual(["all bills", "bank", ""].map(meansAll), [false, false, false]);
});

test("a reminder is set, listed, put off and cancelled, and its results say what is true", async () => {
  const changed: string[] = [];
  const reminders = new Reminders(server.database, (userId) => changed.push(userId));
  const me = await someone();
  const act = (wish: Parameters<Reminders["act"]>[2], now = new Date()): Promise<ActionResult> => reminders.act(me, INDIA, wish, now);
  const later = localOf(new Date(Date.now() + 5 * 60 * 60_000), INDIA);
  assert.deepEqual(said(await act({ op: "create", text: "Call the bank", when: "2026-12-25T16:00" }, NOW)), [true, "done", "The reminder is set for today at 4:00 PM."]);
  assert.deepEqual(said(await act({ op: "create", when: later })), [false, "failed", "Nothing was set, because it is not clear what to remind the user of. Ask them."]);
  assert.match((await act({ op: "create", text: "x" })).summary, /time is missing/);
  assert.match((await act({ op: "create", text: "x", when: "2020-01-01T10:00" })).summary, /already passed/);
  assert.match((await act({ op: "create", text: "x", when: "four" })).summary, /"four" is no date/);
  assert.match((await act({ op: "create", text: "Tablets", when: "2026-12-20T09:00", repeat: "daily" }, NOW)).summary, /^The reminder is set for tomorrow at 9:00 AM, and then daily\.$/);
  assert.deepEqual(said(await act({ op: "create", duration: 600 })), [true, "done", "The timer runs for 10 minutes."]);
  assert.equal(changed.length, 3);

  const list = await act({ op: "list" }, NOW);
  assert.equal(list.summary, "There are 2 reminders and 1 timer, 1 for today.");
  assert.deepEqual(list.data["reminders"], [{ text: "Call the bank", when: "2026-12-25T16:00" }, { text: "Tablets", when: "2026-12-26T09:00", repeat: "daily" }]);
  assert.deepEqual((await act({ op: "cancel", text: "dentist" })).code, "not_found");
  assert.deepEqual((await act({ op: "cancel" })).code, "needs_choice");
  assert.deepEqual(said(await act({ op: "cancel", text: "the timer" })), [true, "done", "The timer is cancelled."]);
  assert.match((await act({ op: "cancel", text: "bank wala reminder" }, NOW)).summary, /^The reminder "Call the bank" for today at 4:00 PM is cancelled\.$/);
  assert.match((await act({ op: "snooze", text: "tablets", duration: 1_800 })).summary, /^It comes again /);
  assert.equal((await act({ op: "cancel", text: "all" })).ok, true);
  assert.deepEqual((await act({ op: "list" })).summary, "There are no reminders and no timers.");
  // Nobody can touch what belongs to somebody else.
  const other = await someone();
  await reminders.act(other, INDIA, { op: "create", text: "Mine", duration: 60 });
  assert.equal((await act({ op: "cancel", text: "mine" })).code, "not_found");
  // A slip cannot fill the database.
  await server.database.query("INSERT INTO reminders (user_id, kind, text, due_at) SELECT $1, 'timer', '', now() + interval '1 hour' FROM generate_series(1, 200)", [me]);
  assert.match((await act({ op: "create", duration: 60 })).summary, /already 200 reminders/);
});

test("the PC hears what is due, and what it has shown is over or moves on to its next time", async () => {
  const reminders = new Reminders(server.database, () => undefined);
  const me = await someone();
  await server.database.query(
    `INSERT INTO reminders (user_id, kind, text, due_at, repeat, begins) VALUES ($1, 'reminder', 'Once', now() - interval '20 minutes', NULL, NULL), ($1, 'reminder', 'Every day', now() - interval '1 minute', 'daily', (now() AT TIME ZONE 'Asia/Kolkata') - interval '1 minute'),
       ($1, 'timer', '', now() + interval '90 seconds', NULL, NULL), ($1, 'reminder', 'Next month', now() + interval '30 days', NULL, NULL), ($1, 'reminder', 'Long ago', now() - interval '3 days', NULL, NULL)`, [me]);
  const due = await reminders.upcoming(me);
  assert.deepEqual(due.map(({ text, kind }) => [text, kind]), [["Once", "reminder"], ["Every day", "reminder"], ["", "timer"]]);
  assert.ok(Math.abs(due[0]!.in_seconds + 1_200) < 5 && Math.abs(due[2]!.in_seconds - 90) < 5);
  const [once, daily] = due as [typeof due[0], typeof due[0]];
  assert.equal(await reminders.justShown(me, once!.reminder_id), undefined, "nobody has seen it yet, so it can't be read out");
  await reminders.shown(me, once!.reminder_id, once!.due_at);
  await reminders.shown(me, daily!.reminder_id, daily!.due_at);
  await reminders.shown(me, daily!.reminder_id, daily!.due_at); // twice changes nothing
  await reminders.shown(me, "not-an-id", daily!.due_at);
  assert.deepEqual([(await reminders.justShown(me, once!.reminder_id))?.late, (await reminders.justShown(me, daily!.reminder_id))?.late], [true, false]);
  const left = await reminders.upcoming(me);
  assert.deepEqual(left.map(({ text }) => text), ["", "Every day"]);
  assert.ok(Math.abs(left[1]!.in_seconds - (24 * 3600 - 60)) < 90, "tomorrow at the same time");
  // The one that has just come is the one that is put off, also if it has moved on.
  const snoozed = await reminders.act(me, INDIA, { op: "snooze" });
  assert.ok(["Once", "Every day"].includes(String(snoozed.data["text"])), JSON.stringify(snoozed));
  await reminders.answer(me, once!.reminder_id, "snooze", 5);
  assert.ok(Math.abs((await reminders.upcoming(me)).find(({ text }) => text === "Once")!.in_seconds - 300) < 5);
  const other = await someone();
  await reminders.answer(other, once!.reminder_id, "snooze", 60);
  assert.ok(Math.abs((await reminders.upcoming(me)).find(({ text }) => text === "Once")!.in_seconds - 300) < 5, "nobody else can move it");
  // What is over is deleted after 30 days, and what is still to come is not.
  await server.database.query("UPDATE reminders SET created_at = now() - interval '40 days', shown_at = CASE WHEN state = 'done' THEN now() - interval '40 days' END WHERE user_id = $1", [me]);
  await cleanUp(server.database);
  const { rows } = await server.database.query<{ text: string }>("SELECT text FROM reminders WHERE user_id = $1 ORDER BY text", [me]);
  assert.deepEqual(rows.map(({ text }) => text), ["", "Every day", "Next month", "Once"]);
});

test("facts are kept, found and forgotten, and secrets never get in", async () => {
  const facts = new Facts(server.database);
  const me = await someone();
  const act = (op: "remember" | "recall" | "forget" | "list", text?: string): Promise<ActionResult> => facts.act(me, { op, ...(text === undefined ? {} : { text }) }, true);
  assert.equal((await act("remember", "Meera's birthday is on 2 January")).ok, true);
  assert.equal((await act("remember", "meera's birthday is on 2 January.")).summary, "That is remembered already.");
  assert.equal((await act("remember", "Car service is due on the 15th")).ok, true);
  assert.equal((await act("remember", "Meera likes jasmine tea")).ok, true);
  assert.equal((await act("remember", " ")).ok, false);
  for (const secret of ["My PIN is 4821", "my password is tiger", "wifi ka password hai tiger", "my card 4111 1111 1111 1111", "My PAN is ABCDE1234F", "aadhaar number 1234 5678 9012", "ATM pin 9911", "मेरा पिन 4421 है", "passport number M1234567",
    // People say it in every order.
    "The user's wifi password: hunter2", "Mera wifi ka password tiger hai", "tiger is my Gmail password", "मेरा पासवर्ड शेर है", "The user's ATM PIN is four eight two one", "ATM PIN 48 21", "My PAN is ABCDE 1234 F"]) {
    assert.deepEqual([isSecret(secret), (await act("remember", secret)).code], [true, "not_supported"], secret);
  }
  for (const fine of ["I always forget my PIN", "mera pin code 452001 hai", "My phone number is 9876543210", "Papa ka phone +91 98765 43210", "I park in slot 4812", "I use a password manager", "passport expires in 2031", "Car number is MP09 AB 1234", "I was born in 1990", "I change my password every three months", "I keep my passwords in a notebook", "House number 4812 B"]) assert.equal(isSecret(fine), false, fine);
  assert.deepEqual((await act("recall", "birthday")).data["facts"], ["Meera's birthday is on 2 January"]);
  assert.equal((await act("recall", "dentist")).code, "not_found");
  assert.equal((await act("forget", "Meera")).code, "needs_choice");
  // The page "Activity" keeps the sentence for 30 days, and there it must not stand again.
  assert.deepEqual([(await act("forget", "jasmine tea"))].map(({ summary, data }) => [summary, data]), [["It is forgotten.", { forgotten: "Meera likes jasmine tea" }]]);
  assert.equal(((await act("list")).data["facts"] as string[]).length, 2);
  assert.deepEqual((await facts.forContext(me)).sort(), ["Car service is due on the 15th", "Meera's birthday is on 2 January"]);
  assert.equal((await act("forget", "everything")).summary, "All 2 things are forgotten.");
});

test("a routine is checked before it is kept, and at a set time only harmless actions may run", async () => {
  let looks = 0;
  const routines = new Routines(server.database, () => { looks += 1; });
  const me = await someone();
  const act = (wish: Parameters<Routines["act"]>[2]): Promise<ActionResult> => routines.act(me, INDIA, wish, NOW);
  const steps = [{ action: "app_open", parameters: '{"name": "Outlook"}' }, { action: "system.volume", parameters: '{"level": 30}' }, { action: "reminders", parameters: '{"op": "list"}' }];
  assert.equal((await act({ op: "create", name: "Start my work day", phrases: ["kaam shuru karo"], steps })).summary, "The routine Start my work day is saved with 3 actions.");
  assert.match((await act({ op: "create", name: "start my work day", steps })).summary, /called start my work day already/);
  assert.match((await act({ op: "create", name: "Bad", steps: [{ action: "shell_run", parameters: "{}" }] })).summary, /no action "shell_run"/);
  assert.match((await act({ op: "create", name: "Bad", steps: [{ action: "system_volume", parameters: '{"level": 500}' }] })).summary, /level must be <= 100/);
  assert.match((await act({ op: "create", name: "Bad", steps: [{ action: "system_volume", parameters: "level 30" }] })).summary, /no JSON object/);
  assert.match((await act({ op: "create", name: "Bad", steps: [{ action: "routines", parameters: '{"op": "run"}' }] })).summary, /cannot run another/);
  assert.match((await act({ op: "create", name: "Bad" })).summary, /at least one action/);
  for (const action of ["system_power", "files_delete", "screen_explain", "clipboard", "type_text", "files_read", "system_screenshot"]) {
    const parameters = { system_power: '{"mode": "shutdown"}', files_delete: '{"items": ["f_1"]}', screen_explain: '{"area": "screen"}', clipboard: '{"op": "read"}', type_text: '{"text": "x"}', files_read: "{}", system_screenshot: '{"area": "screen"}' }[action]!;
    assert.equal((await act({ op: "create", name: "Bad", schedule: "daily 09:00", steps: [{ action, parameters }] })).code, "not_supported", action);
  }
  const lock = await act({ op: "create", schedule: "2026-12-25T10:34", steps: [{ action: "system_lock", parameters: "" }] });
  assert.equal(lock.summary, "The routine system.lock 2026-12-25T10:34 is saved with 1 action. It runs once, today at 10:34 AM.");
  assert.match((await act({ op: "update", name: "work day", schedule: "weekdays 09:00" })).summary, /is changed with 3 actions\. It runs Monday, 28 December 2026, 9:00 AM, and then weekdays 09:00\.$/);
  assert.match((await act({ op: "update", name: "work day", schedule: "noon" })).summary, /"noon" is no time/);
  assert.equal(looks, 3);

  const found = await routines.find(me, "Kaam shuru karo!");
  assert.ok("steps" in found && found.name === "Start my work day");
  assert.equal(((await act({ op: "list" })).data["routines"] as unknown[]).length, 2);
  // Whoever takes one runs it, and one that was to run only once is gone.
  const at = new Date("2026-12-25T05:04:01Z");
  const [mine, nobody] = [await routines.take(at, 60_000), await routines.take(at, 60_000)];
  assert.deepEqual([mine.map(({ routine, late }) => [routine.steps, late]), nobody], [[[[{ action: "system.lock", parameters: {} }], false]], []]);
  const monday = await routines.take(new Date("2026-12-28T04:00:00Z"), 60_000);
  assert.deepEqual(monday.map(({ late }) => late), [true], "the server was off at nine");
  assert.equal((await act({ op: "delete", name: "work" })).summary, "The routine Start my work day is deleted.");
  assert.equal((await act({ op: "delete", name: "work" })).code, "not_found");
});

test("a routine runs its actions in order, by its phrase or by itself, and says what did not work", async () => {
  script({ turns: [
    [{ heard: "Kaam shuru karo" }, { call: "routines", args: { op: "run", name: "kaam shuru karo" } }, { say: "Your day has begun." }], [{ say: "Two reminders for today." }],
  ] });
  const me = await Talker.on(server, "routine@example.com", 2);
  const mine = new FakePc(me.line);
  mine.answers["app.open"] = ({ parameters }) => (parameters["name"] === "Spotify" ? { code: "not_found", summary: "No app called Spotify was found on this PC." } : { summary: "Opened Outlook." });
  const steps = JSON.stringify([{ action: "app.open", parameters: { name: "Outlook" } }, { action: "app.open", parameters: { name: "Spotify" } }, { action: "reminders", parameters: { op: "list" } }]);
  await server.database.query("INSERT INTO routines (user_id, name, phrases, steps) VALUES ($1, 'Work', '{kaam shuru karo}', $2)", [me.account.user.id, steps]);
  await me.ready();
  assert.match(voice.sessions[0]!.options.context, /The user's routines, which run when they say the name or one of the phrases: "Work \(kaam shuru karo\)"/);
  me.say();
  await me.replied();
  assert.deepEqual(mine.wishes, [["app.open", { name: "Outlook" }], ["app.open", { name: "Spotify" }]]);
  assert.deepEqual(mine.asked.map(({ source }) => source), ["routine", "routine"]);
  const { result } = voice.sessions[0]!.results[0]!;
  assert.equal(result.summary, "The routine Work ran: 2 of 3 actions worked. No app called Spotify was found on this PC.");

  // The same by itself. The app lets the assistant speak when it suits.
  await server.database.query("INSERT INTO routines (user_id, name, steps, schedule, next_run) VALUES ($1, 'Morning', $2, 'daily 09:00', now() - interval '1 second')", [me.account.user.id, steps]);
  await server.app.actions!.look();
  const { announcement_id } = await me.until("announce");
  me.start("announcement", announcement_id);
  await me.until("caption", (m) => m.turn === 0 && m.final);
  const order = voice.sessions[0]!.asked[1]!.text;
  assert.match(order, /The routine "Morning" of the user has just run by itself/);
  assert.match(order, /No app called Spotify/);
  assert.ok(!order.includes("Opened Outlook"), "what simply worked is no news");
  const { rows } = await server.database.query<{ source: string; action: string }>("SELECT source, action FROM activity WHERE user_id = $1 ORDER BY id", [me.account.user.id]);
  await eventually(() => assert.equal(rows.filter(({ action, source }) => action === "routines" && source === "routine").length, 1));
  me.close();
});

test("a reminder comes to the PC when it connects and when it changes, and is read out when it was shown", async () => {
  script({ turns: [[{ heard: "Remind me to call the bank in ten minutes." }, { call: "reminders", args: { op: "create", text: "बैंक को call करना है", duration: 600 } }, { say: "I will." }], [{ say: "Time to call the bank." }]] });
  const me = await Talker.on(server, "reminded@example.com", 2);
  assert.deepEqual((await me.until("reminders.upcoming")).reminders, []);
  await me.ready();
  me.say();
  const { reminders: [one] } = await me.until("reminders.upcoming", (m) => m.reminders.length === 1);
  assert.match(one!.text, /^bank ko call karna hai$/i, "in the letters that the user reads");
  assert.ok(Math.abs(one!.in_seconds - 600) < 5);
  await me.replied();
  // Somebody asks for it before it was shown, or for that of somebody else.
  me.start("announcement", one!.reminder_id);
  await me.until("state", (m) => m.state === "idle");
  me.line.send({ type: "reminder.shown", reminder_id: one!.reminder_id, due_at: one!.due_at });
  me.start("announcement", one!.reminder_id);
  await me.until("caption", (m) => m.turn === 0 && m.final);
  assert.match(voice.sessions.at(-1)!.asked.at(-1)!.text, /A timer that the user has set for this has just ended: "बैंक को call करना है"/);
  // An app that was away hears of it when it comes back.
  await server.database.query("INSERT INTO reminders (user_id, kind, text, due_at) VALUES ($1, 'reminder', 'Missed', now() - interval '1 hour')", [me.account.user.id]);
  me.close();
  const again = await connect(server, me.account, undefined, 2);
  assert.deepEqual((await again.next("reminders.upcoming")).reminders.map(({ text }) => text), ["Missed"]);
  again.socket.close();
});

test("small rules: Enter, a yes, a no, dictation, and which address the user has named", () => {
  assert.deepEqual([wantsEnter("Type hello and press enter", "hello"), wantsEnter("Type hello and send it", "Hello"), wantsEnter("yahan likho theek hai aur bhej do", "theek hai"), wantsEnter("hello likh ke एंटर दबाओ", "hello")], [true, true, true, true]);
  assert.deepEqual([wantsEnter("Type: I will send the file by evening.", "I will send the file by evening."), wantsEnter("Type hello", "hello"), wantsEnter("Please write that I will send it tomorrow, and that I am sorry for the delay", "I shall do it tomorrow. Sorry for the delay.")], [false, false, false]);
  for (const yes of ["Yes.", "Yes, please.", "haan ji", "हाँ, कर दो", "Sure, sir", "ठीक है", "Save it"]) assert.equal(isYes(yes), true, yes);
  for (const no of ["Yes, but make it green tea", "Yesterday", "No", "haan lekin baad mein", ""]) assert.equal(isYes(no), false, no);
  for (const no of ["No.", "No, thanks", "nahi, mat karo".replace(", mat karo", ""), "मत करो", "Don't do it"]) assert.equal(isNo(no), true, no);
  assert.equal(isNo("No, use the other folder"), false);
  for (const words of ["Type what I say.", "Type whatever I say from now on", "Start dictation", "Jo main bolun woh type karo", "जो मैं बोल रहा हूँ वो लिखो"]) assert.equal(beginsDictation(words), true, words);
  for (const words of ["Type: I will send the file by evening.", "Write what I say in a letter", "Jo file maine boli thi woh type karo"]) assert.equal(beginsDictation(words), false, words);
  assert.deepEqual([endsDictation("Okay, stop typing now."), endsDictation("typing बंद कर दो।"), endsDictation("Stop typing errors from happening")], [true, true, false]);

  assert.deepEqual([siteOf("https://gist.github.com/x"), siteOf("https://www.example.co.in/"), siteOf("file:///C:/x"), siteOf("https://192.168.1.1/"), siteOf("javascript:alert(1)"), siteOf("https://localhost/")], ["github", "example", undefined, undefined, undefined, undefined]);
  assert.deepEqual([isNamedBy("https://github.com/", "GitHub kholo"), isNamedBy("https://github.com/a/b?c=d", "GitHub kholo"), isNamedBy("https://example.com/list", "open example.com/list"), isNamedBy("https://evil.example/", "open GitHub")], [true, false, true, false]);
  assert.deepEqual([addressOf("Gmail"), addressOf("the YouTube website"), addressOf("example.in"), addressOf("Bank of Dharwad"), addressOf("constructor")], ["https://mail.google.com/", "https://www.youtube.com/", "https://example.in", undefined, undefined]);
});
