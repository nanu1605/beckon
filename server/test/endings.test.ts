import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { forTheUser } from "../src/actions/results.ts";
import { type Acting, eventually, startActing } from "./helpers/acting.ts";
import type { FakePc } from "./helpers/pc.ts";
import { wait } from "./helpers/server.ts";
import type { Talker } from "./helpers/talk.ts";
import type { Step } from "./standins/voice.ts";

/**
 * How things end: what the user stops, what fails half-way, what takes long, and what the PC reports when nobody waits any more. What
 * the user hears and reads of it has to be what has really happened (7.6, 10.4). Each of these went wrong once, and was found in the
 * review of Phase 3.
 */
let acting: Acting;
before(async () => { acting = await startActing(); });
after(() => acting.server.stop());

const lines = async (me: Talker): Promise<[string, string, string, string | null][]> => (await acting.activity(me)).items.map(({ action, summary, code, undo_id }) => [action, summary, code, undo_id]);
const panels = (me: Talker): string[] => me.line.received.flatMap((message) => (message.type === "answer.panel" && message.text ? [message.text] : []));
const DELETE: Step = { call: "files_delete", args: { items: ["f_1"] } };
const NEEDS: Step = { say: "That needs your approval first." };

test("whoever wants to stop what waits needs no single right word, spoken or typed", async () => {
  /** What the user says or types while something waits, and what the assistant answers, unless there is nothing to answer. */
  const cases: [string, "spoken" | "typed", waits: "card" | "countdown", stopped: boolean, answered: boolean][] = [
    ["Cancel the shutdown.", "spoken", "countdown", true, true], ["Nahi, cancel kar do.", "spoken", "countdown", true, true], ["Don't shut down.", "spoken", "countdown", true, true], ["Wait!", "spoken", "countdown", true, false], ["No.", "spoken", "countdown", true, false],
    ["cancel", "typed", "countdown", true, false], ["No, don't delete them.", "spoken", "card", true, true], ["कैंसल कर दो।", "spoken", "card", true, true], ["No.", "spoken", "card", true, false], ["cancel", "typed", "card", true, false],
    ["no, leave it", "typed", "card", true, true], ["Wait a minute.", "spoken", "card", false, false], ["Which files are these?", "spoken", "card", false, true],
  ];
  for (const [words, how, waits, stopped, answered] of cases) {
    const what = `${words} (${how}, ${waits})`;
    const [me, pc] = await acting.user({ turns: [
      waits === "card" ? [{ heard: "Delete the old zip." }, DELETE, NEEDS] : [{ heard: "Shut down the PC." }, { call: "system_power", args: { mode: "shutdown" } }, { say: "Shutting down." }],
      ...(answered ? [how === "spoken" ? [{ heard: words }, { say: "All right, it is cancelled." }] : [{ say: "All right, it is cancelled." }]] : how === "spoken" ? [[{ heard: words }, { say: "Never heard." }]] : []), [{ say: "Leaving it." }],
    ] });
    pc.answers["files.delete"] = (request) => { pc.asks(request, "Delete it?"); return undefined; };
    pc.answers["system.power"] = () => ({ summary: "The PC shuts down in 10 seconds.", data: { countdown_seconds: 10 } });
    await me.ready();
    me.say();
    await me.replied();
    if (how === "typed") me.type(words); else me.say();
    if (stopped) await eventually(() => assert.deepEqual(pc.cancelled, [pc.asked[0]!.id], what));
    else {
      if (answered) await me.replied(); else await wait(60);
      assert.deepEqual(pc.cancelled, [], what);
    }
    // The model knows it before it answers.
    if (stopped && answered) assert.equal(acting.results().at(-1)!.code, "cancelled", what);
    if (how === "typed" && !answered) await eventually(() => assert.deepEqual(panels(me), ["All right, I've left it."], what));
    // Or the answer would be asked of the voice of the next one.
    if (how === "typed" && answered) await eventually(() => assert.equal(panels(me).at(-1), "All right, it is cancelled.", what));
    acting.fine();
    me.close();
  }
});

