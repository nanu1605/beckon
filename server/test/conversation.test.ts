import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createSettings } from "../src/lib/settings.ts";
import { timesOf } from "../src/times.ts";
import { call, connect, phone, signedIn, startServer, type TestServer, wait } from "./helpers/server.ts";
import { choose, type Chooser, Talker } from "./helpers/talk.ts";
import { startDatabase } from "./helpers/postgres.ts";
import { createMockVoice, type MockVoice, msOf, type Script, usageOf } from "./standins/voice.ts";
import { VoiceFailure } from "../src/voice/provider.ts";

let server: TestServer;
/** The voices of the running test. One server is enough for all of them. */
let main: MockVoice;
let reserve: MockVoice;
let chooser: Chooser;
before(async () => {
  server = await startServer({}, { voices: { pick: (...a) => chooser.pick(...a), report: (...a) => chooser.report(...a), write: (...a) => chooser.write(...a), voiceId: (...a) => chooser.voiceId(...a) } });
  await server.database.query("INSERT INTO price_table VALUES ('mock', '{\"input_text\": 1, \"cached_text\": 0.1, \"output_text\": 2, \"per_million_characters\": 4, \"per_audio_second\": 0.0001}', 'made up', now())");
  await change("features", { typed_chat: true, voice: true });
});
after(() => server.stop());

const change = async (key: string, more: object): Promise<void> => { await server.database.query("UPDATE settings SET value = value || $2 WHERE key = $1", [key, JSON.stringify(more)]); };
let number = 0;
const talker = async (script: Script, second: Script = {}): Promise<Talker> => {
  main = createMockVoice({ id: "main", ...script });
  reserve = createMockVoice({ id: "reserve", ...second });
  chooser = choose(main, reserve);
  return Talker.on(server, `talker-${(number += 1)}@example.com`);
};
const rows = async <T extends object>(sql: string, me: Talker): Promise<T[]> => (await server.database.query<T>(sql, [me.account.user.id])).rows;
const said = (me: Talker): Promise<{ role: string; how: string; text: string }[]> =>
  rows("SELECT m.role, m.how, m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.user_id = $1 ORDER BY m.id", me);
/** What is written down comes a moment after what is said. */
const eventually = async (check: () => Promise<void>): Promise<void> => {
  for (let tries = 0; ; tries += 1) try { return await check(); } catch (error) { if (tries > 100) throw error; await wait(10); }
};
const fine = (): void => assert.deepEqual([...main.problems, ...reserve.problems], []);

test("a spoken turn goes all the way: words, first words, answer, what it took, and what was said", async () => {
  const me = await talker({ turns: [[
    { heard: "What time is it?" }, { usage: usageOf("mock", { audio_seconds: 10 }) }, { say: "One moment, sir.", ready: true }, { wait: 30 }, { say: "It is four." }, { say: "Tea time." },
    { usage: usageOf("mock", { characters: 1_000_000, estimated: true }), late: true },
  ]] });
  await me.ready();
  me.say(1_000);
  await me.replied();
  assert.deepEqual(me.kinds().filter((k) => k !== "welcome"), [
    "session.ready", "working(1)", "user!: What time is it?", "assistant: One moment, sir.", "speaking(1)", "assistant: One moment, sir. It is four.", "assistant: One moment, sir. It is four. Tea time.",
    "assistant!: One moment, sir. It is four. Tea time.", "usage", "listening(1)",
  ]);
  assert.deepEqual([(await me.until("session.ready")).speech_rate, (await me.until("session.ready")).backup_voice], [24_000, false]);
  assert.equal(me.heardMs(), msOf("One moment, sir.") + msOf("It is four.") + msOf("Tea time."));
  assert.equal(me.line.sounds.filter((s) => s.first_words).reduce((sum, s) => sum + s.sound.length / 48, 0), msOf("One moment, sir."));
  assert.deepEqual(me.line.sounds.map((s) => s.number), me.line.sounds.map((_, i) => i), "every piece has its number");
  assert.ok(me.line.sounds.every((s) => s.sound.length <= 4_800));
  assert.deepEqual([main.sessions[0]!.asked[0]!.ms, main.sessions[0]!.asked[0]!.quietMs], [1_600, 600]);

  // What was spoken counts, and the ready-made words do not.
  const spoken = 1_600 + msOf("It is four.") + msOf("Tea time.");
  assert.equal((await me.until("usage")).usage.voice_seconds_left_today, Math.floor(600 - spoken / 1000));
  me.line.send({ type: "turn.heard", session_id: me.session, turn: 1, first_sound_ms: 940, answer_ms: 1_100, heard_ms: 700 });
  await eventually(async () => {
    const [turn] = await rows<Record<string, number | string | boolean>>("SELECT * FROM turns WHERE user_id = $1", me);
    assert.deepEqual([turn!["how"], turn!["provider"], turn!["backup"], turn!["voice_in_ms"], turn!["voice_out_ms"], turn!["interrupted"], turn!["failed"], turn!["heard_first_ms"], turn!["heard_answer_ms"]],
      ["voice", "main", false, 1_600, spoken - 1_600, false, null, 940, 1_100]);
    assert.ok(typeof turn!["way_ms"] === "number" && turn!["way_ms"] < 500 && turn!["way_through"] === null, "the way to the app");
    assert.ok(Number(turn!["words_ms"]) >= 600 && Number(turn!["first_sound_ms"]) >= Number(turn!["words_ms"]) && Number(turn!["answer_ms"]) >= Number(turn!["first_sound_ms"]) + 25, JSON.stringify(turn));
    const costs = await rows<{ kind: string; lane: number; cost_inr: string; estimated: boolean; turn_id: string }>("SELECT * FROM usage_events WHERE user_id = $1 ORDER BY id", me);
    assert.deepEqual(costs.map((c) => [c.kind, c.lane, Number(c.cost_inr), c.estimated, c.turn_id === turn!["id"]]), [["voice", 1, 0.09286, false, true], ["voice", 1, 371.44, true, true]]);
    const [day] = await rows<{ voice_ms: string; cost_inr: string }>("SELECT * FROM usage_daily WHERE user_id = $1", me);
    assert.deepEqual([Number(day!.voice_ms), Number(day!.cost_inr)], [spoken, 371.53286]);
  });
  assert.deepEqual(await said(me), [{ role: "user", how: "voice", text: "What time is it?" }, { role: "assistant", how: "voice", text: "One moment, sir. It is four. Tea time." }]);
  // What the owner can look up about it.
  await server.database.query("INSERT INTO usage_events (kind, lane, provider, model, used, cost_inr, estimated) VALUES ('service', 1, 'main', 'mock', '{}', 0.25, false)");
  const report = (await timesOf(server.database, 24)).join("\n");
  assert.match(report, /^Breaks {10}not counted yet$/m, "this app says nothing of them");
  for (const line of [/^Answers {9}1 spoken, 0 typed, 0 greetings, 0 interrupted$/m, /^First sound {5}0\.94 s for half of them, 0\.94 s for 19 of 20/m, /^The answer {6}1\.10 s for half/m, /^The way {9}0\.\d\d s to the app and back$/m, /^Cost {12}₹371\.78 in all, ₹0\.25 for checks and ready-made words$/m, /^Voices {10}main 1$/m, /^Failed {10}none$/m]) assert.match(report, line);
  assert.ok(!report.includes("time") && !report.includes("Tea"), "no content");
  // Behind Cloudflare, it says where. And what is paid for nobody in particular does not make talking look dearer than it is.
  await server.database.query("UPDATE turns SET way_ms = 340, way_through = 'FRA', voice_out_ms = 120000 - voice_in_ms");
  me.line.send({ type: "turn.heard", session_id: me.session, turn: 1, first_sound_ms: 940, answer_ms: 1_100, heard_ms: 700, lowered: 2, paused: 0, gaps: 1 });
  await eventually(async () => assert.match((await timesOf(server.database, 24)).join("\n"), /^Breaks {10}in 1 of 1 answers: 2 x quieter, 1 x no sound$/m));
  // A pause while something is done is none. And whoever is silent after an interruption has not interrupted.
  await server.database.query("UPDATE turns SET lowered = 0, acted_ms = 800, interrupted = true");
  await server.database.query("INSERT INTO turns (id, user_id, at, how, provider, backup, voice_in_ms, voice_out_ms, interrupted, failed) SELECT gen_random_uuid(), user_id, now(), how, provider, backup, 0, 0, false, 'nothing_heard.nothing_heard' FROM turns");
  assert.match((await timesOf(server.database, 24)).join("\n"), /^Breaks {10}none in 1 answers, and 1 x it stopped although nobody said a word$/m);
  await server.database.query("DELETE FROM turns WHERE failed IS NOT NULL");
  await server.database.query("UPDATE turns SET gaps = 0, acted_ms = NULL, interrupted = false");
  const later = (await timesOf(server.database, 24)).join("\n");
  assert.match(later, /^Breaks {10}none in 1 answers$/m);
  assert.match(later, /^The way {9}0\.34 s to the app and back, through Cloudflare in FRA$/m);
  assert.match(later, /^Cost {12}₹371\.78 in all, ₹185\.77 for a voice minute, ₹0\.25 for checks and ready-made words$/m);
  await server.database.query("DELETE FROM usage_events");
  fine();
  me.close();
});

