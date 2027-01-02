import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ActionResult } from "../../shared/generated/typescript/protocol.ts";
import { Facts, isSecret } from "../src/actions/facts.ts";
import { bestOf, find as findIn, meansAll } from "../src/actions/match.ts";
import { domainOf, siteOf } from "../src/actions/address.ts";
import { isNamedBy, isSaidBy, isYes, wantsEnter } from "../src/actions/outside.ts";
import { lasting, Reminders } from "../src/actions/reminders.ts";
import { Routines } from "../src/actions/routines.ts";
import { addressOf, isKnownSite } from "../src/actions/sites.ts";
import { localOf, momentOf, nextAfter, nextRun, readSchedule, scheduleInWords, secondsIn, spoken, timeInWords, withoutTimes } from "../src/actions/when.ts";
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
  assert.deepEqual(["all", "all my reminders", "sab kuch", "everything", "सब"].map((asked) => meansAll(asked)), [true, true, true, true, true]);
  assert.deepEqual(["all bills", "bank", ""].map((asked) => meansAll(asked)), [false, false, false]);
  // What fits only by half is not what was meant (7.6, rule 4).
  const find_ = (asked: string, texts: string[]): object => findIn(asked, texts, (text) => text);
  assert.deepEqual(find_("dentist appointment", ["Appointment at the bank"]), { sure: [], near: ["Appointment at the bank"] });
  assert.deepEqual(find_("call mummy", ["Call Rahul"]), { sure: [], near: ["Call Rahul"] });
  assert.deepEqual(find_("bank appointment", ["Appointment at the bank"]), { sure: ["Appointment at the bank"], near: [] });
});

test("lengths and times of day are found in what people say", () => {
  assert.deepEqual(["the ten-minute timer", "10 minute timer", "das minute wala timer", "timer for 1 hour 30 minutes", "half an hour", "एक घंटे वाला टाइमर", "45 sec", "दस मिनट", "the bank", "at 4 o'clock"].map(secondsIn),
    [600, 600, 600, 5_400, 1_800, 3_600, 45, 600, undefined, undefined]);
  assert.deepEqual(["my four o'clock reminder", "9 pm tablets", "chaar baje wala bank", "10:30 call", "बैंक वाला चार बजे", "2 dozen eggs"].map((text) => withoutTimes(text).replace(/\s+/g, " ").trim()),
    ["my reminder", "tablets", "wala bank", "call", "बैंक वाला", "2 dozen eggs"]);
});

test("times are said to the user as people say them", () => {
  assert.deepEqual(["2026-12-25T16:00", "2026-12-26T09:05", "2027-01-01T20:30", "soon"].map((local) => [timeInWords(local, INDIA, NOW, false), timeInWords(local, INDIA, NOW, true)]), [
    ["today at 4:00 PM", "आज शाम 4:00 बजे"], ["tomorrow at 9:05 AM", "कल सुबह 9:05 बजे"], ["Friday, 1 January 2027, 8:30 PM", "1 January को रात 8:30 बजे"], ["soon", "soon"],
  ]);
  assert.deepEqual(["daily 09:00", "weekdays 9:05", "mon,thu 18:30", "Saturday 13:00", "2026-12-25T10:34", "at nine"].map((plan) => [scheduleInWords(plan, INDIA, NOW, false), scheduleInWords(plan, INDIA, NOW, true)]), [
    ["every day at 9:00 AM", "रोज़ सुबह 9:00 बजे"], ["every weekday at 9:05 AM", "Monday से Friday सुबह 9:05 बजे"], ["every Monday and Thursday at 6:30 PM", "हर Monday और Thursday शाम 6:30 बजे"], ["every Saturday at 1:00 PM", "हर Saturday दोपहर 1:00 बजे"],
    ["once, today at 10:34 AM", "एक बार, आज सुबह 10:34 बजे"], ["at nine", "at nine"],
  ]);
});