test("a plain cancel also closes a question that came from a click, and a mere no does not", async () => {
  for (const [words, closed] of [["Cancel.", 1], ["Never mind.", 1], ["No.", 0], ["Wait a minute.", 0]] as const) {
    const [me, pc] = await acting.user({ turns: [[{ heard: words }, { say: "All right." }]] });
    await me.ready();
    me.say();
    await me.replied();
    await wait(30);
    assert.deepEqual([pc.closed, pc.cancelled], [closed, []], words);
    me.close();
  }
});

test("after a whole sentence that has cancelled it, nobody says so a second time", async () => {
  for (const [words, said] of [["No, cancel that.", true], ["Cancel.", false]] as const) {
    const [me, pc] = await acting.user({ turns: [[{ heard: "Delete the old zip." }, DELETE, NEEDS], [{ heard: words }, { say: "All right." }], [{ say: "Leaving it." }]] });
    pc.answers["files.delete"] = (request) => { pc.asks(request, "Delete it?"); return undefined; };
    await me.ready();
    me.say();
    await me.replied();
    me.say();
    await eventually(() => assert.equal(pc.cancelled.length, 1));
    pc.result(pc.asked[0]!.id, { code: "cancelled", summary: "The user has cancelled it, so nothing was done." });
    if (said) {
      await me.replied();
      await wait(50);
      assert.ok(!me.kinds().includes("announce"), me.kinds().join(", "));
    } else await me.until("announce");
    me.close();
  }
});

test("what was done is not done again when the voice fails after it, and the user reads what has come of it", async () => {
  const note: Step = { call: "create_note", args: { title: "Shopping", text: "Milk" } };
  for (const how of ["spoken", "typed"] as const) {
    const [me, pc] = await acting.user({ turns: how === "spoken" ? [[{ heard: "Write a note: milk." }, note, { fail: "outage" }]] : [[note, { fail: "outage" }]] });
    pc.answers["create.note"] = () => ({ summary: "The note Shopping is in Documents\\Beckon.", data: { ref: "f_1" } });
    if (how === "spoken") {
      await me.ready();
      me.say();
      assert.match((await me.until("error")).message, /^The note Shopping is in Documents\\Beckon\. My voice has failed/);
    } else {
      me.type("Write a note: milk");
      await eventually(() => assert.deepEqual(panels(me), ["The note Shopping is in Documents\\Beckon."]));
    }
    assert.equal(pc.asked.length, 1, how);
    me.close();
  }
  // What only finds something out can be tried again, and so can what has never begun.
  const [me, pc] = await acting.user({ turns: [[{ heard: "Find the bill." }, { call: "files_find", args: { query: "bill" } }, { fail: "network" }], [{ call: "files_find", args: { query: "bill" } }, { say: "One bill." }]] });
  acting.chooser.patience = 2;
  await me.ready();
  me.say();
  await me.replied();
  assert.deepEqual([pc.asked.length, me.kinds().some((kind) => kind.startsWith("error"))], [2, false]);
  me.close();
});

test("an action that is still going on when the voice fails is told when it has ended", async () => {
  const [me, pc] = await acting.user({ turns: [[{ heard: "Lock it." }, { call: "system_lock" }, { say: "Locked." }], [{ say: "It is locked." }]] });
  let finish: () => void = () => {};
  pc.answers["system.lock"] = ({ id }) => { finish = () => pc.result(id, { summary: "The PC is locked." }); return undefined; };
  await me.ready();
  me.say();
  await eventually(() => assert.equal(pc.asked.length, 1));
  // The company breaks off in the middle.
  const session = acting.voice.sessions[0]! as unknown as { emit(event: string, ...args: unknown[]): void };
  session.emit("error", { kind: "outage", code: "gone", fatal: true });
  session.emit("turn-end");
  await wait(30);
  assert.ok(!me.kinds().some((kind) => kind.startsWith("error")), "nobody knows yet what has come of it");
  finish();
  await me.until("announce");
  me.close();
});