test("what the voice is told: the character, the user, the time, and what was said before", async () => {
  const me = await talker({ turns: [[{ heard: "I am Asha." }, { say: "Good evening." }], [{ heard: "Who am I?" }, { say: "Asha." }]] });
  await call(server, "PATCH", "/v1/me", { character: "vesper", address: "ma'am", name: "Asha", time_zone: "Asia/Kolkata" }, me.account.tokens.access_token);
  await me.ready();
  me.say();
  await me.replied();
  const [first] = main.sessions;
  assert.match(first!.options.instructions, /You are Vesper/);
  assert.match(first!.options.context, /The user's name, for when you need it and not to address them: Asha\n- Address the user as: ma'am\n- Humour level: Light\n- Local date and time at the beginning of this conversation: \w+, \d+ \w+ 20\d\d, \d+:\d\d [AP]M/);
  assert.deepEqual([first!.options.voice, first!.options.address, first!.options.history, first!.options.tools], ["vesper at main", "ma'am", [], []]);

  // Another character counts from the next conversation on, and it knows what was said.
  await call(server, "PATCH", "/v1/me", { character: "sterling" }, me.account.tokens.access_token);
  await me.ready();
  me.say();
  await me.replied();
  assert.equal(main.sessions.length, 2);
  assert.match(main.sessions[1]!.options.instructions, /You are Sterling/);
  assert.deepEqual(main.sessions[1]!.options.history, [{ who: "user", text: "I am Asha." }, { who: "assistant", text: "Good evening." }]);
  fine();
  me.close();
});

test("the user talks over the reply: it stops at once, and only what was heard was said", async () => {
  const me = await talker({ turns: [
    [{ heard: "Tell me a story." }, { say: "Once upon a time there was a king." }, () => new Promise(() => undefined)],
    [{ heard: "Another one." }, { say: "There was a queen, and she was very wise." }],
    [{ heard: "Thanks." }, { say: "You are welcome." }],
  ] });
  await me.ready();
  me.say();
  await me.until("state", (m) => m.state === "speaking");
  me.interrupt(300);
  await me.replied(1);
  me.say();
  await me.replied(2);
  // The server is done with this one, and the app is still playing it.
  me.interrupt(400);
  me.say();
  await me.replied(3);
  await eventually(async () => assert.deepEqual((await said(me)).map((m) => m.text), ["Tell me a story.", "Once upon a—", "Another one.", "There was a queen,—", "Thanks.", "You are welcome."]));
  assert.deepEqual(main.sessions[0]!.cancelled, [300, 400]);
  const turns = await rows<{ interrupted: boolean }>("SELECT interrupted FROM turns WHERE user_id = $1 ORDER BY at", me);
  // The second one was complete here already, but not at the user's ear.
  assert.deepEqual(turns.map((t) => t.interrupted), [true, true, false]);
  fine();
  me.close();
});

test("going on after a short pause makes one turn of both parts, whether the voice was ready or not", async () => {
  let open = (): void => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const me = await talker({ connect: () => gate, turns: [[{ heard: "Open the pod bay doors." }, { say: "I can't." }], [() => new Promise(() => undefined)], [{ heard: "Both parts." }, { say: "Yes." }]] });
  me.start();
  me.say(400);
  me.interrupt(0);
  me.say(500);
  await me.until("state", (m) => m.state === "working" && m.turn === 2);
  open();
  await me.replied(2);
  assert.deepEqual(main.sessions[0]!.asked.map((a) => a.ms), [1_000 + 1_100]);
  me.say(400);
  await eventually(async () => assert.equal(main.sessions[0]!.asked.length, 2));
  me.interrupt(0);
  me.say(500);
  await me.replied(4);
  assert.equal(main.sessions[0]!.asked[2]!.ms, 1_000 + 1_100);
  fine();
  me.close();
});

test("a question in two parts is shown, remembered and tried again as one, also when only a cough follows", async () => {
  const waits = (): Promise<void> => new Promise(() => undefined);
  const me = await talker({ turns: [
    [{ heard: "What is the capital" }, waits], [{ heard: "of Australia?" }, { say: "Canberra." }],
    [{ heard: "How far is it?" }, waits], [{ heard: "" }, { say: "Far." }],
    [{ heard: "Who built" }, waits], [{ heard: "the first one?" }, { fail: "outage" }],
  ] }, { turns: [[{ say: "Nobody knows." }]] });
  await me.ready();
  const inTwo = async (words: string): Promise<void> => {
    me.say(400);
    await me.until("caption", (m) => m.turn === me.turn && m.who === "user" && m.final);
    me.interrupt(0);
    me.say(500);
    assert.equal((await me.until("caption", (m) => m.turn === me.turn && m.who === "user" && m.final)).text, words);
    await me.replied();
  };
  await inTwo("What is the capital of Australia?");
  await inTwo("How far is it?");
  await inTwo("Who built the first one?");
  assert.deepEqual(reserve.sessions[0]!.asked.map((a) => a.text), ["Who built the first one?"]);
  await eventually(async () => assert.deepEqual((await said(me)).map(({ text }) => text), ["What is the capital of Australia?", "Canberra.", "How far is it?", "Far.", "Who built the first one?", "Nobody knows."]));
  fine();
  me.close();
});

test("no part of a question is lost, however often the user pauses, and also when the voice fails", async () => {
  const waits = (): Promise<void> => new Promise(() => undefined);
  const me = await talker({ turns: [
    [{ heard: "What is" }, waits], [waits], [{ heard: "the capital of Australia?" }, { say: "Canberra." }],
    [{ heard: "How far" }, waits], [{ fail: "outage" }],
  ] }, { turns: [[{ heard: "How far is it?" }, { say: "Far." }]] });
  await me.ready();
  const part = async (ms: number, understood = false): Promise<void> => {
    me.say(ms);
    if (understood) await me.until("caption", (m) => m.turn === me.turn && m.who === "user" && m.final);
    else await me.until("state", (m) => m.state === "working" && m.turn === me.turn);
  };
  // Two pauses, and what was said between them is not understood yet when the user goes on.
  await part(400, true);
  me.interrupt(0);
  await part(400);
  me.interrupt(0);
  me.say(500);
  assert.equal((await me.until("caption", (m) => m.turn === me.turn && m.who === "user" && m.final)).text, "What is the capital of Australia?");
  await me.replied();
  // The other voice hears both parts, and not only the end.
  await part(400, true);
  me.interrupt(0);
  me.say(500);
  await me.replied();
  assert.equal(reserve.sessions[0]!.asked[0]!.ms, 1_000 + 1_100);
  await eventually(async () => assert.deepEqual((await said(me)).map(({ text }) => text), ["What is the capital of Australia?", "Canberra.", "How far is it?", "Far."]));
  fine();
  me.close();
});