test("a reminder is set, listed, put off and cancelled, and its results say what is true", async () => {
  const changed: string[] = [];
  const reminders = new Reminders(server.database, (userId) => changed.push(userId));
  const me = await someone();
  const act = (wish: Parameters<Reminders["act"]>[2], now = new Date()): Promise<ActionResult> => reminders.act(me, INDIA, wish, now);
  const later = localOf(new Date(Date.now() + 5 * 60 * 60_000), INDIA);
  assert.deepEqual(said(await act({ op: "create", text: "Call the bank", when: "2026-12-25T16:00" }, NOW)), [true, "done", "The reminder is set for today at 4:00 PM."]);
  assert.deepEqual(said(await act({ op: "create", when: later })), [false, "needs_choice", "Nothing was set yet, because it is not clear what to remind the user of. Ask them."]);
  assert.match((await act({ op: "create", text: "x" })).summary, /time is missing/);
  assert.match((await act({ op: "create", text: "x", when: "2020-01-01T10:00" })).summary, /already passed/);
  assert.match((await act({ op: "create", text: "x", when: "four" })).summary, /"four" is no date/);
  assert.match((await act({ op: "create", text: "Tablets", when: "2026-12-20T09:00", repeat: "daily" }, NOW)).summary, /^The reminder is set for tomorrow at 9:00 AM, and then daily\.$/);
  assert.deepEqual(said(await act({ op: "create", duration: 600 })), [true, "done", "The timer runs for 10 minutes."]);
  assert.equal(changed.length, 3);

  const list = await act({ op: "list" }, NOW);
  assert.equal(list.summary, "There are 2 reminders and 1 timer, 1 for today.");
  assert.deepEqual((list.data["reminders"] as Record<string, unknown>[]).map(({ ref, ...one }) => (assert.match(String(ref), /^r_[0-9a-f]{8}$/), one)), [
    { kind: "reminder", text: "Call the bank", when: "2026-12-25T16:00" }, { kind: "reminder", text: "Tablets", when: "2026-12-26T09:00", repeat: "daily" },
  ]);
  assert.deepEqual((list.data["timers"] as Record<string, unknown>[]).map(({ set_for }) => set_for), ["10 minutes"]);
  assert.deepEqual((await act({ op: "cancel", text: "dentist" })).code, "not_found");
  assert.deepEqual((await act({ op: "cancel" })).code, "needs_choice");
  assert.deepEqual(said(await act({ op: "cancel", text: "the timer" })), [true, "done", "The timer is cancelled."]);
  assert.match((await act({ op: "cancel", text: "bank wala reminder" }, NOW)).summary, /^The reminder "Call the bank" for today at 4:00 PM is cancelled\.$/);
  assert.equal((await act({ op: "snooze", text: "tablets", duration: 1_800 }, NOW)).summary, '"Tablets" comes tomorrow at 9:30 AM now, and no longer tomorrow at 9:00 AM.');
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

test("the reminder or timer that is meant is found, and what only comes near is a question", async () => {
  const reminders = new Reminders(server.database, () => undefined);
  type Act = Parameters<Reminders["act"]>[2];
  /** Somebody with these reminders and timers, on the morning of 25 December. */
  const having = async (...all: Act[]): Promise<(wish: Act, now?: Date) => Promise<ActionResult>> => {
    const me = await someone();
    for (const one of all) assert.ok((await reminders.act(me, INDIA, { ...one, op: "create" }, NOW)).ok);
    // The clock of the database is another one.
    await server.database.query("UPDATE reminders SET created_at = $2 WHERE user_id = $1", [me, NOW]);
    return (wish, now = NOW) => reminders.act(me, INDIA, wish, now);
  };
  const left = async (act: (wish: Act) => Promise<ActionResult>): Promise<string[]> => {
    const { data } = await act({ op: "list" });
    return [...(data["reminders"] as { text: string }[]), ...(data["timers"] as { text?: string; set_for: string }[])].map((one) => one.text ?? (one as { set_for: string }).set_for);
  };
  const cancel = (text: string, more: Partial<Act> = {}): Act => ({ op: "cancel", text, ...more });
  const tablets = { op: "create", text: "Heart tablets", when: "2026-12-25T21:00", repeat: "daily" } as const;

  // "All" means all of that kind.
  for (const [asked, stays] of [["all timers", ["Heart tablets"]], ["all my timers", ["Heart tablets"]], ["saare timer", ["Heart tablets"]], ["सारे टाइमर", ["Heart tablets"]], ["all timer", ["Heart tablets"]], ["all reminders", ["10 minutes", "20 minutes"]], ["sab reminder", ["10 minutes", "20 minutes"]], ["everything", []]] as const) {
    const act = await having(tablets, { op: "create", duration: 600 }, { op: "create", duration: 1_200 });
    assert.ok((await act(cancel(asked))).ok, asked);
    assert.deepEqual(await left(act), stays, asked);
  }

  // One timer without a name is meant by whatever says "timer", and one of several by how long it runs or by its reference.
  for (const asked of ["the timer", "10 minute timer", "ten-minute timer", "das minute wala timer", "timer for 10 minutes", "the first timer"]) {
    const act = await having({ op: "create", duration: 600 }, { op: "create", text: "Pay the rent", when: "2026-12-30T18:00" });
    assert.equal((await act(cancel(asked))).summary, "The timer is cancelled.", asked);
  }
  const two = await having({ op: "create", duration: 600 }, { op: "create", duration: 1_200 }, { op: "create", duration: 2_400, text: "Rice" });
  const which = await two(cancel("the timer"));
  assert.deepEqual([which.code, (which.data["options"] as { set_for: string }[]).map(({ set_for }) => set_for)], ["needs_choice", ["10 minutes", "20 minutes", "40 minutes"]]);
  assert.equal((await two(cancel("the first timer"))).code, "needs_choice");
  assert.ok((await two(cancel("20 minute timer"))).ok);
  assert.ok((await two(cancel("timer", { duration: 600 }))).ok);
  assert.ok((await two(cancel((which.data["options"] as { ref: string }[])[2]!.ref))).ok);
  assert.deepEqual(await left(two), []);
  const tea = await having({ op: "create", duration: 600, text: "Tea" });
  assert.equal((await tea(cancel("the pasta timer"))).code, "needs_choice", "it has another name");

  // Half of the words are not enough: nothing is cancelled, and the user is asked.
  for (const [there, asked] of [["Appointment at the bank", "the dentist appointment"], ["Call Rahul", "call mummy"], ["Pay the electricity bill", "water bill"], ["Take the heart tablets", "vitamin tablets"]] as const) {
    const act = await having({ op: "create", text: there, when: "2026-12-25T16:00" });
    const result = await act(cancel(asked));
    assert.deepEqual([result.code, result.summary.includes("Ask whether it is meant"), await left(act)], ["needs_choice", true, [there]], asked);
  }

  // The time tells two of the same words apart, and one at another time is only near.
  const twice = await having({ op: "create", text: "Take the tablets", when: "2026-12-25T13:00" }, { op: "create", text: "Take the tablets", when: "2026-12-25T21:00" });
  assert.match((await twice(cancel("tablets", { when: "2026-12-25T21:00" }))).summary, /for today at 9:00 PM is cancelled/);
  const rent = await having({ op: "create", text: "Pay the rent", when: "2026-12-30T18:00" });
  assert.deepEqual([(await rent(cancel("", { when: "2026-12-25T16:00" }))).code, (await rent(cancel("reminder", { when: "2026-12-25T18:00" }))).code], ["needs_choice", "needs_choice"]);
  assert.ok((await rent(cancel("reminder", { when: "2026-12-30T00:00" }))).ok, "a day without a time");

  // "Today's tablets" does not mean those of tomorrow, and whoever ends a series hears that it was one.
  const daily = await having(tablets);
  const skipped = await daily(cancel("tablets", { when: "2026-12-25T21:00" }));
  assert.deepEqual([skipped.summary, skipped.data["tell"]], ['Only the one for today at 9:00 PM is left out. "Heart tablets" comes again tomorrow at 9:00 PM, and then daily.', true]);
  const ended = await daily(cancel("tablets"));
  assert.deepEqual([ended.summary, ended.data["tell"], await left(daily)], ['The reminder "Heart tablets" is cancelled for good. It came daily.', true, []]);

  // To push something back never makes it earlier.
  const bank = await having({ op: "create", text: "Call the bank", when: "2026-12-25T16:00" });
  const later = await bank({ op: "snooze", text: "bank", duration: 1_800 });
  assert.deepEqual([later.summary, later.data["tell"]], ['"Call the bank" comes today at 4:30 PM now, and no longer today at 4:00 PM.', true]);
  assert.match((await bank({ op: "snooze", text: "bank", when: "2026-12-26T09:00" })).summary, /comes tomorrow at 9:00 AM now/);
  assert.equal((await bank({ op: "snooze" })).code, "needs_choice", "nothing has come, so it is not clear what is meant");
  // Every weekday begins on one, also when that is said on a Friday evening.
  assert.match((await bank({ op: "create", text: "Stand-up", when: "2026-12-26T09:00", repeat: "weekdays" })).summary, /set for Monday, 28 December 2026, 9:00 AM, and then every weekday/);
});

test("the PC hears what is due, and what it has shown is over or moves on to its next time", async () => {
  const reminders = new Reminders(server.database, () => undefined);
  const me = await someone();
  await server.database.query(
    `INSERT INTO reminders (user_id, kind, text, due_at, repeat, begins) VALUES ($1, 'reminder', 'Once', now() - interval '20 minutes', NULL, NULL), ($1, 'reminder', 'Every day', now() - interval '1 minute', 'daily', (now() AT TIME ZONE 'Asia/Kolkata') - interval '1 minute'),
       ($1, 'timer', '', now() + interval '90 seconds', NULL, NULL), ($1, 'reminder', 'Next month', now() + interval '30 days', NULL, NULL), ($1, 'reminder', 'Long ago', now() - interval '3 days', NULL, NULL)`, [me]);
  const due = await reminders.upcoming(me);
  assert.deepEqual(due.slice(0, 3).map(({ text, kind }) => [text, kind]), [["Once", "reminder"], ["Every day", "reminder"], ["", "timer"]]);
  assert.ok(Math.abs(due[0]!.in_seconds + 1_200) < 5 && Math.abs(due[2]!.in_seconds - 90) < 5);
  const [once, daily] = due as [typeof due[0], typeof due[0]];
  assert.equal(await reminders.justShown(me, once!.reminder_id), undefined, "nobody has seen it yet, so it can't be read out");
  await reminders.shown(me, once!.reminder_id, once!.due_at);
  await reminders.shown(me, daily!.reminder_id, daily!.due_at);
  await reminders.shown(me, daily!.reminder_id, daily!.due_at); // twice changes nothing
  await reminders.shown(me, "not-an-id", daily!.due_at);
  assert.deepEqual([(await reminders.justShown(me, once!.reminder_id))?.late, (await reminders.justShown(me, daily!.reminder_id))?.late], [true, false]);
  const left = await reminders.upcoming(me);
  assert.deepEqual(left.map(({ text }) => text), ["", ...Array.from({ length: 7 }, () => "Every day")]);
  assert.ok(Math.abs(left[1]!.in_seconds - (24 * 3600 - 60)) < 90, "tomorrow at the same time");
  // The one that has just come is the one that is put off, also if it has moved on.
  const snoozed = await reminders.act(me, INDIA, { op: "snooze" });
  assert.match(snoozed.summary, /^"(?:Once|Every day)" comes again /);
  await reminders.answer(me, once!.reminder_id, "snooze", 5);
  assert.ok(Math.abs((await reminders.upcoming(me)).find(({ text }) => text === "Once")!.in_seconds - 300) < 5);
  const other = await someone();
  await reminders.answer(other, once!.reminder_id, "snooze", 60);
  assert.ok(Math.abs((await reminders.upcoming(me)).find(({ text }) => text === "Once")!.in_seconds - 300) < 5, "nobody else can move it");
  // What is over is deleted after 30 days, and what is still to come is not.
  await server.database.query("UPDATE reminders SET created_at = now() - interval '40 days', shown_at = CASE WHEN state = 'done' THEN now() - interval '40 days' END, due_at = CASE WHEN state = 'done' THEN now() - interval '40 days' ELSE due_at END WHERE user_id = $1", [me]);
  await cleanUp(server.database);
  const { rows } = await server.database.query<{ text: string }>("SELECT text FROM reminders WHERE user_id = $1 ORDER BY text", [me]);
  assert.deepEqual(rows.map(({ text }) => text), ["", "Every day", "Next month", "Once"]);
});

test("the PC knows every time of the next days, so that one for every day also comes without a connection", async () => {
  const reminders = new Reminders(server.database, () => undefined);
  const me = await someone();
  const soon = localOf(new Date(Date.now() + 60 * 60_000), INDIA);
  await reminders.act(me, INDIA, { op: "create", text: "Tablets", when: soon, repeat: "daily" });
  await reminders.act(me, INDIA, { op: "create", text: "Rent", when: soon, repeat: "monthly" });
  await reminders.act(me, INDIA, { op: "create", text: "Once", when: soon });
  const due = await reminders.upcoming(me);
  assert.deepEqual([due.length, due.filter(({ text }) => text === "Tablets").length, due.filter(({ text }) => text === "Rent").length], [9, 7, 1]);
  const [first, second, ...rest] = due.filter(({ text }) => text === "Tablets");
  assert.deepEqual([second!.in_seconds - first!.in_seconds, new Set([first, second, ...rest].map((one) => one!.due_at)).size, second!.reminder_id], [86_400, 7, first!.reminder_id]);
  // After three days without a connection, it goes on with the next day.
  for (const one of [first!, second!, rest[0]!]) await reminders.shown(me, one.reminder_id, one.due_at);
  assert.equal((await reminders.upcoming(me)).filter(({ text }) => text === "Tablets").length, 7);
});

test("cancelling everything for today leaves tomorrow's tablets alone, and all alarms do not mean the rent", async () => {
  const reminders = new Reminders(server.database, () => undefined);
  const me = await someone();
  const today = localOf(new Date(), INDIA).slice(0, 10);
  const soon = localOf(new Date(Date.now() + 20 * 60_000), INDIA);
  if (!soon.startsWith(today)) return; // twenty minutes before midnight, nothing is left of today
  await reminders.act(me, INDIA, { op: "create", text: "Tablets", when: soon, repeat: "daily" });
  await reminders.act(me, INDIA, { op: "create", text: "Water the plants", when: soon, repeat: "weekly" });
  await reminders.act(me, INDIA, { op: "create", text: "Call the bank", when: soon });
  const all = await reminders.act(me, INDIA, { op: "cancel", text: "all reminders", when: `${today}T00:00` });
  assert.deepEqual([all.ok, all.data["tell"], all.summary], [true, true, '1 reminder is cancelled. Of those that come again and again, only this one time is left out: "Tablets", "Water the plants".']);
  assert.deepEqual((await reminders.upcoming(me)).filter(({ text, due_at }) => text !== "Tablets" || localOf(new Date(due_at), INDIA).startsWith(today)), []);
  assert.equal((await reminders.upcoming(me)).filter(({ text }) => text === "Tablets").length, 6, "from tomorrow on");

  await reminders.act(me, INDIA, { op: "create", text: "Wake up", when: soon });
  const alarms = await reminders.act(me, INDIA, { op: "cancel", text: "all alarms" });
  assert.deepEqual([alarms.code, (alarms.data["options"] as unknown[]).length], ["needs_choice", 3]);
  const good = await reminders.act(me, INDIA, { op: "cancel", text: "all reminders" });
  assert.deepEqual([good.data["tell"], good.summary], [true, 'All 3 reminders are cancelled for good, also what came again and again: "Tablets", "Water the plants".']);
  // The day can stand in the words alone.
  for (const text of ["all my reminders for today", "all today's reminders", "all reminders today", "today's reminders", "aaj ke saare reminders", "आज के सारे रिमाइंडर"]) {
    const you = await someone();
    await reminders.act(you, INDIA, { op: "create", text: "Tablets", when: soon, repeat: "daily" });
    await reminders.act(you, INDIA, { op: "create", text: "Call the bank", when: soon });
    await reminders.act(you, INDIA, { op: "create", text: "Rent", when: localOf(new Date(Date.now() + 3 * 86_400_000), INDIA) });
    assert.equal((await reminders.act(you, INDIA, { op: "cancel", text })).summary, '1 reminder is cancelled. Of those that come again and again, only this one time is left out: "Tablets".', text);
    assert.equal((await reminders.upcoming(you)).filter(({ text }) => text === "Rent").length, 1, text);
  }
  await reminders.act(me, INDIA, { op: "create", text: "Alarm", when: soon });
  await reminders.act(me, INDIA, { op: "create", text: "Wake up, second time", when: soon });
  assert.equal((await reminders.act(me, INDIA, { op: "cancel", text: "all alarms" })).summary, "All 2 reminders are cancelled.");
});

test("a daily one that comes after days without the PC is said aloud, and can be put off", async () => {
  const reminders = new Reminders(server.database, () => undefined);
  const me = await someone();
  // Every day, and it was due a minute ago. The server still waits for the one of three days ago, or already for tomorrow's.
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const day = 86_400_000;
  for (const [text, waits] of [["Tablets", -3 * day], ["Walk", day]] as const) {
    const { data } = await reminders.act(me, INDIA, { op: "create", text, when: localOf(new Date(at.getTime() + 7 * day), INDIA), repeat: "daily" });
    const { rows } = await server.database.query<{ id: string }>("UPDATE reminders SET begins = $3, due_at = $4 WHERE user_id = $1 AND text = $2 RETURNING id", [me, text, localOf(new Date(at.getTime() - 5 * day), INDIA), new Date(at.getTime() + waits)]);
    const { id } = rows[0]!;
    assert.ok(id.startsWith(String(data["ref"]).slice(2)));
    await reminders.shown(me, id, at.toISOString());
    const now = await reminders.justShown(me, id);
    assert.deepEqual([now?.text, now?.for.getTime()], [text, at.getTime()]);
    const again = await reminders.act(me, INDIA, { op: "snooze", text });
    assert.match(again.summary, /^"\w+" comes again today|^"\w+" comes again tomorrow at 12:0/);
    // A PC that comes back gets the one of today as well, though it was missed.
    await server.database.query("UPDATE reminders SET due_at = $2 WHERE id = $1", [id, new Date(at.getTime() - 3 * day)]);
    assert.equal((await reminders.upcoming(me)).filter((one) => one.reminder_id === id)[0]?.due_at, at.toISOString());
    // A time that is none of its own is not taken.
    await reminders.shown(me, id, new Date(at.getTime() + 7 * 60_000).toISOString());
    assert.equal((await reminders.justShown(me, id))?.for.getTime(), at.getTime());
  }
});

test("one that was put off without a connection comes only once, also if the clock of the PC is wrong", async () => {
  const reminders = new Reminders(server.database, () => undefined);
  const HOUR = 3_600_000;
  for (const behind of [0, 7 * HOUR, -20 * 60_000]) {
    const me = await someone();
    // Three hours ago it came, five seconds later the user put it off for ten minutes, and it came again. Now the connection is back.
    const due = new Date(Date.now() - 3 * HOUR);
    const { rows: [row] } = await server.database.query<{ id: string }>("INSERT INTO reminders (user_id, kind, text, due_at) VALUES ($1, 'reminder', 'Call the bank', $2) RETURNING id", [me, due]);
    const answered = new Date(due.getTime() + 5_000);
    const onThePc = new Date(answered.getTime() + 10 * 60_000 - behind).toISOString();
    await reminders.shown(me, row!.id, due.toISOString(), behind);
    await reminders.answer(me, row!.id, "snooze", 10, answered);
    await reminders.shown(me, row!.id, onThePc, behind);
    assert.deepEqual(await reminders.upcoming(me), [], `behind by ${behind}`);
  }
  // A time that is another one does not count as shown.
  const me = await someone();
  const { rows: [row] } = await server.database.query<{ id: string }>("INSERT INTO reminders (user_id, kind, text, due_at) VALUES ($1, 'reminder', 'x', now() + interval '1 hour') RETURNING id", [me]);
  await reminders.shown(me, row!.id, "no date");
  await reminders.shown(me, row!.id, new Date().toISOString());
  assert.equal((await reminders.upcoming(me)).length, 1);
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
    "The user's wifi password: hunter2", "Mera wifi ka password tiger hai", "tiger is my Gmail password", "मेरा पासवर्ड शेर है", "The user's ATM PIN is four eight two one", "ATM PIN 48 21", "My PAN is ABCDE 1234 F",
    // And they have other words for it.
    "The user's MPIN is 482193", "Mpin 4821", "ATM code is 4821", "wifi ka pass sunshine hai", "Wi-Fi key is sunshine2020", "locker code 4821", "मेरा एमपिन 482193 है", "Door ka code 4821 hai"]) {
    assert.deepEqual([isSecret(secret), (await act("remember", secret)).code], [true, "not_supported"], secret);
  }
  for (const fine of ["I always forget my PIN", "mera pin code 452001 hai", "My phone number is 9876543210", "Papa ka phone +91 98765 43210", "I park in slot 4812", "I use a password manager", "passport expires in 2031", "Car number is MP09 AB 1234", "I was born in 1990", "I change my password every three months", "I keep my passwords in a notebook", "House number 4812 B", "I like the code of this project", "My house key is with Meera", "I have a bus pass"]) assert.equal(isSecret(fine), false, fine);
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
  const long = await act({ op: "create", name: "Bad", steps: [{ action: "create_note", parameters: JSON.stringify({ title: "x", text: "याद रखना ".repeat(500) }) }] });
  assert.deepEqual([long.code, /too long for a routine/.test(long.summary)], ["not_supported", true]);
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
  const [here, away] = [(): boolean => true, (): boolean => false];
  // The PC is not back yet after a new start of the server, so it waits for a moment.
  assert.deepEqual(await routines.take(at, 60_000, away), { taken: [], waits: true });
  const [mine, nobody] = [await routines.take(at, 60_000, here), await routines.take(at, 60_000, here)];
  assert.deepEqual([mine.taken.map(({ routine, late }) => [routine.steps, late]), mine.waits, nobody.taken], [[[[{ action: "system.lock", parameters: {} }], false]], false, []]);
  const monday = await routines.take(new Date("2026-12-28T04:00:00Z"), 60_000, away);
  assert.deepEqual(monday.taken.map(({ late }) => late), [true], "nobody was there at nine, and now it would only surprise");
  // What comes only near is not run, changed or deleted.
  for (const op of ["delete", "update"] as const) assert.equal((await act({ op, name: "the work of Rahul", schedule: "" })).code, "needs_choice");
  assert.ok("ok" in (await routines.find(me, "start the game")), "to start something is not what tells it apart");
  // In another time zone, nine o'clock is another moment.
  await act({ op: "update", name: "work day", schedule: "daily 09:00" });
  await routines.moved(me, "Europe/London", new Date("2026-12-28T04:00:00Z"));
  assert.equal((await routines.all(me)).find(({ name }) => name === "Start my work day")!.next_run!.toISOString(), "2026-12-28T09:00:00.000Z");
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

test("whose page it is says the whole address, and not only its name", () => {
  assert.deepEqual(["https://mail.google.com/x", "https://www.irctc.co.in/", "https://irctc.xyz/", "https://a.b.example.org/", "f_1"].map(domainOf), ["google.com", "irctc.co.in", "irctc.xyz", "example.org", undefined]);
  assert.deepEqual(["https://www.irctc.co.in/nget", "https://docs.google.com/x", "https://irctc.xyz/", "https://google.com.evil.example/", "https://icicibank.com/"].map(isKnownSite), [true, true, false, false, false]);
  assert.deepEqual([["https://bankofdharwad.com/", "Open the Bank of Dharwad site"], ["https://example.in/", "example dot in kholo"], ["https://www.example.in/", "open www.example.in"], ["https://example.in/a", "open example.in"], ["https://example.in/a", "open https://example.in/a"]].map(([address, words]) => isSaidBy(address!, words!)), [false, true, true, false, true]);
});

test("small rules: Enter, a yes, a no, dictation, and which address the user has named", () => {
  assert.deepEqual([wantsEnter("Type hello and press enter", "hello"), wantsEnter("Type hello and send it", "Hello"), wantsEnter("yahan likho theek hai aur bhej do", "theek hai"), wantsEnter("hello likh ke एंटर दबाओ", "hello")], [true, true, true, true]);
  assert.deepEqual([wantsEnter("Type: I will send the file by evening.", "I will send the file by evening."), wantsEnter("Type hello", "hello"), wantsEnter("Please write that I will send it tomorrow, and that I am sorry for the delay", "I shall do it tomorrow. Sorry for the delay.")], [false, false, false]);
  for (const yes of ["Yes.", "Yes, please.", "haan ji", "हाँ, कर दो", "Sure, sir", "ठीक है", "Save it", "Yes, that's right.", "Yes, remember that.", "Yes, go ahead.", "Okay, yes.", "Haan, theek hai.", "Haan, yaad rakho.", "हाँ, सही है।", "जी हाँ, याद रख लीजिए।".replace("लीजिए", "लो")]) assert.equal(isYes(yes), true, yes);
  for (const no of ["Yes, but make it green tea", "Yesterday", "No", "haan lekin baad mein", "", "Yes, but not that.", "Yes, tell Rahul as well.", "Right, no.", "Haan, nahi", "That is a good one", "Ok so what does the letter say?"]) assert.equal(isYes(no), false, no);
  const everything = "Shall I cancel all reminders and timers?";
  for (const [question, yes] of [["Shall I cancel all reminders?", "Yes, cancel them."], ["Shall I cancel all reminders?", "Yes, cancel all reminders."], ["क्या मैं सारे reminders cancel कर दूँ?", "Haan, cancel kar do."], ["क्या मैं सारे reminders cancel कर दूँ?", "हाँ, हटा दो।"], ["Shall I forget everything that I remember about you?", "Yes, forget everything."], ["क्या मैं आपके बारे में सब कुछ भूल जाऊँ?", "हाँ, भूल जाओ।"], [everything, "Yes, all of them."]] as const) assert.equal(isYes(yes, question), true, yes);
  for (const [question, no] of [["Shall I remember this for good? \"The user likes tea\"", "Yes, cancel it."], ["Shall I cancel all reminders?", "Yes, cancel the bank one."], [everything, "Yes, cancel the timers."], ["Shall I cancel all reminders?", "Cancel."]] as const) assert.equal(isYes(no, question), false, no);
  for (const no of ["No.", "No, thanks", "nahi, mat karo".replace(", mat karo", ""), "मत करो", "Don't do it"]) assert.equal(isNo(no), true, no);
  assert.equal(isNo("No, use the other folder"), false);
  for (const words of ["Type what I say.", "Type whatever I say from now on", "Start dictation", "Jo main bolun woh type karo", "जो मैं बोल रहा हूँ वो लिखो"]) assert.equal(beginsDictation(words), true, words);
  for (const words of ["Type: I will send the file by evening.", "Write what I say in a letter", "Jo file maine boli thi woh type karo"]) assert.equal(beginsDictation(words), false, words);
  assert.deepEqual([endsDictation("Okay, stop typing now."), endsDictation("typing बंद कर दो।"), endsDictation("Stop typing errors from happening")], [true, true, false]);

  assert.deepEqual([siteOf("https://gist.github.com/x"), siteOf("https://www.example.co.in/"), siteOf("file:///C:/x"), siteOf("https://192.168.1.1/"), siteOf("javascript:alert(1)"), siteOf("https://localhost/")], ["github", "example", undefined, undefined, undefined, undefined]);
  assert.deepEqual([isNamedBy("https://github.com/", "GitHub kholo"), isNamedBy("https://github.com/a/b?c=d", "GitHub kholo"), isNamedBy("https://example.com/list", "open example.com/list"), isNamedBy("https://evil.example/", "open GitHub")], [true, false, true, false]);
  assert.deepEqual([addressOf("Gmail"), addressOf("the YouTube website"), addressOf("example.in"), addressOf("Bank of Dharwad"), addressOf("constructor")], ["https://mail.google.com/", "https://www.youtube.com/", "https://example.in", undefined, undefined]);
});