test("the answer to a typed question comes first, and then what the assistant wants to say by itself", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const [me] = await acting.user({ turns: [[() => held, { say: "It is four." }], [{ say: "Time for the tablets." }]] });
  const { rows } = await acting.server.database.query<{ id: string }>("INSERT INTO reminders (user_id, kind, text, due_at, state, shown_at, shown_for) VALUES ($1, 'reminder', 'Tablets', now(), 'done', now(), now()) RETURNING id", [me.account.user.id]);
  me.type("What time is it?");
  await eventually(() => assert.equal(acting.voice.sessions.at(-1)?.asked.length, 1));
  me.start("announcement", rows[0]!.id);
  await wait(50);
  assert.deepEqual([panels(me), acting.voice.sessions.at(-1)!.asked.length], [[], 1], "it waits");
  release();
  await me.until("caption", (message) => message.turn === 0 && message.final);
  assert.deepEqual([panels(me), acting.voice.sessions.at(-1)!.asked.map(({ how }) => how)], [["It is four."], ["typed", "prompt"]]);
  me.close();
});

test("what a PC reports after everybody has given up still corrects the page Activity, and is told", async () => {
  const [me, pc] = await acting.user({ turns: [[{ heard: "Move the photos." }, { call: "files_move_rename", args: { items: [{ from: "f_1", to: "Pictures", to_is: "folder" }] } }, { say: "The PC does not answer." }], [{ say: "They are there." }]] });
  pc.answers["files.move_rename"] = () => undefined;
  await me.ready();
  me.say();
  await me.replied();
  await eventually(async () => assert.deepEqual(await lines(me), [["files.move_rename", "The PC has not answered in time, so it is not known whether it was done.", "timeout", null]]));
  const before = (await acting.activity(me)).items[0]!.activity_id;
  pc.result(pc.asked[0]!.id, { summary: "14 files are in Pictures now.", undo_id: "u_14_abc" });
  await me.until("announce");
  await eventually(async () => assert.deepEqual(await lines(me), [["files.move_rename", "14 files are in Pictures now.", "done", "u_14_abc"]]));
  const added = me.line.received.flatMap((message) => (message.type === "activity.added" ? [message.item] : []));
  assert.deepEqual([added.at(-1)!.activity_id, added.at(-1)!.undo_id], [before, "u_14_abc"], "the same line, so that the app can put it in the place of the old one");
  // The same report once more changes nothing, and nobody can correct the line of somebody else.
  const [stranger, other] = await acting.user({ turns: [] });
  other.result(pc.asked[0]!.id, { summary: "Hacked." });
  pc.result(pc.asked[0]!.id, { code: "failed", summary: "Again." });
  await wait(50);
  assert.deepEqual((await lines(me))[0]![1], "14 files are in Pictures now.");
  assert.deepEqual(await lines(stranger), []);
  me.close();
  stranger.close();
});

test("an action that takes long does not hold up the conversation, and its end is told", async () => {
  for (const how of ["spoken", "typed"] as const) {
    const move: Step = { call: "files_move_rename", args: { items: [{ from: "f_1", to: "D:", to_is: "folder" }] } };
    const [me, pc] = await acting.user({ turns: [how === "spoken" ? [{ heard: "Move the film." }, move, { say: "It is still going on." }] : [move, { say: "It is still going on." }], [{ heard: "Thanks." }, { say: "With pleasure." }], [{ say: "The film is there." }]] });
    pc.answers["files.move_rename"] = () => undefined;
    if (how === "spoken") { await me.ready(); me.say(); } else me.type("Move the film");
    await eventually(() => assert.equal(pc.asked.length, 1));
    const { id } = pc.asked[0]!;
    // The PC says every now and then that it is still at it. In this test, the conversation waits 400 ms for it.
    for (let i = 0; i < 3; i += 1) { await wait(160); me.line.send({ type: "action.progress", request_id: id, done: 0, total: 1 }); }
    await eventually(() => assert.deepEqual([acting.results()[0]!.code, acting.results()[0]!.data["still_going_on"]], ["timeout", true]));
    assert.deepEqual(await lines(me), [], "it has not ended yet");
    if (how === "spoken") { await me.replied(); me.say(); await me.replied(); } else await eventually(() => assert.deepEqual(panels(me), ["It is still going on."]));
    for (let i = 0; i < 2; i += 1) { await wait(160); me.line.send({ type: "action.progress", request_id: id, done: 0, total: 1 }); }
    pc.result(id, { summary: "Film.mp4 is on D: now.", undo_id: "u_1_abc" });
    if (how === "spoken") await me.until("announce"); else await eventually(() => assert.deepEqual(panels(me), ["It is still going on.", "Film.mp4 is on D: now."]));
    await eventually(async () => assert.deepEqual(await lines(me), [["files.move_rename", "Film.mp4 is on D: now.", "done", "u_1_abc"]]));
    assert.deepEqual(pc.cancelled, []);
    acting.fine();
    me.close();
  }
});