test("something typed that has waited behind a spoken question is answered also after the connection was gone", async () => {
  const never = (): Promise<void> => new Promise(() => undefined);
  const me = await talker({ turns: (asked) => (asked.text === "First?" ? [never] : asked.how === "spoken" ? [never] : [{ say: `Answer to ${asked.text}` }]) });
  me.type("First?");
  me.type("Second?");
  await eventually(async () => assert.equal(main.sessions[0]?.asked.length, 1));
  me.start();
  me.say();
  await me.until("state", (m) => m.state === "working");
  await eventually(async () => assert.ok(main.sessions[0]!.asked.some((a) => a.how === "spoken")));
  me.close();
  await me.line.closed;
  const back = new Talker(await connect(server, me.account), me.account);
  back.type("Third?");
  assert.equal((await back.until("answer.panel", (m) => m.text.includes("Third"))).text, "Answer to Third?");
  back.close();
});

test("whoever closes the bar in mid-sentence takes nothing of it into the next conversation", async () => {
  const me = await talker({ turns: [[{ heard: "Hello." }, { say: "Good day." }], [{ heard: "Hello again." }, { say: "Good day again." }]] });
  await me.ready();
  me.turn = 1;
  me.speak(800);
  me.interrupt(0);
  me.leave();
  await me.ready();
  me.say(400);
  await me.replied();
  assert.equal(main.sessions.at(-1)!.asked[0]!.ms, 1_000);
  // Too late: this belongs to a conversation that is closed.
  const old = me.session;
  me.leave();
  me.speak(200);
  me.end();
  await me.ready();
  assert.notEqual(me.session, old);
  me.say(400);
  await me.replied();
  assert.equal(main.sessions.at(-1)!.asked.at(-1)!.ms, 1_000);
  fine();
  me.close();
});

test("a turn without any words ends quietly, and the user can go on", async () => {
  const me = await talker({ turns: [[{ fail: "nothing_heard" }], [{ heard: "Hello." }, { say: "Good day." }]] });
  await me.ready();
  me.say(200);
  await me.replied(1);
  me.say();
  await me.replied(2);
  assert.ok(!me.kinds().some((k) => k.startsWith("error")));
  assert.deepEqual(chooser.reports.map((r) => r.ok), [true], "it says nothing about the voice");
  // An end without any sound is answered too, so that nobody waits.
  me.turn = 9;
  me.end();
  await me.replied(9);
  fine();
  me.close();
});

test("typed messages are answered in writing, one after another, and belong to the same conversation", async () => {
  const me = await talker({ turns: [
    [{ heard: "I like tea." }, { say: "So do I." }], [{ say: "Tea, you said." }, { say: "With milk?" }], [{ wait: 20 }, { say: "Two." }], [{ say: "Three." }],
  ] });
  await me.ready();
  me.say();
  await me.replied();
  me.leave();
  me.type("What do I like?");
  me.type("And one more?");
  me.type("And?");
  await eventually(async () => assert.equal(me.kinds().filter((k) => k === "answer.panel").length, 3));
  assert.deepEqual(me.line.received.flatMap((m) => (m.type === "answer.panel" ? m.text : [])), ["Tea, you said. With milk?", "Two.", "Three."]);
  assert.equal((await me.until("usage")).usage.typed_messages_left_today, 12);
  assert.deepEqual(main.sessions.map((s) => s.asked.map((a) => [a.how, a.spoken, a.text])), [[["spoken", true, ""], ["typed", false, "What do I like?"], ["typed", false, "And one more?"], ["typed", false, "And?"]]]);
  await eventually(async () => assert.deepEqual((await said(me)).slice(2, 4), [{ role: "user", how: "typed", text: "What do I like?" }, { role: "assistant", how: "typed", text: "Tea, you said. With milk?" }]));
  assert.equal(me.line.sounds.filter((s) => s.turn !== 1).length, 0, "nothing of it is spoken");
  fine();
  me.close();
});

test("a typed message is answered whatever happens around it: before talking, during it, and while the conversation is put aside", async () => {
  let release = (): void => undefined;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const me = await talker({ turns: [[() => slow, { say: "One." }], [{ heard: "What time is it?" }, { say: "It is four." }], [{ say: "Two." }], [{ say: "Three." }], [{ say: "Four." }], [{ say: "Five." }], [{ say: "Six." }]] });
  for (const text of ["First?", "Second?", "Third?"]) me.type(text);
  await eventually(async () => assert.equal(main.sessions[0]?.asked.length, 1));
  me.start();
  me.say();
  await me.replied();
  const answers = (): string[] => me.line.received.flatMap((m) => (m.type === "answer.panel" ? [m.text] : []));
  // The first one was given up for the spoken question. The others only had to wait.
  await eventually(async () => assert.deepEqual(answers(), ["Two.", "Three."]));
  release();
  me.leave();

  // While the summary is being made, the next one comes. It must not go to a conversation that has just ended.
  me.type("Fourth?");
  await eventually(async () => assert.deepEqual(answers().at(-1), "Four."));
  let sum = (): void => undefined;
  const summing = new Promise<void>((resolve) => { sum = resolve; });
  let asked = false;
  chooser.write = async () => { asked = true; await summing; return { text: "They talked.", usage: usageOf("mock"), provider: "main" }; };
  await change("conversation", { cooling_ms: 50 });
  me.type("Fifth?");
  await eventually(async () => assert.ok(asked && answers().at(-1) === "Five."));
  const holds = await server.database.connect();
  await holds.query("BEGIN");
  await holds.query("LOCK TABLE plans"); // which is read before anything else
  me.type("Sixth?");
  await wait(30);
  sum();
  await wait(60);
  await holds.query("COMMIT");
  holds.release();
  await eventually(async () => assert.equal(answers().at(-1), "Six."));
  await change("conversation", { cooling_ms: 60_000 });
  me.close();
});