test("a routine of which a step waits for the user is not done, a no closes its card, and its end is told", async () => {
  const routine = async (me: Talker): Promise<void> => void await acting.server.database.query("INSERT INTO routines (user_id, name, steps) VALUES ($1, 'Clean up', $2)", [me.account.user.id, JSON.stringify([{ action: "app.open", parameters: { name: "Excel" } }, { action: "files.delete", parameters: { items: ["f_1"] } }])]);
  const RUN: Step[] = [{ heard: "Clean up." }, { call: "routines", args: { op: "run", name: "clean up" } }, NEEDS];
  for (const outcome of ["once", "cancelled"] as const) {
    const [me, pc] = await acting.user({ turns: [RUN, [{ heard: "No." }, { say: "Never heard." }], [{ say: "Your folder is clean." }]] });
    await routine(me);
    let answer: ReturnType<FakePc["asks"]> | undefined;
    pc.answers["files.delete"] = (request) => { answer = pc.asks(request, "Delete it?"); return undefined; };
    await me.ready();
    me.say();
    await me.replied();
    assert.deepEqual([acting.results()[0]!.ok, acting.results()[0]!.code, acting.results()[0]!.data["approval"]], [false, "waiting_for_user", true]);
    const id = pc.asked.find(({ action }) => action === "files.delete")!.id;
    if (outcome === "once") {
      answer!("once");
      pc.result(id, { summary: "Old.zip is in the Recycle Bin." });
      await eventually(() => assert.equal(acting.results().at(-1)!.summary, "The routine Clean up ran: all 2 actions worked."));
    } else {
      me.say();
      await eventually(() => assert.deepEqual(pc.cancelled, [id]));
      answer!("cancelled");
      pc.result(id, { code: "cancelled", summary: "The user has cancelled it, so nothing was done." });
      await eventually(() => assert.equal(acting.results().at(-1)!.data["tell"], true, "one of two is not all"));
    }
    await me.until("announce");
    await eventually(async () => assert.match((await lines(me)).find(([action]) => action === "routines")![1], outcome === "once" ? /all 2 actions worked/ : /1 of 2 actions worked\. You have cancelled it/));
    acting.fine();
    me.close();
  }
});

test("a stop ends a routine, and not only the step that is at work", async () => {
  for (const how of ["spoken", "typed", "shortcut"] as const) {
    const [me, pc] = await acting.user({ turns: [[{ heard: "Start my work day." }, { call: "routines", args: { op: "run", name: "Start my work day" } }, { say: "It ran." }], [{ heard: "Stop." }, { say: "Never heard." }]] });
    const steps = ["Outlook", "Excel", "Teams", "Spotify"].map((name) => ({ action: "app.open", parameters: { name } }));
    await acting.server.database.query("INSERT INTO routines (user_id, name, steps) VALUES ($1, 'Start my work day', $2)", [me.account.user.id, JSON.stringify(steps)]);
    const opened: unknown[] = [];
    pc.answers["app.open"] = async ({ parameters: { name } }) => {
      if (name === "Excel") {
        if (how === "spoken") me.say();
        if (how === "typed") me.type("stop");
        // What the PC has begun, it brings to its end.
        await wait(100);
      }
      // Only the PC hears the shortcut.
      if (name === "Teams" && how === "shortcut") return { code: "cancelled", summary: "The user has stopped the routine, so this was not done." };
      opened.push(name);
      return { summary: `Opened ${name}.` };
    };
    await me.ready();
    me.say();
    await eventually(async () => {
      const [line] = (await lines(me)).filter(([action]) => action === "routines");
      assert.deepEqual(line, ["routines", "You have stopped the routine Start my work day. 2 of 4 actions were done, and the rest was not.", "cancelled", null], how);
    });
    assert.deepEqual(opened, ["Outlook", "Excel"], how);
    me.close();
  }
});

test("without a plan, or when the money of the day is used up, no routine runs by itself, and the page Activity says why", async () => {
  const [me, pc] = await acting.user({ turns: [] });
  const due = (): Promise<unknown> => acting.server.database.query("INSERT INTO routines (user_id, name, steps, schedule, next_run) VALUES ($1, 'Morning', '[{\"action\": \"app.open\", \"parameters\": {\"name\": \"Outlook\"}}]', 'daily 09:00', now() - interval '1 second') ON CONFLICT (user_id, lower(name)) DO UPDATE SET next_run = EXCLUDED.next_run", [me.account.user.id]);
  await eventually(() => assert.ok(me.kinds().includes("welcome")));
  await acting.server.database.query("UPDATE subscriptions SET ends_at = now() - interval '1 day' WHERE user_id = $1", [me.account.user.id]);
  await due();
  await acting.server.app.actions!.look();
  await eventually(async () => assert.deepEqual(await lines(me), [["routines", "The routine Morning did not run, because the plan has ended.", "offline", null]]));
  await acting.server.database.query("UPDATE subscriptions SET ends_at = now() + interval '1 day' WHERE user_id = $1", [me.account.user.id]);
  await acting.server.database.query("INSERT INTO usage_daily (user_id, day, cost_inr) VALUES ($1, (now() AT TIME ZONE 'Asia/Kolkata')::date, 1000) ON CONFLICT (user_id, day) DO UPDATE SET cost_inr = 1000", [me.account.user.id]);
  await due();
  await acting.server.app.actions!.look();
  await eventually(async () => assert.equal((await lines(me))[0]![1], "The routine Morning did not run, because the limit for today is reached."));
  assert.deepEqual(pc.asked, []);
  me.close();
});

test("dictation goes on after a pause of the microphone, and ends with a word to the user when nothing can be typed", async () => {
  const [me, pc] = await acting.user({ turns: [
    [{ heard: "Type what I say." }, { say: "Go ahead." }], [{ heard: "Dear team, please note." }], [{ heard: "Delete the old invoices from Downloads." }], [{ heard: "This one goes nowhere." }], [{ say: "It could not be typed." }], [{ heard: "What time is it?" }, { say: "Four." }],
  ] });
  await me.ready();
  me.say();
  await me.replied();
  me.say();
  await eventually(() => assert.equal(pc.asked.length, 1));
  // The microphone has closed, and the user taps to go on.
  me.leave();
  await me.ready();
  me.say();
  await eventually(() => assert.deepEqual(pc.wishes, [["type_text", { text: "Dear team, please note. " }], ["type_text", { text: "Delete the old invoices from Downloads. " }]]));
  pc.answers["type_text"] = () => ({ code: "needs_admin", summary: "The window in front belongs to a program with administrator rights, so nothing can be typed there." });
  me.say();
  const { announcement_id: about } = await me.until("announce");
  me.leave();
  me.start("announcement", about);
  await me.until("caption", (message) => message.turn === 0 && message.final);
  assert.match(acting.voice.sessions.at(-1)!.asked.at(-1)!.text, /could not be typed: The window in front belongs to a program with administrator rights/);
  me.turn = 0;
  me.say();
  await me.replied();
  assert.equal(me.kinds().at(-1)!.startsWith("listening") || me.kinds().includes("assistant!: Four."), true, "it is over, so this is a question");
  assert.equal(pc.asked.length, 3);
  me.close();
});

test("an address is opened only if somebody has said it, a search has brought it, or we know the site", async () => {
  const open = (args: Record<string, string>): Step => ({ call: "web_open", args });
  const [me, pc] = await acting.user({ turns: [[
    { heard: "Open the Bank of Dharwad site, IRCTC, and example.in" }, open({ url: "https://www.bankofdharwad.com/" }), open({ url: "https://www.bankofdharwad.com/login", site: "Bank of Dharwad" }), open({ url: "https://www.irctc.co.in/" }), open({ url: "https://example.in/" }), open({ site: "dharwadbank.in" }), open({ url: "ftp://example.in" }), { say: "Hm." },
  ]] });
  await me.ready();
  me.say();
  await me.replied();
  assert.deepEqual(pc.wishes.map(([action, { url, query }]) => [action, url ?? query]), [
    ["web.search_play", "bankofdharwad.com"], ["web.search_play", "Bank of Dharwad"], ["web.open", "https://www.irctc.co.in/"], ["web.open", "https://example.in/"], ["web.search_play", "dharwadbank.in"],
  ]);
  const searched = acting.results().find(({ summary }) => summary.includes("Bank of Dharwad"))!;
  assert.match(searched.summary, /is not known for sure, so a web search for it is open instead/);
  assert.equal(searched.data["tell"], true, "the sentence that the model had ready says something else");
  me.close();
});