test("the typed messages of a day are limited, also when they come at the same moment, and a failed one does not count", async () => {
  await server.database.query("UPDATE plans SET typed_messages_a_day = 3 WHERE id = 'trial'");
  const me = await talker({ turns: [[{ fail: "refused" }], [{ say: "One." }], [{ say: "Two." }], [{ say: "Three." }]] });
  me.type("nothing");
  await me.until("answer.panel", (m) => /can't answer that one/.test(m.text));
  await eventually(async () => assert.deepEqual(await rows("SELECT typed_messages FROM usage_daily WHERE user_id = $1", me), [{ typed_messages: 0 }]));
  for (const text of ["1", "2", "3", "4", "5"]) me.type(text);
  await eventually(async () => assert.equal(me.kinds().filter((k) => k === "answer.panel").length, 6));
  const answers = me.line.received.flatMap((m) => (m.type === "answer.panel" ? m.text : []));
  assert.equal(answers.filter((a) => /used up/.test(a)).length, 2);
  assert.ok(["One.", "Two.", "Three."].every((a) => answers.includes(a)));
  await server.database.query("UPDATE plans SET typed_messages_a_day = 15 WHERE id = 'trial'");
  fine();
  me.close();
});

test("Hindi is shown in the letters that the user has chosen, and kept as it was said", async () => {
  const me = await talker({ turns: [[{ heard: "क्या हाल है?" }, { say: "ठीक है, sir." }], [{ heard: "क्या हाल है?" }, { say: "ठीक है, sir." }]] });
  await me.ready();
  me.say();
  await me.replied();
  assert.equal((await me.until("caption", (m) => m.who === "assistant")).text, "Theek hai, sir.");
  await call(server, "PATCH", "/v1/me", { hindi_script: "devanagari" }, me.account.tokens.access_token);
  await me.ready();
  me.say();
  await me.replied();
  assert.equal((await me.until("caption", (m) => m.who === "user")).text, "क्या हाल है?");
  await eventually(async () => assert.equal((await said(me)).length, 4));
  assert.ok((await said(me)).every(({ text }) => /[ऀ-ॿ]/.test(text)));
  fine();
  me.close();
});

test("the first start of the day brings a greeting with facts, a later one a short line, and none is repeated", async () => {
  const me = await talker({ turns: [[{ say: "Good morning, sir. The battery is low. What is first?" }], [{ say: "Welcome back, sir." }], [{ say: "Good evening." }]] });
  me.line.send({ type: "pc.status", status: { online: true, locked: false, disk_percent: 97, battery: { percent: 11, charging: false }, untrusted_content: false } });
  await me.ready("app_start");
  await me.replied(0);
  assert.deepEqual(me.kinds().slice(-4), ["speaking(0)", "assistant!: Good morning, sir. The battery is low. What is first?", "usage", "idle(0)"]);
  const [first] = main.sessions[0]!.asked;
  assert.deepEqual([first!.how, first!.spoken], ["prompt", true]);
  assert.match(first!.text, /first start of the day/);
  assert.match(first!.text, /97 percent full/);
  assert.match(first!.text, /11 percent, and it is not charging/);
  await me.ready("app_start");
  await eventually(async () => assert.equal(main.sessions[0]!.asked.length, 2));
  await me.replied(0);
  const [, second] = main.sessions[0]!.asked;
  assert.match(second!.text, /later start on the same day/);
  assert.match(second!.text, /"Good morning, sir\. The battery is low\. What is first\?"/);
  assert.doesNotMatch(second!.text, /percent/);

  // It counts as voice, like everything else that is spoken.
  await eventually(async () => assert.equal(Number((await rows<{ voice_ms: string }>("SELECT voice_ms FROM usage_daily WHERE user_id = $1", me))[0]!.voice_ms), msOf("Good morning, sir. The battery is low. What is first?") + msOf("Welcome back, sir.")));

  await call(server, "PATCH", "/v1/me", { greeting: "text" }, me.account.tokens.access_token);
  me.start("app_start");
  assert.equal((await me.until("caption", (m) => m.final && m.turn === 0)).text, "Good evening.");
  await me.replied(0);
  assert.equal(me.heardMs(0), 0, "only to read");
  await call(server, "PATCH", "/v1/me", { greeting: "off" }, me.account.tokens.access_token);
  me.start("app_start");
  await me.replied(0);
  assert.equal(main.sessions.flatMap((s) => s.asked).length, 3);
  fine();
  me.close();
});

test("only the last ten greetings are kept", async () => {
  const me = await talker({ turns: () => [{ say: "Hello." }] });
  await server.database.query("INSERT INTO greetings (user_id, text, at) SELECT $1, 'Greeting ' || i, now() - interval '3 days' FROM generate_series(1, 12) i", [me.account.user.id]);
  await me.ready("app_start");
  await me.replied(0);
  await eventually(async () => assert.deepEqual((await rows<{ text: string }>("SELECT text FROM greetings WHERE user_id = $1 ORDER BY id", me)).map((g) => g.text), [4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => `Greeting ${i}`).concat("Hello.")));
  fine();
  me.close();
});

test("when the minutes of the day are used up, the reply is finished, the user is told once, and typing still works", async () => {
  const me = await talker({ turns: [[{ heard: "One more thing." }, { say: "Here it is." }], [{ say: "That was the last minute for today." }], [{ say: "Of course." }]] });
  await server.database.query("INSERT INTO usage_daily (user_id, day, voice_ms) SELECT id, (now() AT TIME ZONE time_zone)::date, 599000 FROM users WHERE id = $1", [me.account.user.id]);
  await me.ready();
  me.say();
  await me.replied();
  // For the app, all of it is one reply. It would throw away the sound of another one while it is still playing this one.
  assert.deepEqual(me.kinds().filter((k) => /^(notice|assistant!|idle|listening)/.test(k)), ["assistant!: Here it is.", "notice minutes_used_up", "assistant!: Here it is. That was the last minute for today.", "idle(1)"]);
  assert.ok(me.line.sounds.every(({ turn }) => turn === 1));
  assert.match(main.sessions[0]!.asked[1]!.text, /used up/);
  assert.equal((await me.until("usage")).usage.voice_seconds_left_today, 0);
  me.say(); // the microphone was still open
  me.start();
  await me.until("state", (m) => m.state === "idle" && m.session_id === me.session);
  assert.equal(me.kinds().filter((k) => k === "notice minutes_used_up").length, 2);
  me.type("Can you still read this?");
  assert.equal((await me.until("answer.panel")).text, "Of course.");
  assert.equal(main.sessions[0]!.asked.length, 3);
  assert.deepEqual(await rows("SELECT 1 FROM greetings WHERE user_id = $1", me), [], "that was no greeting");
  // The next start brings no greeting, and nobody has to hear why.
  me.start("app_start");
  await me.until("state", (m) => m.state === "idle" && m.session_id === me.session);
  assert.equal(me.kinds().filter((k) => k === "notice minutes_used_up").length, 2);
  fine();
  me.close();
});

test("the last sentence of the day is spoken also at its second try, whatever the user wants to have for a greeting", async () => {
  const me = await talker({ turns: [[{ heard: "One." }, { say: "Yes." }], [{ fail: "outage" }]] }, { turns: [[{ say: "That was all for today." }]] });
  await call(server, "PATCH", "/v1/me", { greeting: "text" }, me.account.tokens.access_token);
  await server.database.query("INSERT INTO usage_daily (user_id, day, voice_ms) SELECT id, (now() AT TIME ZONE time_zone)::date, 599000 FROM users WHERE id = $1", [me.account.user.id]);
  await me.ready();
  me.say();
  await me.until("state", (m) => m.state === "idle" && m.turn === 1);
  assert.equal(me.heardMs(), msOf("Yes.") + msOf("That was all for today."));
  fine();
  me.close();
});

test("a slip in the settings stops no conversation and no ceiling, and stands in the log", async () => {
  await change("conversation", { remember_hours: 1.5, silence_ms: 1 });
  await server.database.query("INSERT INTO settings (key, value) VALUES ('acting', '{\"delete_at_most\": 0, \"read_pages\": 80}')");
  await server.database.query("UPDATE settings SET value = '{\"cap_a_user_a_day_inr\": 1}' WHERE key = 'money'");
  const paid = { usage: usageOf("mock", { output: { text: 100_000, audio: 0 } }) };
  const me = await talker({ turns: [[{ heard: "One." }, { say: "Yes." }, paid], [{ heard: "Two." }, { say: "Yes." }]] });
  await me.ready();
  me.say();
  await me.replied();
  await me.until("notice", (m) => m.kind === "voice_down" && m.text.includes("limit"));
  assert.ok(server.log.some((line) => line.includes("server.settings_wrong")));
  assert.equal((await rows<{ cost_inr: string }>("SELECT cost_inr FROM usage_daily WHERE user_id = $1", me)).length, 1);
  await change("conversation", { remember_hours: 12, silence_ms: 600 });
  await change("money", { cap_a_user_a_day_inr: 100 });
  await server.database.query("DELETE FROM settings WHERE key = 'acting'");
  me.close();
});

test("a misspelt setting, a text where a row should be and a dollar that costs nothing are noticed", async () => {
  const [usual] = (await server.database.query<{ value: object }>("SELECT value FROM settings WHERE key = 'money'")).rows;
  const heard: string[] = [];
  const settings = createSettings(server.database, 0, (which) => heard.push(which));
  for (const row of ['{"cap_a_day": 300}', '"{\\"cap_a_day_inr\\": 300}"', '{"inr_for_a_dollar": 0}', '{"cap_a_day_inr": 300}']) {
    await server.database.query("UPDATE settings SET value = $1::jsonb WHERE key = 'money'", [row]);
    assert.ok((await settings()).money.inr_for_a_dollar > 0);
  }
  assert.deepEqual(heard, ["money.cap_a_day", "money", "money.inr_for_a_dollar"]);
  assert.equal((await settings()).money.cap_a_day_inr, 300);
  await server.database.query("UPDATE settings SET value = $1 WHERE key = 'money'", [JSON.stringify(usual!.value)]);
});

test("a slip in the switches, which every app reads, keeps nobody offline, and is noticed", async () => {
  const rows = (await server.database.query<{ key: string; value: unknown }>("SELECT key, value FROM settings WHERE key IN ('features', 'min_app_version', 'device_moves_in_30_days')")).rows;
  const heard: string[] = [];
  const settings = createSettings(server.database, 0, (which) => heard.push(which));
  const usual = await settings();
  const set = (key: string, value: unknown): Promise<unknown> => server.database.query("UPDATE settings SET value = $2::jsonb WHERE key = $1", [key, JSON.stringify(value)]);
  for (const value of [null, [], "on"]) { await set("features", value); assert.deepEqual((await settings()).features, {}); }
  await set("features", { voice: "yes", actions: true });
  assert.deepEqual((await settings()).features, { actions: true });
  await set("min_app_version", 2);
  await set("device_moves_in_30_days", "many");
  const now = await settings();
  assert.deepEqual([now.min_app_version, now.device_moves_in_30_days], [usual.min_app_version, usual.device_moves_in_30_days], "the last good value counts");
  assert.deepEqual(heard, ["features", "features.voice", "min_app_version, device_moves_in_30_days, features.voice"]);
  for (const { key, value } of rows) await set(key, value);
});

test("when the voice has changed over for everybody, a conversation that goes on changes with the next question", async () => {
  const me = await talker({ turns: [[{ heard: "One." }, { say: "Yes." }]] }, { turns: [[{ heard: "Two." }, { say: "Yes." }]] });
  await me.ready();
  me.say();
  await me.replied();
  chooser.down.add("main");
  me.say();
  await me.replied();
  assert.deepEqual([main.sessions[0]!.asked.length, reserve.sessions[0]!.asked.length], [1, 1]);
  assert.deepEqual(reserve.sessions[0]!.options.history.map(({ text }) => text), ["One.", "Yes."]);
  fine();
  me.close();
});

test("without a plan, and when all users together have spent enough for a day, nobody is connected to a voice", async () => {
  const me = await talker({ turns: [] });
  await server.database.query("UPDATE subscriptions SET ends_at = now() - interval '1 minute' WHERE user_id = $1", [me.account.user.id]);
  me.start();
  assert.match((await me.until("notice")).text, /plan has ended/);
  me.type("Hello?");
  assert.match((await me.until("answer.panel")).text, /plan has ended/);

  const other = await talker({ turns: [] });
  await change("money", { cap_a_day_inr: 0 });
  other.start();
  assert.deepEqual([(await other.until("notice")).kind, (await other.until("notice")).text], ["voice_down", "I have reached my limit for today. Please try again tomorrow."]);
  other.type("Hello?");
  assert.match((await other.until("answer.panel")).text, /reached my limit/);
  await change("money", { cap_a_day_inr: 500 });
  assert.equal(main.sessions.length, 0);
  me.close();
  other.close();
});

test("a conversation that never ends does not get past the ceiling of the day either", async () => {
  const me = await talker({ turns: [1, 2].map((n) => [{ heard: `Question ${n}.` }, { usage: usageOf("mock", { reported_cost_usd: 0.01 }) }, { say: `Answer ${n}.` }]) });
  // The first question costs less than that, and both together cost more.
  await change("money", { cap_a_user_a_day_inr: 1.5 });
  await me.ready();
  me.say();
  await me.replied(1);
  me.say();
  await me.until("notice", (m) => m.kind === "voice_down" && /reached my limit/.test(m.text));
  await me.until("state", (m) => m.state === "idle");
  assert.ok(me.heardMs(2) > 0, "the last answer is still heard");
  me.say();
  await wait(50);
  assert.equal(main.sessions[0]!.asked.length, 2);
  await change("money", { cap_a_user_a_day_inr: 100 });
  fine();
  me.close();
});

test("what an app does or says wrong is no fault of the company that speaks", async () => {
  const me = await talker({ turns: [[{ heard: "One." }, { say: "Yes." }], [{ heard: "Two." }, { fail: "other", code: "internal" }], [{ say: "Yes." }]] });
  await me.ready();
  me.turn += 1;
  me.speak(400);
  me.end(60_000);
  await me.replied(1);
  me.say();
  await me.replied(2);
  assert.equal(chooser.reports.length, 2);
  assert.ok(chooser.reports.every((report) => report.ok && report.answerMs! < 1_000), JSON.stringify(chooser.reports));
  assert.equal(chooser.down.size, 0);
  fine();
  me.close();
});

test("a question that is refused is told as such, and does not come along with the next one", async () => {
  const me = await talker({ turns: [[{ heard: "Something nobody may ask." }, { fail: "refused" }], [{ heard: "What time is it?" }, { say: "It is four." }]] });
  await me.ready();
  me.say();
  await me.replied(1);
  assert.deepEqual([(await me.until("error")).code, (await me.until("error")).message], ["not_wanted", "I can't answer that one."]);
  me.say();
  await me.replied(2);
  await eventually(async () => assert.deepEqual((await said(me)).map(({ text }) => text), ["What time is it?", "It is four."]));
  fine();
  me.close();
});

test("whoever types something and then talks instead has used up the message all the same", async () => {
  const me = await talker({ turns: [[() => new Promise(() => undefined)], [{ heard: "Hello?" }, { say: "Yes, sir." }]] });
  await me.ready();
  me.type("Tell me a very long story.");
  await eventually(async () => assert.equal(main.sessions[0]?.asked.length, 1));
  me.say();
  await me.replied();
  assert.equal((await me.until("usage")).usage.typed_messages_left_today, 14);
  assert.deepEqual(await rows("SELECT typed_messages FROM usage_daily WHERE user_id = $1", me), [{ typed_messages: 1 }]);
  assert.ok(!me.kinds().includes("answer.panel"));
  fine();
  me.close();
});

test("a stop word needs no answer: the assistant stays silent and goes on listening", async () => {
  const me = await talker({ turns: [
    [{ heard: "Tell me a story." }, { say: "Once upon a time there was a king." }, () => new Promise(() => undefined)],
    [{ heard: "रुक जाओ।" }, { wait: 5 }, { say: "Very well, sir." }],
    [{ heard: "What time is it?" }, { say: "It is four." }],
  ] });
  await me.ready();
  me.say();
  await me.until("state", (m) => m.state === "speaking");
  me.interrupt(300);
  me.say();
  await me.replied();
  assert.equal(me.heardMs(), 0, "nothing was said about it");
  assert.deepEqual(me.kinds().slice(-3).filter((kind) => !kind.startsWith("usage")), ["user!: Ruk jao.", "listening(2)"]);
  me.say();
  await me.replied();
  assert.ok(me.heardMs() > 0, "the next question gets an answer");
  await eventually(async () => assert.deepEqual((await said(me)).map(({ text }) => text).slice(-3), ["Once upon a—", "What time is it?", "It is four."]));
  fine();
  me.close();
});

test("a story that takes longer than the pause after which a conversation is put aside can be interrupted to its end, and answered", async () => {
  await change("conversation", { cooling_ms: 200 });
  const me = await talker({ turns: [[{ heard: "Tell me a long story." }, { say: "Long ago there was a king.", ms: 3_000 }], [{ heard: "What was his name?" }, { say: "Vikram." }]] });
  await me.ready();
  me.say();
  await me.replied();
  await wait(700);
  me.interrupt(900);
  me.say(300);
  await me.replied();
  assert.ok(me.heardMs() > 0, "the question gets its answer");
  assert.deepEqual(me.kinds().filter((kind) => kind.startsWith("idle")), []);
  // From then on it counts how long nobody says anything.
  await me.until("state", (m) => m.state === "idle");
  // What comes for a conversation that is not there any more gets an answer as well, or the app would wait for one.
  me.say(300);
  await me.until("error", (m) => m.code === "voice_failed");
  await me.until("state", (m) => m.state === "idle" && m.turn === me.turn);
  await change("conversation", { cooling_ms: 60_000 });
  fine();
  me.close();
});

test("an interruption counts also when a summary has replaced the voice since", async () => {
  await change("conversation", { history_tokens: 100 });
  const me = await talker({ turns: () => [{ heard: "Tell me more." }, { say: "There was a queen, and she was very wise, and she lived in a castle by the sea with her seven sons." }] });
  await me.ready();
  for (let i = 0; i < 4; i += 1) {
    me.say(200);
    await me.replied();
  }
  await eventually(async () => assert.equal(main.sessions[0]!.closed, true));
  me.interrupt(300);
  await eventually(async () => assert.equal((await said(me)).at(-1)!.text, "There was a—"));
  await change("conversation", { history_tokens: 4_000 });
  me.close();
});

test("how long the user has waited is kept also when the app says it before the turn is over", async () => {
  const me = await talker({ turns: [[{ heard: "Tell me a story." }, { say: "Once upon a time there was a king." }, () => new Promise(() => undefined)], [{ heard: "Thanks." }, { say: "You are welcome." }]] });
  await me.ready();
  me.say();
  await me.until("state", (m) => m.state === "speaking");
  me.line.send({ type: "turn.heard", session_id: me.session, turn: 1, first_sound_ms: 940, answer_ms: 1_100, heard_ms: 300 });
  me.interrupt(300);
  await me.replied(1);
  me.say();
  await me.replied(2);
  // Without any first words, the first sound was the answer.
  me.line.send({ type: "turn.heard", session_id: me.session, turn: 2, first_sound_ms: 2_000, heard_ms: 300 });
  await eventually(async () => assert.deepEqual(await rows("SELECT heard_first_ms, heard_answer_ms FROM turns WHERE user_id = $1 ORDER BY at", me), [{ heard_first_ms: 940, heard_answer_ms: 1_100 }, { heard_first_ms: 2_000, heard_answer_ms: null }]));
  me.close();
});

test("a question that was stopped does not come back in the next conversation", async () => {
  const me = await talker({ turns: [
    [{ heard: "What does the fox say at night?" }, () => new Promise(() => undefined)], [{ heard: "And the cow?" }, { say: "One moment, sir.", ready: true }, { say: "It says nothing." }],
    [{ heard: "What time is it?" }, { say: "It is four." }],
  ] });
  await me.ready();
  me.say();
  await me.until("caption", (m) => m.who === "user" && m.final);
  me.interrupt(0);
  await wait(200);
  // Nor if only the first words were heard, although the whole answer was there already.
  me.say();
  await me.replied(2);
  me.interrupt(300);
  me.leave();
  await call(server, "PATCH", "/v1/me", { humour: "serious" }, me.account.tokens.access_token); // the voice is told anew
  await me.ready();
  me.say();
  await me.replied();
  assert.deepEqual(main.sessions.at(-1)!.options.history, []);
  await eventually(async () => assert.deepEqual((await said(me)).map(({ text }) => text), ["What time is it?", "It is four."]));
  me.close();
});

test("the failure that switches everybody to the reserve is not the end of the turn, nor of the start", async () => {
  const dead = [{ heard: "What time is it?" }, { fail: "network" as const }];
  let me = await talker({ turns: [dead, dead] }, { turns: [[{ say: "It is four." }]] });
  chooser.patience = 2;
  await me.ready();
  me.say();
  await me.replied();
  assert.ok(me.heardMs() > 0 && !me.kinds().includes("error voice_failed"), me.kinds().join(", "));
  assert.deepEqual([main.sessions.length, reserve.sessions.length], [2, 1]);
  me.close();
  me = await talker({ connect: () => { throw new VoiceFailure("network", "down"); } }, { turns: [[{ heard: "Hello." }, { say: "Hello." }]] });
  chooser.patience = 2;
  await me.ready();
  assert.ok(!me.kinds().includes("notice voice_down"));
  me.close();
  // Something typed is asked all the same when nobody can speak: perhaps only the sound has gone.
  me = await talker({ turns: [[{ say: "In writing." }]] });
  for (const id of ["main", "reserve"]) chooser.down.add(id);
  me.type("Are you there?");
  assert.equal((await me.until("answer.panel")).text, "In writing.");
  // And its good answer shows that the company works.
  assert.deepEqual(chooser.reports, [{ provider: "main", ok: true }]);
  me.close();
});

test("an app that begins a turn with every piece of sound fills no table", async () => {
  const me = await talker({});
  await me.ready();
  for (let i = 0; i < 300; i += 1) { me.turn += 1; me.speak(20); }
  await wait(200);
  assert.deepEqual(await rows("SELECT id FROM turns WHERE user_id = $1", me), []);
  me.close();
});

test("a voice that fails is replaced in the middle of a turn, and the user has to say nothing twice", async () => {
  const me = await talker(
    { turns: [[{ heard: "First." }, { say: "One." }], [{ fail: "outage" }]] },
    { turns: [[{ heard: "Second." }, { say: "Two." }], [{ heard: "Third." }, { say: "Three." }]] },
  );
  await me.ready();
  me.say();
  await me.replied(1);
  me.say(700);
  await me.replied(2);
  assert.deepEqual(me.kinds().filter((k) => k.includes("!") || k.startsWith("notice") || k.startsWith("error")), ["user!: First.", "assistant!: One.", "notice backup_voice", "user!: Second.", "assistant!: Two."]);
  const [taken] = reserve.sessions;
  assert.equal(taken!.asked[0]!.ms, 1_300, "it got the same sound");
  assert.deepEqual(taken!.options.history.map((h) => h.text), ["First.", "One."]);
  assert.equal(taken!.options.voice, "sterling at reserve");
  assert.deepEqual(chooser.reports.map((r) => [r.provider, r.ok]), [["main", true], ["main", false], ["reserve", true]]);
  // The next conversation says so once.
  await me.ready();
  assert.equal((await me.until("session.ready")).backup_voice, true);
  await me.until("notice", (m) => m.kind === "backup_voice" && /may be a little slower/.test(m.text));
  me.say();
  await me.replied();
  await me.ready();
  assert.equal(me.kinds().filter((k) => k === "notice backup_voice").length, 1);
  await eventually(async () => assert.deepEqual((await rows<{ provider: string; backup: boolean }>("SELECT provider, backup FROM turns WHERE user_id = $1 ORDER BY at", me)).map((t) => [t.provider, t.backup]), [["main", false], ["reserve", true], ["reserve", true]]));
  fine();
  me.close();
});

test("when the words are known already, the second voice is only asked for the answer", async () => {
  const me = await talker({ turns: [[{ heard: "What is two and two?" }, { say: "One moment, sir.", ready: true }, { fail: "timeout" }]] }, { turns: [[{ say: "Four." }]] });
  await me.ready();
  me.say();
  await me.replied();
  assert.deepEqual(reserve.sessions[0]!.asked.map((a) => [a.how, a.text, a.spoken]), [["typed", "What is two and two?", true]]);
  await eventually(async () => assert.deepEqual((await said(me)).map((m) => m.text), ["What is two and two?", "Four."]));
  fine();
  me.close();
});

test("an answer that breaks off is not begun again, and the user is asked to say it once more", async () => {
  const me = await talker({ turns: [[{ heard: "Tell me." }, { say: "The first half." }, { fail: "network" }], [{ heard: "Again." }, { say: "All of it." }]] }, { turns: [[{ heard: "Again." }, { say: "All of it." }]] });
  await me.ready();
  me.say();
  await me.replied(1);
  assert.match((await me.until("error")).message, /say it again/);
  me.say();
  await me.replied(2);
  assert.equal((await me.until("caption", (m) => m.final && m.who === "assistant")).text, "All of it.");
  fine();
  me.close();
});

test("when no voice is there at all, the user is told, and nothing hangs", async () => {
  const me = await talker({ connect: () => { throw new Error("broken"); } }, { connect: () => { throw new Error("broken too"); } });
  me.start();
  me.say();
  await me.until("notice", (m) => m.kind === "voice_down");
  await me.until("state", (m) => m.state === "idle");
  me.start();
  await me.until("state", (m) => m.state === "idle" && m.session_id === me.session);
  me.type("Hello?");
  assert.match((await me.until("answer.panel")).text, /send it again/);
  chooser.down.clear();
  const [again] = [createMockVoice({ id: "main", turns: [[{ say: "Here I am." }]] })];
  chooser = choose(again);
  me.type("And now?");
  assert.equal((await me.until("answer.panel", (m) => !/send it again/.test(m.text))).text, "Here I am.");
  me.close();
});

test("after a minute of silence the conversation is put aside with a summary, and the next one goes on from it", async () => {
  await change("conversation", { cooling_ms: 60 });
  const turns = ["One", "Two", "Three", "Four"].map((word) => [{ heard: `${word}?` }, { say: `${word}.` }]);
  const me = await talker({ turns: [...turns, [{ heard: "Five?" }, { say: "Five." }], [{ say: "Six." }]], write: (instructions, text) => (instructions.includes("notes for a voice assistant") ? `Summary of ${text.split("\n").length} lines.` : "?") });
  await change("conversation", { cooling_ms: 1_000 });
  await me.ready();
  for (let i = 0; i < 4; i += 1) {
    me.say(200);
    await me.replied(i + 1);
  }
  await change("conversation", { cooling_ms: 60 });
  me.say(200);
  await me.replied(5);
  await me.until("state", (m) => m.state === "idle" && m.turn === undefined);
  await eventually(async () => assert.deepEqual(await rows("SELECT summary FROM conversations WHERE user_id = $1", me), [{ summary: "Summary of 10 lines." }]));
  assert.equal(main.sessions[0]!.closed, true);
  me.type("And six?");
  assert.equal((await me.until("answer.panel")).text, "Six.");
  const { context, history } = main.sessions[1]!.options;
  assert.match(context, /What was said earlier, in short: Summary of 10 lines\./);
  assert.deepEqual(history, []);
  await eventually(async () => assert.equal((await rows<{ kind: string }>("SELECT kind FROM usage_events WHERE user_id = $1 AND kind = 'summary'", me)).length, 1));
  // A short one is kept word by word.
  await wait(200);
  me.type("And seven?");
  await eventually(async () => assert.equal(main.sessions.length, 3));
  assert.deepEqual(main.sessions[2]!.options.history.map((h) => h.text), ["And six?", "Six."]);
  assert.equal((await rows("SELECT 1 FROM conversations WHERE user_id = $1", me)).length, 1);
  await change("conversation", { cooling_ms: 60_000 });
  me.close();
});

test("a long conversation is shortened while it goes on, and the voice is told anew", async () => {
  await change("conversation", { history_tokens: 100 });
  const long = "This is a rather long sentence that says nothing at all.";
  const me = await talker({ turns: () => [{ heard: long }, { say: long }] });
  await me.ready();
  for (let i = 1; i <= 5; i += 1) {
    me.say(200);
    await me.replied(i);
    await wait(30);
  }
  assert.ok(main.sessions.length >= 2, "it was connected anew");
  assert.match(main.sessions.at(-1)!.options.context, /in short: A short summary\./);
  assert.equal(main.sessions.at(-1)!.options.history.length, 6);
  assert.match(main.writes.at(-1)!.text, /^Older summary: A short summary\.\nUser: This is/);
  await change("conversation", { history_tokens: 4_000 });
  fine();
  me.close();
});

test("a conversation from yesterday is over", async () => {
  const me = await talker({ turns: () => [{ say: "Yes." }] });
  const { id } = me.account.user;
  await server.database.query("WITH c AS (INSERT INTO conversations (user_id, summary, started_at, last_at) VALUES ($1, 'Old.', now() - interval '20 hours', now() - interval '13 hours') RETURNING id) INSERT INTO messages (conversation_id, role, how, text) SELECT id, 'user', 'voice', 'Old words.' FROM c", [id]);
  me.type("Hello?");
  await me.until("answer.panel");
  assert.doesNotMatch(main.sessions[0]!.options.context, /earlier/);
  assert.deepEqual(main.sessions[0]!.options.history, []);
  // One that goes on and on ends after a day, at the next longer pause.
  await server.database.query("UPDATE conversations SET started_at = now() - interval '25 hours', last_at = now() - interval '1 hour' WHERE user_id = $1 AND summary IS NULL", [id]);
  const again = await talker({ turns: () => [{ say: "Yes." }] });
  again.close();
  fine();
  me.close();
});

test("a new server goes on where the last one stopped, and stopping writes down what was said", async () => {
  const database = await startDatabase();
  const start = async (voice: MockVoice): Promise<TestServer> => {
    const own = await startServer({}, { voices: choose(voice), on: database });
    await own.database.query("UPDATE settings SET value = '{\"typed_chat\": true, \"voice\": true}' WHERE key = 'features'");
    return own;
  };
  const first = await start(createMockVoice({ turns: [[{ heard: "I like tea." }, { say: "Noted in my heart only." }], [{ heard: "And?" }, { say: "And so on and so forth." }, () => new Promise(() => undefined)]] }));
  const me = await Talker.on(first, "restart@example.com");
  await me.ready();
  me.say();
  await me.replied();
  me.say();
  await me.until("state", (m) => m.state === "speaking" && m.turn === 2);
  await first.stop();

  const voice = createMockVoice({ turns: [[{ say: "Tea." }]] });
  const second = await start(voice);
  const again = new Talker(await connect(second, me.account), me.account);
  again.type("What do I like?");
  assert.equal((await again.until("answer.panel")).text, "Tea.");
  assert.deepEqual(voice.sessions[0]!.options.history.map((h) => h.text), ["I like tea.", "Noted in my heart only."], "a question without an answer is forgotten");
  again.close();
  await second.stop();
  await database.stop();
});

test("when the connection breaks, the reply is stopped and the conversation is still known", async () => {
  const me = await talker({ turns: [[{ heard: "Tell me." }, { say: "A long answer that nobody hears." }, () => new Promise(() => undefined)], [{ heard: "Again." }, { say: "Yes." }]] });
  await me.ready();
  me.say();
  await me.until("state", (m) => m.state === "speaking");
  me.close();
  await me.line.closed;
  await eventually(async () => assert.deepEqual(main.sessions[0]!.cancelled, [0]));
  const back = new Talker(await connect(server, me.account), me.account);
  await back.ready();
  back.say();
  await back.replied();
  assert.equal(main.sessions.length, 1, "it is the same conversation");
  fine();
  back.close();
});

test("the phone takes over a conversation, and the PC says so", async () => {
  const me = await talker({ turns: [[{ heard: "On the PC." }, { say: "Yes, and quite a long answer." }, () => new Promise(() => undefined)], [{ heard: "On the phone." }, { say: "Here too." }]] });
  await me.ready();
  me.say();
  await me.until("state", (m) => m.state === "speaking");
  const account = await signedIn(server, me.account.user.email, phone());
  const mobile = new Talker(await connect(server, account), account);
  await mobile.ready("phone");
  assert.equal((await me.until("notice")).text, "Moved to your phone");
  mobile.say();
  await mobile.replied();
  assert.equal(me.kinds().filter((k) => k.includes("phone") && k.startsWith("user")).length, 0, "nothing of it reaches the PC");
  me.say(); // it has no conversation any more
  await wait(50);
  assert.equal(main.sessions[0]!.asked.length, 2);
  fine();
  me.close();
  mobile.close();
});

test("sound that is no sound is refused, and a message for a conversation that is not there does nothing", async () => {
  const me = await talker({ turns: [] });
  me.line.socket.send(Buffer.alloc(40));
  assert.equal((await me.until("error")).code, "bad_sound");
  me.session = "0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b";
  me.say();
  me.interrupt(10);
  me.leave();
  me.line.send({ type: "ping" });
  await me.until("pong");
  assert.equal(main.sessions.length, 0);
  me.close();
});

/** Everything that is kept of what was said, and what is not. */
const keptOf = async (me: Talker): Promise<Record<string, number>> => (await rows<Record<string, number>>(
  `SELECT (SELECT count(*) FROM conversations WHERE user_id = $1)::int AS conversations, (SELECT count(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.user_id = $1)::int AS messages, (SELECT count(*) FROM greetings WHERE user_id = $1)::int AS greetings,
     (SELECT count(*) FROM turns WHERE user_id = $1)::int AS turns, (SELECT count(*) FROM memories WHERE user_id = $1)::int AS memories, (SELECT count(*) FROM reminders WHERE user_id = $1)::int AS reminders, (SELECT count(*) FROM routines WHERE user_id = $1)::int AS routines, (SELECT count(*) FROM usage_daily WHERE user_id = $1)::int AS used`, me))[0]!;
const forget = async (me: Talker): Promise<void> => assert.equal((await call(server, "DELETE", "/v1/conversations", undefined, me.account.tokens.access_token)).status, 204);

test("whoever deletes what was said begins at nothing, and their own lists and what was used stay", async () => {
  const me = await talker({ turns: [[{ say: "Good morning." }], [{ heard: "My secret is the blue door." }, { say: "Understood." }], [{ heard: "What is my secret?" }, { say: "I don't know." }]] });
  const mine = me.account.user.id;
  await server.database.query("INSERT INTO memories (user_id, text, source) VALUES ($1, 'I like tea', 'asked')", [mine]);
  await server.database.query("INSERT INTO reminders (user_id, kind, text, due_at) VALUES ($1, 'timer', '', now() + interval '1 hour')", [mine]);
  await server.database.query("INSERT INTO routines (user_id, name, steps) VALUES ($1, 'Work', '[]')", [mine]);
  await me.ready("app_start");
  await me.replied(0);
  await me.ready();
  me.say();
  await me.replied();
  await eventually(async () => assert.equal((await keptOf(me))["messages"], 3));
  await server.database.query("UPDATE conversations SET summary = 'A blue door.', outside_text = true WHERE user_id = $1", [mine]);
  const other = await talker({ turns: [[{ say: "Hello." }]] });
  await other.ready("app_start");
  await other.replied(0);
  await eventually(async () => assert.equal((await keptOf(other))["messages"], 1));

  await forget(me);
  assert.deepEqual(await keptOf(me), { conversations: 0, messages: 0, greetings: 0, turns: 2, memories: 1, reminders: 1, routines: 1, used: 1 });
  assert.equal((await keptOf(other))["messages"], 1);
  // The app knows that the conversation is over, and the next one knows nothing of it.
  assert.equal(me.kinds().at(-1), "idle");
  const again = createMockVoice({ id: "main", turns: [[{ heard: "What is my secret?" }, { say: "I don't know." }]] });
  chooser = choose(again);
  await me.ready();
  me.say();
  await me.replied();
  const { options } = again.sessions[0]!;
  assert.deepEqual([options.history, /blue door|earlier, in short/.test(options.context)], [[], false]);
  await eventually(async () => assert.deepEqual([await keptOf(me), (await rows<{ outside_text: boolean }>("SELECT outside_text FROM conversations WHERE user_id = $1", me))[0]!.outside_text], [{ conversations: 1, messages: 2, greetings: 0, turns: 3, memories: 1, reminders: 1, routines: 1, used: 1 }, false]));
  // Nobody has said anything yet, or not any more.
  await forget(me);
  await forget(me);
  for (const one of [me, other]) one.close();
});

test("what is going on when everything is deleted ends, and nothing of it is written down afterwards", async () => {
  const before = server.log.length;
  const held = Promise.withResolvers<void>();
  const me = await talker({ turns: [[{ heard: "Tell me a story about my blue door." }, { say: "Once upon a time there was a blue door." }, () => held.promise, { say: "It was locked." }], [{ say: "I am here." }]] });
  await me.ready();
  me.say();
  await me.until("state", ({ state }) => state === "speaking");
  const sounds = me.heardMs();
  await forget(me);
  assert.equal(me.kinds().at(-1), "idle");
  held.resolve();
  // What the app still says about it changes nothing.
  me.interrupt(500);
  me.line.send({ type: "turn.heard", session_id: me.session, turn: me.turn, first_sound_ms: 900, heard_ms: 500 });
  await wait(80);
  assert.ok(me.heardMs() >= sounds && main.sessions[0]!.closed);
  const { conversations, messages, turns } = await keptOf(me);
  assert.deepEqual([conversations, messages, turns], [0, 0, 1], "what it took is counted, without a word of it");

  // Something typed that has no answer yet, and one that waits behind it. Neither counts.
  const thinks = Promise.withResolvers<void>();
  main = createMockVoice({ id: "main", turns: [[() => thinks.promise, { say: "About the blue door." }], [{ say: "I am here." }]] });
  chooser = choose(main);
  me.type("And the blue door?");
  me.type("And the key?");
  await eventually(async () => { assert.equal(main.sessions[0]?.asked.length, 1); assert.equal((await rows<{ n: number }>("SELECT typed_messages AS n FROM usage_daily WHERE user_id = $1", me))[0]!.n, 2); });
  await forget(me);
  const answers = (): string[] => me.line.received.flatMap((one) => (one.type === "answer.panel" && one.text ? [one.text] : []));
  await eventually(async () => assert.deepEqual(answers(), Array.from({ length: 2 }, () => "I have left that, because you have just deleted what was said.")));
  thinks.resolve();
  await wait(50);
  assert.deepEqual([(await keptOf(me))["messages"], (await rows<{ n: number }>("SELECT typed_messages AS n FROM usage_daily WHERE user_id = $1", me))[0]!.n], [0, 0]);

  // Whoever says something while it is being deleted begins after that.
  const holds = await server.database.connect();
  await holds.query("BEGIN");
  await holds.query("LOCK TABLE conversations IN EXCLUSIVE MODE");
  const gone = forget(me);
  await wait(30);
  me.type("Are you there?");
  await wait(50);
  assert.equal(main.sessions.length, 1, "it waits");
  await holds.query("COMMIT");
  holds.release();
  await gone;
  await me.until("answer.panel", ({ text }) => text === "I am here.");
  await eventually(async () => assert.deepEqual((await said(me)).map(({ text }) => text), ["Are you there?", "I am here."]));
  assert.doesNotMatch(server.log.slice(before).join(""), /not_written|failed/);
  fine();
  me.close();
});

test("a summary that is still being written when everything is deleted does not bring it back", async () => {
  await change("conversation", { cooling_ms: 30 });
  const writes = Promise.withResolvers<void>();
  const turns = Array.from({ length: 4 }, (_, i) => [{ heard: `Blue door ${i}?` }, { say: `Blue door ${i}.` }]);
  const me = await talker({ turns: [...turns, [{ say: "Hello." }]], write: async () => { await writes.promise; return "A blue door."; } });
  await me.ready();
  for (const _ of turns) { me.say(); await me.replied(); }
  await eventually(async () => assert.equal(main.writes.length, 1));
  await forget(me);
  writes.resolve();
  await wait(50);
  assert.deepEqual([(await keptOf(me))["conversations"], (await keptOf(me))["messages"]], [0, 0]);
  await change("conversation", { cooling_ms: 60_000 });
  me.type("Hello.");
  await me.until("answer.panel");
  assert.doesNotMatch(JSON.stringify(main.sessions.at(-1)!.options), /lue door/);
  fine();
  me.close();
});