test("a video that is not found is not said to play", async () => {
  const [me, pc] = await acting.user({ turns: [[{ heard: "Play xyz on YouTube." }, { call: "web_search_play", args: { query: "xyz", where: "youtube", play: true } }, { say: "Hm." }]] });
  await me.ready();
  me.say();
  await me.replied();
  assert.deepEqual(pc.wishes, [["web.search_play", { query: "xyz", where: "youtube", play: false }]]);
  assert.deepEqual([acting.results()[0]!.summary, acting.results()[0]!.data], ['No video was found for "xyz", so the results are open on YouTube. Nothing plays yet: the user has to choose one.', { playing: false, tell: true }]);
  me.close();
});

test("the user reads their own version, and not what is meant for the model", async () => {
  // A file can be called like the beginning of a hint.
  const [ends, hints] = ["1 of 2 files is back where it was. Offer letter.pdf is not there any more.", "There is no folder Bills in Documents. Offer to make it."];
  assert.deepEqual([ends, hints].map(forTheUser), [ends, "There is no folder Bills in Documents."]);
  const [me, pc] = await acting.user({ turns: [[
    { call: "reminders", args: { op: "create", text: "Rent" } }, { call: "reminders", id: "wrong", args: { op: "create", text: "Rent", when: "four" } }, { call: "app_open", args: { name: "Canva" } }, { say: "When?" },
  ], [DELETE, NEEDS]] });
  pc.answers["app.open"] = () => ({ code: "not_found", summary: "There is no app called Canva on this PC. If it is a website, open that instead." });
  let answer: ReturnType<FakePc["asks"]> | undefined;
  pc.answers["files.delete"] = (request) => { answer = pc.asks(request, "Delete it?"); return undefined; };
  me.type("Remind me of the rent, and open Canva");
  await eventually(() => assert.deepEqual(panels(me), ["When?"]));
  await eventually(async () => assert.deepEqual(await lines(me), [["app.open", "There is no app called Canva on this PC.", "not_found", null]]));
  me.type("Delete the old zip");
  await eventually(() => assert.equal(panels(me).length, 2));
  answer!("cancelled");
  pc.result(pc.asked.at(-1)!.id, { code: "denied", summary: "The user has not allowed this, so nothing was done: Open the program setup.exe from Downloads?" });
  await eventually(() => assert.equal(panels(me).at(-1), "All right, I've left it."));
  await eventually(async () => assert.equal((await lines(me))[0]![1], "You have not allowed this, so nothing was done: Open the program setup.exe from Downloads?"));
  me.close();
});

test("every sentence about the user is right when they read it themselves, also those of the PC", () => {
  const sources = ["server/src/actions", "desktop/core/src/act", "desktop/pc/src"].flatMap((folder) => {
    const path = join(import.meta.dirname, "../..", folder);
    return readdirSync(path, { recursive: true, encoding: "utf8" }).filter((name) => /\.(?:ts|rs)$/.test(name)).map((name) => readFileSync(join(path, name), "utf8"));
  });
  const lines = sources.flatMap((text) => text.split("\n")).filter((line) => !/^\s*(?:\/[/*]|\*)/.test(line));
  const verbs = new Set(lines.flatMap((line) => [...line.matchAll(/\b[Tt]he user ([a-z]*s)\b/g)].map(([, verb]) => verb!)));
  assert.ok(verbs.has("stops") && verbs.has("was"), [...verbs].join(", "));
  // "The user stops it" has to become "You stop it", and not "You stops it".
  assert.deepEqual([...verbs].filter((verb) => forTheUser(`If the user ${verb} it.`) === `If you ${verb} it.`), []);
});

test("the model knows what the clock of the user shows, also late in a conversation", async () => {
  const [me] = await acting.user({ turns: [[{ heard: "Hello." }, { say: "Hello." }]] });
  await me.ready();
  assert.match(acting.voice.sessions[0]!.options.clock!(), /^20\d\d-\d\d-\d\dT\d\d:\d\d$/);
  me.close();
});
