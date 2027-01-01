import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import { greetingFor } from "../../src/conversation/prompt.ts";
import { type ProviderUsage, SPEAKS_ON_MS, type VoiceFailure } from "../../src/voice/provider.ts";
import { type Answer, answered, chunk, type Exchange, heard, inTurn, KEY, keyInfo, type Message, recordingOf, refused, type Script, silent, speechFor, spoken, startOpenRouter, toolCalls, unsettled } from "../standins/openrouter.ts";
import { allRequestsOver, connectTo, DONE, type Events, forever, FAILED, joined, microphone, MODELS, open, OPTIONS, pause, sayAndCommit, speak, talk, TOOLS, until, WHOLE } from "./helpers/chain.ts";

const [HEAR, HEAR_AGAIN, THINK, SPEAK] = [MODELS.hear.model, MODELS.hear.again!.model, MODELS.think.model, MODELS.speak.model];
/** The host that is quick, and costs four times as much. So it has a price of its own. */
const SPEAK_SOON = `${SPEAK}@${MODELS.speak.hindi_host}`;
const usageFor = (all: [ProviderUsage][], model: string): ProviderUsage[] => all.map(([usage]) => usage).filter((usage) => usage.model === model);

// -- Whole turns ----------------------------------------------------------------------------------

test("a spoken turn: the first sentence is spoken while the model still writes the second", async (t) => {
  const { server, voice, events } = await open(t, {
    hear: [heard(" How long is a leap year? ")],
    // The model stops here until the first sentence has gone to speech. Waiting for the whole reply would hang.
    think: [answered(["Certainly", ", sir.", " A leap", () => server.arrived("speak", 1), " year is long", "."])],
  });
  sayAndCommit(voice);
  assert.equal(events.all.length, 0, "nothing is told before the call has returned");
  await events.until("turn-end");

  assert.deepEqual(recordingOf(server.of("hear")[0]!), microphone(0, 1_000));
  assert.deepEqual(events.of("user-transcript"), [["How long is a leap year?", true]]);
  const [think] = server.of("think");
  assert.match(think!.body.messages[0].content, /^You are Sterling\.[^]*reads aloud exactly what you write[^]*Write every Hindi word in Devanagari/);
  assert.deepEqual(talk(think!), [["user", "How long is a leap year?"]]);
  assert.equal(think!.body.tools.length, TOOLS.length);
  // Always the same host first, because it remembers the instructions from one conversation to the next.
  assert.deepEqual(think!.body.provider, { data_collection: "deny", zdr: true, order: ["inference-net", "deepinfra", "coreweave"], allow_fallbacks: false });

  assert.deepEqual(events.sound(), joined(speechFor("Certainly, sir."), speechFor("A leap year is long.")));
  assert.deepEqual(events.of("assistant-transcript"), [["Certainly, sir.", false], ["Certainly, sir. A leap year is long.", false], ["Certainly, sir. A leap year is long.", true]]);
  assert.equal(events.of("turn-end").length, 1);
  assert.equal(events.all.at(-1)!.name, "turn-end");
  assert.deepEqual(events.of("error"), []);

  // One for each request. OpenRouter reports no cost for speech, so that is an estimate, by the letter.
  const usage = events.of("usage");
  assert.deepEqual(usageFor(usage, HEAR).map((u) => [u.audio_seconds, u.reported_cost_usd, u.estimated]), [[1.6, 0.0000444, undefined]]);
  assert.deepEqual(usageFor(usage, THINK).map((u) => [u.input.text, u.input.cached_text, u.output.text, u.reported_cost_usd, u.estimated]), [[300, 7_900, 21, 0.00041, undefined]]);
  assert.deepEqual(usageFor(usage, SPEAK_SOON).map((u) => [u.characters, u.reported_cost_usd, u.estimated]), [[15, undefined, true], [20, undefined, true]]);
  assert.equal(usage.length, 4);
});

test("an action is handed over once, the acknowledgement is spoken meanwhile, and the result goes back", async (t) => {
  const { server, voice, events } = await open(t, {
    hear: [heard("Chrome kholo")],
    think: [answered(["On it, sir.", toolCalls({ id: "call_00_x1", name: "app_open", args: { name: "Chrome" } })]), answered(["Chrome is open."])],
  });
  sayAndCommit(voice);
  await events.until("tool-call");
  assert.deepEqual(events.of("tool-call"), [[{ callId: "call_00_x1", name: "app_open", arguments: { name: "Chrome" } }]]);
  // The usage comes after the finish reason, which it repeats.
  await events.until("usage", 3);
  assert.deepEqual(events.sound(), speechFor("On it, sir."));
  assert.equal(events.of("tool-call").length, 1);
  assert.equal(server.of("think").length, 1, "nothing is asked before the result is in");
  assert.equal(events.of("turn-end").length, 0);

  voice.sendToolResult("call_00_x1", DONE);
  await events.until("turn-end");
  assert.deepEqual((server.of("think")[1]!.body.messages as Message[]).slice(1), [
    { role: "user", content: "Chrome kholo\n\n(Language: Hindi or Hinglish)" },
    { role: "assistant", content: "On it, sir.", tool_calls: [{ id: "call_00_x1", type: "function", function: { name: "app_open", arguments: '{"name":"Chrome"}' } }] },
    { role: "tool", tool_call_id: "call_00_x1", content: JSON.stringify(DONE) },
  ]);
  assert.equal(server.of("think")[1]!.body.session_id, server.of("think")[0]!.body.session_id);
  assert.deepEqual(events.sound(), joined(speechFor("On it, sir."), speechFor("Chrome is open.")));
  assert.deepEqual(events.finals(), ["On it, sir. Chrome is open."]);
  assert.equal(events.of("turn-end").length, 1);
  assert.equal(events.of("usage").length, 5);
});

test("two calls whose pieces arrive mixed: both go out, and one continuation follows when both results are in", async (t) => {
  const piece = (index: number, args: string): object => ({ index, function: { arguments: args } });
  const start = (index: number, id: string, name: string): object => ({ index, id, type: "function", function: { name, arguments: "" } });
  // The order of the pieces is that of OpenRouter's recorded stream, and so is the empty last chunk.
  const recorded = answered([
    { tool_calls: [start(0, "call_par_001", "app_open"), start(1, "call_par_002", "system_volume")] },
    { tool_calls: [piece(0, '{"name')] }, { tool_calls: [piece(1, '{"level')] }, { tool_calls: [piece(0, '":"Chrome"}')] }, { tool_calls: [piece(1, '":30}')] },
  ], { usageForm: "empty" });
  const { server, voice, events } = await open(t, { hear: [heard("Chrome khol do aur volume tees kar do")], think: [recorded, answered(["Ho gaya, sir."])] });
  sayAndCommit(voice);
  await events.until("tool-call", 2);
  assert.deepEqual(events.of("tool-call").map(([call]) => [call.callId, call.name, call.arguments]), [["call_par_001", "app_open", { name: "Chrome" }], ["call_par_002", "system_volume", { level: 30 }]]);
  const volume = { ...DONE, summary: "Volume is at 30." };
  voice.sendToolResult("call_par_002", volume);
  await events.until("usage", 2);
  await sleep(20);
  assert.equal(server.of("think").length, 1, "the first result alone must not continue the turn");
  voice.sendToolResult("call_par_001", DONE);
  await events.until("turn-end");
  assert.equal(server.of("think").length, 2);
  assert.deepEqual((server.of("think")[1]!.body.messages as Message[]).slice(3).map((m) => [m.tool_call_id, m.content]), [["call_par_001", JSON.stringify(DONE)], ["call_par_002", JSON.stringify(volume)]]);
});

test("speech runs two sentences at a time and hands them on in order", async (t) => {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const words = ["The first one is long.", "The second is quick.", "The third waits.", "So does the last."];
  const { server, voice, events } = await open(t, { think: [answered([words.join(" ")])], speak: { [words[0]!]: spoken({ halfway: () => held }) } });
  voice.sendText("Tell me four things.", true);
  await server.arrived("speak", 2);
  // The second has arrived whole, and still nothing of it may be heard.
  await until("the second is ready", () => server.of("speak").some((call) => call.ended));
  await sleep(30);
  assert.equal(server.of("speak").length, 2);
  assert.deepEqual(events.sound(), speechFor(words[0]!).slice(0, 2_400));
  release();
  await events.until("turn-end");
  assert.deepEqual(events.sound(), joined(...words.map(speechFor)));
  assert.equal(server.mostSpeaking(), 2);
});

test("the conversation is remembered, and whatever changes stays out of the first message", async (t) => {
  for (const context of ["It is 16:00.", ""]) {
    const { server, voice, events } = await open(t, { think: [answered(["It is four o'clock."]), answered(["Yes, sir."])] }, { options: { context } });
    voice.sendText("What time is it?", true);
    await events.until("turn-end");
    voice.updateContext("The app in front is now Excel.");
    voice.updateContext("The PC is offline.");
    voice.sendText("Is that right?", true);
    await events.until("turn-end", 2);
    assert.equal(server.of("hear").length, 0);
    assert.deepEqual(events.of("user-transcript"), [], "nobody has to be told what was typed");
    // The model reads the first message and then the actions. Its host remembers both only as long as neither changes.
    const [before, after] = server.of("think").map((call) => (call.body.messages as Message[]).filter((m) => m.role === "system").map((m) => m.content));
    const news = "The app in front is now Excel.\n\nThe PC is offline.";
    assert.deepEqual([before!.slice(1), after!.slice(1), after![0]], context ? [[context], [`${context}\n\n${news}`], before![0]] : [[], [news], before![0]]);
    assert.deepEqual(talk(server.of("think")[1]!), [["user", "What time is it?"], ["assistant", "It is four o'clock."], ["user", "Is that right?"]]);
    assert.deepEqual(events.finals(), ["It is four o'clock.", "Yes, sir."]);
  }
});

test("what has happened between two turns stands between them", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["It is in the bin."]), answered(["It is in Downloads."])] });
  voice.sendText("Where is it?", true);
  voice.happened("The file is back in Downloads.");
  await events.until("turn-end");
  voice.sendText("And now?", true);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[0]!), [["user", "Where is it?"]]);
  assert.deepEqual(talk(server.of("think")[1]!), [["user", "Where is it?"], ["assistant", "It is in the bin."], ["assistant", "The file is back in Downloads."], ["user", "And now?"]]);
});

test("what has happened is not forgotten if nothing was heard after it", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard(""), heard("Where is it?")], think: [answered(["In Downloads."])] });
  voice.happened("The file is back in Downloads.");
  sayAndCommit(voice);
  await events.until("turn-end");
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[0]!), [["assistant", "The file is back in Downloads."], ["user", "Where is it?"]]);
});

test("what was said before stands in front of the first turn, without the ready-made words", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["Quite."])] }, { settings: { first_words: WHOLE.first_words }, options: { address: "sir", history: [
    { who: "assistant", text: "Good morning, sir. What do you have in mind?" }, { who: "user", text: "क्रोर क्या है?" }, { who: "assistant", text: "एक पल, सर। सौ लाख।" },
    { who: "user", text: "Find my bill." }, { who: "assistant", text: "One moment, ma'am. I'm checking now. There are two." }, { who: "user", text: "Why?" }, { who: "assistant", text: "Yes, sir." }, { who: "assistant", text: "" }, { who: "user", text: "And then?" }, { who: "user", text: "Thanks." }, { who: "assistant", text: "Not at all." }, { who: "user", text: "And now?" },
  ] } });
  voice.sendText("Nice weather.", true);
  await events.until("turn-end");
  assert.deepEqual(talk(server.of("think")[0]!), [
    ["assistant", "Good morning, sir. What do you have in mind?"], ["user", "क्रोर क्या है?"], ["assistant", "सौ लाख।"], ["user", "Find my bill."], ["assistant", "There are two."], ["user", "Thanks."], ["assistant", "Not at all."], ["user", "Nice weather."],
  ], "and without the questions that got no answer");
});

test("the model is told the language of everything that is said or typed", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("Chrome खोल दो।"), heard("Is it open?"), heard("ફોલ્ડર ઓપન કરો.")], think: Array.from({ length: 5 }, () => answered(["Yes."])) });
  for (const turn of [1, 2, 3]) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
  }
  // The small words show the language of what is typed in Latin letters.
  voice.sendText("Volume kam karo", true);
  await events.until("turn-end", 4);
  voice.sendText("Lower the volume", false);
  await events.until("turn-end", 5);
  const { messages } = server.of("think")[4]!.body as { messages: Message[] };
  const [hindi, english] = ["(Language: Hindi or Hinglish)", "(Language: English)"];
  assert.deepEqual(messages.filter((m) => m.role === "user").map((m) => m.content), [`Chrome खोल दो।\n\n${hindi}`, `Is it open?\n\n${english}`, `फोल्डर ओपन करो.\n\n${hindi}`, `Volume kam karo\n\n${hindi}`, `Lower the volume\n\n${english}`]);
  // The voice follows the language of the question.
  assert.deepEqual(server.of("speak").map((call) => call.body.voice.includes("hm_omega")), [true, false, true, true]);
});

test("Hindi that was written down in Gujarati or Punjabi letters is put into its own", async (t) => {
  const written = {
    "ડાઉનલોડ્સ ફોલ્ડર ઓપન કરો.": "डाउनलोड्स फोल्डर ओपन करो.", "ਮੇਰਾ ATM PIN ਯਾਦ ਰੱਖ ਲਓ 4297।": "मेरा ATM PIN याद रख लओ 4297।", "ਮੈਂ ਪੰਜ ਵਜੇ ਜਾਵਾਂਗਾ": "मैं पंज वजे जावांगा",
    // "Shaam", with the two signs that the model sends. An editor may turn them into one.
    "\u0a38\u0a3c\u0a3e\u0a2e": "शाम", "शुक्रिया, that's all.": "शुक्रिया, that's all.",
  };
  const { voice, events } = await open(t, { hear: Object.keys(written).map((words) => heard(words)), think: Object.keys(written).map(() => answered(["Yes."])) });
  for (const turn of Object.keys(written).keys()) {
    sayAndCommit(voice);
    await events.until("turn-end", turn + 1);
  }
  assert.deepEqual(events.of("user-transcript").map(([words]) => words), Object.values(written));
});

test("a reply that is only to be read is shown while it is written, and nothing of it goes to speech", async (t) => {
  const { server, voice, events } = await open(t, {
    think: [answered(["A crore is ", "a hundred lakh. That", () => events.until("assistant-transcript"), " is ten million."]), answered(["One. Two. And", forever]), answered(["Three."])],
  });
  voice.sendText("What is a crore?", false);
  await events.until("turn-end");
  assert.deepEqual(events.of("assistant-transcript"), [["A crore is a hundred lakh.", false], ["A crore is a hundred lakh. That is ten million.", false], ["A crore is a hundred lakh. That is ten million.", true]]);
  // What was shown was read, whatever has been heard of it.
  voice.cancelReply(0);
  assert.equal(events.of("assistant-transcript").length, 3);
  voice.sendText("Count.", false);
  await events.until("assistant-transcript", 5);
  voice.cancelReply(0);
  assert.deepEqual(events.names().slice(-3), ["usage", "assistant-transcript", "turn-end"]);
  voice.sendText("Go on.", false);
  await events.until("turn-end", 3);
  assert.deepEqual(events.finals(), ["A crore is a hundred lakh. That is ten million.", "One. Two.", "Three."]);
  assert.deepEqual(talk(server.of("think")[2]!).slice(2), [["user", "Count."], ["assistant", "One. Two."], ["user", "Go on."]]);
  assert.deepEqual([server.of("speak").length, events.of("audio").length], [0, 0]);
});

test("what the server lets the assistant say by itself is never taken for the user's words", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["Good morning, sir."]), answered(["Very well."]), answered(["Goodbye."])] });
  voice.prompt("Greet the user.", true);
  await events.until("turn-end");
  assert.deepEqual(events.sound(), speechFor("Good morning, sir."));
  assert.deepEqual(events.of("user-transcript"), []);
  const [greeting] = server.of("think");
  assert.deepEqual(talk(greeting!), [["user", "(From the app, not from the user)\nGreet the user."]]);
  assert.match(greeting!.body.messages[0].content, /begins with "\(From the app, not from the user\)" comes from the app/);
  // The list of actions stays, so that the host still knows the beginning.
  assert.deepEqual([greeting!.body.tool_choice, greeting!.body.tools.length], ["none", TOOLS.length]);
  voice.sendText("How are you?", true);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!), [["assistant", "Good morning, sir."], ["user", "How are you?"]]);
  assert.equal(server.of("think")[1]!.body.tool_choice, undefined);
  voice.prompt("Say goodbye.", false);
  await events.until("turn-end", 3);
  assert.deepEqual([events.finals().at(-1), server.of("speak").length], ["Goodbye.", 2]);
});

// -- Interruptions --------------------------------------------------------------------------------

test("an interruption stops everything at once, and only what was heard is remembered", async (t) => {
  const [first, second] = ["The old king had six sons and a very clever horse.", "The other three came a week later."] as const;
  const { server, voice, events } = await open(t, {
    hear: [heard("Ek kahani sunao"), heard("Ruko, doosri wali")],
    think: [answered([`${first} ${second} It will be`, forever]), answered(["Another one, then."])], speak: { [second]: spoken({ halfway: forever }) },
  });
  sayAndCommit(voice);
  await events.until("assistant-transcript", 2);
  await until("the second sentence has begun", () => events.sound().length >= speechFor(first).length + 2_400);
  const before = events.all.length;
  // The first sentence has 50 letters and takes 1000 ms. After 500 ms, 25 of them have been heard.
  voice.cancelReply(500);
  assert.deepEqual(events.all.slice(before).map((event) => event.name), ["usage", "usage", "assistant-transcript", "turn-end"]);
  assert.deepEqual(events.finals(), ["The old king had six sons—"]);
  const [think, speech] = events.all.slice(before).map((event) => event.args[0] as ProviderUsage);
  assert.ok(think!.estimated && think!.input.text > 3_000 && think!.output.text > 20, JSON.stringify(think));
  assert.deepEqual([speech!.estimated, speech!.characters], [true, second.length]);

  const after = events.all.length;
  await allRequestsOver(server);
  await sleep(20);
  assert.equal(events.all.length, after, "nothing may follow");
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!), [["user", "Ek kahani sunao"], ["assistant", "The old king had six sons—"], ["user", "Ruko, doosri wali"]]);
});

test("a sentence that is ready and waiting is thrown away by an interruption", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["This one is being said. This one waits."])], speak: { "This one is being said.": spoken({ halfway: forever }) } });
  voice.sendText("Hello", true);
  await events.until("audio");
  await until("the second is ready", () => server.of("speak").some((call) => call.ended));
  await sleep(20);
  voice.cancelReply(50);
  const after = events.all.length;
  await allRequestsOver(server);
  await sleep(20);
  assert.equal(events.all.length, after, "nothing may follow");
  assert.equal(events.sound().length, 2_400);
  assert.deepEqual(events.finals(), [""], "in 50 ms not even the first word was heard");
});

test("an interruption after the last sound was handed on cuts the conversation back, and tells the shorter text once more", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["It is four o'clock. Your meeting starts in ten minutes."]), answered(["Of course."]), answered(["Certainly."])] });
  voice.sendText("What is next?", true);
  await events.until("turn-end");
  const told = (from: number): unknown[][] => events.all.slice(from).map(({ name, args }) => [name, ...args]);
  let from = events.all.length;
  // 380 ms for the first sentence and 700 for the second: all of it was heard.
  voice.cancelReply(1_080);
  assert.deepEqual(told(from), []);
  // 400 of the 700 ms of the second: 20 of its 35 letters.
  voice.cancelReply(780);
  assert.deepEqual(told(from), [["assistant-transcript", "It is four o'clock. Your meeting starts—", true]]);
  // What is gone does not come back.
  voice.cancelReply(1_080);
  assert.equal(told(from).length, 1);
  voice.sendText("Move it.", true);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!)[1], ["assistant", "It is four o'clock. Your meeting starts—"]);
  // Nothing of the second reply was heard, so as far as the user knows it was never said.
  from = events.all.length;
  voice.cancelReply(0);
  assert.deepEqual(told(from), [["assistant-transcript", "", true]]);
  voice.sendText("Hello?", true);
  await events.until("turn-end", 3);
  // And what got no answer is not asked again together with the next question.
  assert.deepEqual(talk(server.of("think")[2]!).slice(2), [["user", "Hello?"]]);
});

test("words interrupted before they were written down count with the next turn", async (t) => {
  const { server, voice, events } = await open(t, { hear: [silent, heard("Chrome kholo aur volume kam karo")], think: [answered(["Zaroor."])] });
  speak(voice, 1_000, 0);
  voice.commitUserTurn();
  await server.arrived("hear", 1);
  voice.cancelReply(0);
  assert.deepEqual(events.names(), ["usage", "turn-end"]);
  assert.deepEqual(events.of("usage").map(([u]) => [u.audio_seconds, u.estimated]), [[1, true]]);
  speak(voice, 500, 16_000);
  voice.commitUserTurn();
  await events.until("turn-end", 2);
  assert.deepEqual(recordingOf(server.of("hear")[1]!), microphone(0, 1_500));
});

test("speaking on without a reported interruption ends the old turn first, and a second end is ignored", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("Ek"), heard("Do")], think: [answered(["One.", forever]), answered(["Two."])] });
  sayAndCommit(voice);
  await server.arrived("think", 1);
  voice.commitUserTurn();
  assert.equal(events.of("turn-end").length, 0);
  sayAndCommit(voice);
  assert.equal(events.of("turn-end").length, 1);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!), [["user", "Ek Do"]], "nothing was heard in between");
});

test("a sentence that a pause has cut in two is answered as one, whatever the reply to its first half has come to", async (t) => {
  const [first, second] = ["What is a good name", "for a black cat?"];
  const about = (call: { body: { messages: Message[] } }): string[] => call.body.messages.filter(({ role }) => role !== "system").map(({ role, content }) => `${role}: ${content}`);
  const cut: [string, Answer, (events: Events) => Promise<void>, number, string][] = [
    ["not begun", silent, async () => {}, 0, ""],
    ["being said", answered(["For whom, sir? A friend", forever]), (events) => events.until("audio", 2), 0, ""],
    ["complete", answered(["For whom, sir?"]), (events) => events.until("turn-end"), 0, ""],
    // The first words only bridge the wait. They answer nothing.
    ["the first words were heard", answered(["For whom, sir?"]), (events) => events.until("turn-end"), 230, "One moment."],
  ];
  for (const [name, reply, when, heardMs, left] of cut) await t.test(name, async (t) => {
    const { server, voice, events } = await open(t, { hear: [heard(first), heard(second)], think: [reply, answered(["Midnight."])], speak: { "One moment.": spoken({ sound: speechFor("One moment.") }) } }, { settings: { first_words: { ...WHOLE.first_words, english: { ...WHOLE.first_words.english, question: ["One moment."] } } } });
    await until("the first words are ready", () => server.of("speak").length >= 6);
    await sleep(20);
    sayAndCommit(voice);
    await server.arrived("think", 1);
    await when(events);
    voice.cancelReply(heardMs);
    assert.equal(events.finals().at(-1), left);
    sayAndCommit(voice);
    await events.until("turn-end", 2);
    assert.deepEqual(events.of("user-transcript"), [[first, true], [second, true]], "the app is told each part by itself");
    assert.deepEqual(about(server.of("think")[1]!), [`user: ${first} ${second}\n\n(Language: English. Already said: "One moment.")`]);
  });
});

test("whoever stops a request and says something else a little later is not answered to both", async (t) => {
  for (const known of [true, false]) await t.test(known ? "its words were known" : "it was not written down yet", async (t) => {
    const { server, voice, events } = await open(t, { hear: [known ? heard("Tell me a long story.") : silent, heard("What is 15 percent of 200?")], think: [...(known ? [silent] : []), answered(["It is 30."])] });
    sayAndCommit(voice);
    await server.arrived(known ? "think" : "hear", 1);
    voice.cancelReply(0);
    await sleep(SPEAKS_ON_MS + 30);
    speak(voice, 500, 16_000);
    voice.commitUserTurn();
    await events.until("turn-end", 2);
    assert.deepEqual(recordingOf(server.of("hear")[1]!), microphone(16_000, 500));
    assert.deepEqual(talk(server.of("think").at(-1)!), [["user", "What is 15 percent of 200?"]]);
  });
});

test("a cough while the assistant thinks does not take the question away", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("What is the capital of Australia?"), heard("")], think: [silent, answered(["Canberra."])] });
  sayAndCommit(voice);
  await server.arrived("think", 1);
  voice.cancelReply(0);
  speak(voice, 400, 16_000);
  voice.commitUserTurn();
  await events.until("turn-end", 2);
  assert.deepEqual(events.of("user-transcript"), [["What is the capital of Australia?", true], ["", true]]);
  assert.deepEqual([talk(server.of("think").at(-1)!), events.finals(), events.of("error")], [[["user", "What is the capital of Australia?"]], ["Canberra."], []]);
  // So does a key that was only tapped, whose sound is too short to be written down.
  sayAndCommit(voice);
});

test("a question that its host refuses does not spoil the ones after it", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("Something that nobody may ask."), heard("What is two and two?")], think: [refused(403, "flagged"), answered(["Four."])] });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.of("error").map(([{ kind }]) => kind), ["refused"]);
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think").at(-1)!), [["user", "What is two and two?"]]);
  assert.deepEqual(events.finals(), ["Four."]);
});

test("what was answered, or has called an action, stays a turn of its own", async (t) => {
  const { server, voice, events } = await open(t, {
    hear: [heard("What time is it?"), heard("Open Chrome"), heard("and make it louder"), heard("please")],
    think: [answered(["It is noon, sir."]), answered([toolCalls({ id: "a", name: "app_open", args: { name: "Chrome" } })]), answered([forever]), answered(["Very well."])],
  });
  sayAndCommit(voice);
  await events.until("turn-end");
  voice.cancelReply(160);
  sayAndCommit(voice);
  await events.until("tool-call");
  voice.cancelReply(0);
  sayAndCommit(voice);
  await server.arrived("think", 3);
  voice.cancelReply(0);
  sayAndCommit(voice);
  await events.until("turn-end", 4);
  assert.deepEqual(talk(server.of("think")[3]!).map(([who, text]) => [who, who === "tool" ? "" : text]), [["user", "What time is it?"], ["assistant", "It is—"], ["user", "Open Chrome"], ["assistant", null], ["tool", ""], ["user", "and make it louder please"]]);
});

test("an action that was interrupted is still answered, with its real result when that comes", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered([toolCalls({ id: "a", name: "app_open", args: { name: "Chrome" } }, { id: "b", name: "system_lock", args: "" })]), answered(["Right."])] });
  voice.sendText("Open Chrome and lock the PC.", true);
  await events.until("tool-call", 2);
  assert.deepEqual(events.of("tool-call")[1]![0].arguments, {}, "no arguments at all means that none are needed");
  voice.cancelReply(0);
  assert.equal(events.of("turn-end").length, 1);
  voice.sendToolResult("a", DONE);
  voice.sendText("Never mind.", true);
  await events.until("turn-end", 2);
  const results = (server.of("think")[1]!.body.messages as Message[]).filter((m) => m.role === "tool").map((m) => JSON.parse(m.content!) as ActionResult);
  assert.deepEqual(results.map((result) => [result.ok, result.code]), [[true, "done"], [false, "cancelled"]]);
});

// -- Writing down in a pause ----------------------------------------------------------------------

test("the words are written down in the pause before the turn ends, and only once", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("Chrome kholo")], think: [answered(["Ji, sir."])] });
  // Quiet before the first word is no pause, and what the app calls speech is none either, however soft it is.
  pause(voice, 300);
  for (let at = 0; at < 300; at += 20) voice.sendAudio(new Uint8Array(640), false);
  speak(voice);
  pause(voice, 140);
  await sleep(20);
  assert.equal(server.of("hear").length, 0);
  pause(voice, 60);
  await server.arrived("hear", 1);
  assert.deepEqual(events.all, [], "nothing is told before the turn ends");
  pause(voice, 400);
  voice.commitUserTurn();
  await events.until("turn-end");
  assert.equal(server.of("hear").length, 1);
  assert.deepEqual(recordingOf(server.of("hear")[0]!), joined(new Int16Array(600 * 16), microphone(0, 1_000), new Int16Array(160 * 16)));
  assert.deepEqual(events.of("user-transcript"), [["Chrome kholo", true]]);
  assert.equal(usageFor(events.of("usage"), HEAR).length, 1);
});

/** An answer that comes when the test says so. */
const later = (answer: Answer): { answer: Answer; come: () => void } => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { answer: async (call) => { await promise; await answer(call); }, come: resolve };
};

test("after a pause in the middle of a sentence it is written down again with everything, and what was understood by then is shown", async (t) => {
  const first = later(heard("Chrome kholo"));
  const { server, voice, events } = await open(t, { hear: [first.answer, heard("Chrome kholo aur volume kam karo")], think: [answered(["Zaroor."])] });
  speak(voice, 1_000, 0);
  pause(voice);
  await server.arrived("hear", 1);
  speak(voice, 500, 16_000);
  await sleep(20);
  assert.equal(events.all.length, 0);
  // It costs as much when it is broken off, so it may run on.
  first.come();
  await events.until("usage");
  assert.deepEqual(events.of("user-transcript"), [["Chrome kholo", false]]);
  pause(voice);
  voice.commitUserTurn();
  await events.until("turn-end");
  assert.deepEqual(events.of("user-transcript"), [["Chrome kholo", false], ["Chrome kholo aur volume kam karo", true]]);
  const [one, two] = server.of("hear");
  assert.equal(server.of("hear").length, 2);
  assert.equal(recordingOf(two!).length - recordingOf(one!).length, (500 + 200) * 16);
  assert.deepEqual(usageFor(events.of("usage"), HEAR).map((u) => [u.audio_seconds, u.estimated]), [[1.6, undefined], [1.6, undefined]]);
});

test("words of an earlier pause never follow newer ones, nor the final ones, but all are counted", async (t) => {
  const [a, b, c] = [later(heard("Open")), later(heard("Open Chrome and")), later(heard("Open Chrome and close"))];
  const { server, voice, events } = await open(t, { hear: [a.answer, b.answer, c.answer, heard(" ."), heard("Open Chrome and close it")], think: [answered(["Very well."])] });
  for (const count of [1, 2, 3]) {
    speak(voice, 300, count * 1_000);
    pause(voice);
    await server.arrived("hear", count);
  }
  speak(voice, 300);
  b.come();
  await events.until("user-transcript");
  a.come();
  await events.until("usage", 2);
  assert.deepEqual(events.of("user-transcript"), [["Open Chrome and", false]], "the older one came too late");
  // A pause in which nothing was understood shows nothing.
  pause(voice);
  await server.arrived("hear", 4);
  await until("it is written down", () => server.of("hear")[3]!.ended);
  speak(voice, 300);
  await events.until("usage", 3);
  voice.commitUserTurn();
  await events.until("turn-end");
  c.come();
  await events.until("usage", 7);
  assert.deepEqual(events.of("user-transcript"), [["Open Chrome and", false], ["Open Chrome and close it", true]]);
  assert.deepEqual(usageFor(events.of("usage"), HEAR).map((u) => u.estimated), Array(5).fill(undefined));
});

test("when the early request fails, the turn is as it would have been without it", async (t) => {
  for (const when of ["before the end of the turn", "after it"]) {
    const { promise: committed, resolve: commit } = Promise.withResolvers<void>();
    const busy = refused(403, "busy", { error_type: "provider_overloaded" });
    const { server, voice, events } = await open(t, { hear: [when === "after it" ? async (call) => { await committed; busy(call); } : busy, heard("Chrome kholo")], think: [answered(["Ji, sir."])] });
    speak(voice);
    pause(voice);
    await server.arrived("hear", 1);
    if (when !== "after it") await sleep(20);
    voice.commitUserTurn();
    commit();
    await events.until("turn-end");
    assert.deepEqual(events.of("error"), [], when);
    assert.deepEqual(events.of("user-transcript"), [["Chrome kholo", true]]);
    assert.equal(server.of("hear").length, 2);
    assert.deepEqual(recordingOf(server.of("hear")[1]!).length, 1_200 * 16);
  }
});

test("speaking on after the end of the turn, while the early request still runs, makes one request of both parts", async (t) => {
  const { server, voice, events } = await open(t, { hear: [silent, heard("Chrome kholo aur volume kam karo")], think: [answered(["Zaroor."])] });
  speak(voice, 1_000, 0);
  pause(voice);
  voice.commitUserTurn();
  await server.arrived("hear", 1);
  speak(voice, 500, 16_000);
  voice.cancelReply(0);
  assert.deepEqual(events.names(), ["usage", "turn-end"]);
  voice.commitUserTurn();
  await events.until("turn-end", 2);
  assert.deepEqual(recordingOf(server.of("hear")[1]!), joined(microphone(0, 1_000), new Int16Array(200 * 16), microphone(16_000, 500)));
});

test("stopping in the same moment as the end of the turn leaves no request behind either", async (t) => {
  const { server, voice, events } = await open(t, { hear: [silent] });
  speak(voice);
  pause(voice);
  await server.arrived("hear", 1);
  voice.commitUserTurn();
  voice.cancelReply(0);
  await allRequestsOver(server);
  assert.deepEqual(events.names(), ["usage", "turn-end"]);
});

test("while a key is held, a long quiet part can be a low voice, so all of it is written down", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("Write to"), heard("Write to Meera")], think: [answered(["Yes."])] });
  speak(voice, 1_000, 0);
  speak(voice, 200, 16_000, true);
  await server.arrived("hear", 1);
  speak(voice, 800, 19_200, true);
  voice.commitUserTurn(true);
  await events.until("turn-end");
  assert.deepEqual(server.of("hear").map((call) => recordingOf(call).length / 16), [1_160, 2_000]);
  assert.deepEqual(events.of("user-transcript"), [["Write to Meera", true]]);
});

test("a long speech is not paid for again at every breath", async (t) => {
  const { server, voice, events } = await open(t, { hear: Array.from({ length: 24 }, () => heard("So", null)), think: [answered(["I see."])] });
  for (let at = 0; at < 60_000; at += 2_500) {
    speak(voice, 2_300, at);
    pause(voice, 200);
    await sleep(3);
  }
  voice.commitUserTurn();
  await events.until("turn-end");
  const seconds = server.of("hear").map((call) => recordingOf(call).length / 16_000);
  assert.ok(seconds.at(-1)! > 59 && seconds.length < 10, String(seconds));
  assert.ok(seconds.reduce((sum, one) => sum + one, 0) < 4 * 60, "every pause would make 756 seconds of it");
});

test("closing in a pause leaves no request behind, and what was begun is counted", async (t) => {
  const { server, voice, events } = await open(t, { hear: [silent] });
  speak(voice);
  pause(voice);
  await server.arrived("hear", 1);
  await voice.close();
  await allRequestsOver(server);
  // Some models charge for every second that has begun.
  assert.deepEqual(events.all.map(({ name, args: [usage] }) => [name, (usage as ProviderUsage).audio_seconds, (usage as ProviderUsage).estimated]), [["usage", 2, true]]);

  // The same when the user has spoken on, or has finished before it was written down.
  for (const finished of [false, true]) {
    const other = await open(t, { hear: [silent, ...(finished ? [silent] : [])] });
    speak(other.voice);
    pause(other.voice);
    await other.server.arrived("hear", 1);
    speak(other.voice);
    if (finished) {
      other.voice.commitUserTurn();
      await other.server.arrived("hear", 2);
    }
    await other.voice.close();
    await allRequestsOver(other.server);
    assert.deepEqual(other.events.of("usage").map(([usage]) => usage.audio_seconds), finished ? [2, 3] : [2]);
    assert.deepEqual(other.events.names(), ["usage"]);
  }
});

// -- Failures -------------------------------------------------------------------------------------

test("connecting fails with a kind and a code, and never shows the key", async (t) => {
  const servers = { quiet: await startOpenRouter({ key: silent }), spent: await startOpenRouter({ key: keyInfo(0) }), busy: await startOpenRouter({ key: refused(429, "Rate limit exceeded", undefined, { "Retry-After": "60" }) }), fine: await startOpenRouter({ key: keyInfo(20.5) }), gone: await startOpenRouter({}) };
  await servers.gone.close();
  t.after(() => Promise.all([servers.quiet, servers.spent, servers.busy, servers.fine].map((server) => server.close())));
  const cases: [string, string, string, { url: string }, string?][] = [
    ["a refused key", "auth", "401", servers.fine, "sk-or-v1-wrong"], ["a spent cap", "quota", "openrouter_key_limit", servers.spent], ["too many requests", "rate_limit", "429", servers.busy],
    ["nobody there", "network", "ECONNREFUSED", servers.gone], ["no answer", "timeout", "no_answer", servers.quiet],
  ];
  const settings = { patience: { connect_ms: 100, hear: { again_after_ms: 1, give_up_after_ms: 2 }, think: { again_after_ms: 1, give_up_after_ms: 2 }, speak: { again_after_ms: 1, give_up_after_ms: 2 }, silent_ms: 1 } };
  for (const [what, kind, code, server, key] of cases) {
    const provider = connectTo(server, kind === "timeout" ? { settings, patience: settings.patience } : {}, key);
    await assert.rejects(provider.connect(OPTIONS), (error: VoiceFailure) => {
      assert.deepEqual([error.kind, error.code, error.fatal], [kind, code, kind === "auth" || kind === "quota"], what);
      assert.ok(!`${error.message} ${error.stack}`.includes("sk-or"), what);
      return true;
    });
  }
  assert.throws(() => connectTo(servers.fine, {}, `${KEY}\n${KEY}`), { kind: "auth", code: "bad_key" }, "Node would show such a key in its own error");
  const voice = await connectTo(servers.fine).connect(OPTIONS);
  await voice.close();
  assert.deepEqual(Object.values(servers).flatMap((server) => server.problems), []);
});

test("the health check asks for as little as possible, and for no step that is known to work", async (t) => {
  const spent: ProviderUsage[] = [];
  const server = await startOpenRouter({
    hear: [heard(""), refused(503, "down"), refused(503, "down"), refused(503, "down"), heard("")], think: [answered(["Yes."]), answered(["Yes."]), refused(503, "down"), refused(503, "down"), answered(["Yes."]), answered(["Yes."])],
  });
  t.after(() => server.close());
  const provider = connectTo(server, { extras: { spent: (usage) => spent.push(usage) } });
  const asked = async (check: () => Promise<unknown> = () => provider.check(AbortSignal.timeout(3_000))): Promise<string[]> => {
    const before = server.calls.length;
    await check();
    return server.calls.slice(before).map((call) => call.path).sort();
  };
  assert.deepEqual(await asked(), ["hear", "speak", "think"]);
  assert.deepEqual([recordingOf(server.of("hear")[0]!).length, server.of("think")[0]!.body.max_completion_tokens, "tools" in server.of("think")[0]!.body], [3_200, 16, false]);
  assert.deepEqual(spent.map((usage) => usage.model).sort(), [THINK, SPEAK, HEAR].sort());
  // The text model is the cheapest, and proves the key as well.
  assert.deepEqual(await asked(), ["think"]);
  assert.deepEqual(await asked(() => assert.rejects(provider.check(AbortSignal.timeout(3_000)), { kind: "outage", code: "503" })), ["think", "think"]);

  // A turn has shown that one step does not work. From then on it is asked for each time, until it does.
  const voice = await provider.connect(OPTIONS);
  sayAndCommit(voice);
  await new Promise<void>((resolve) => voice.on("turn-end", resolve));
  await voice.close();
  assert.equal(server.of("hear").length, 3);
  // One host still does not answer, but the turn would work with the other one.
  assert.deepEqual(await asked(), ["hear", "hear", "think"]);
  assert.deepEqual(await asked(), ["think"]);
  assert.deepEqual(server.problems, []);
});

test("a voice that sends only silence does not pass the health check", async (t) => {
  const server = await startOpenRouter({ hear: [heard("")], think: [answered(["Yes."])], speak: { "Yes.": spoken({ sound: new Int16Array(4_800) }) } });
  t.after(() => server.close());
  await assert.rejects(connectTo(server).check(AbortSignal.timeout(3_000)), { kind: "protocol", code: "no_sound" });
});

test("a summary is written by the same model, and a failure says only its kind", async (t) => {
  const server = await startOpenRouter({ think: [answered(["The user likes tea. ", "The assistant has explained it."]), refused(503, "The user likes tea"), refused(503, "The user likes tea"), silent, answered(["Tea."])] });
  t.after(() => server.close());
  const spent: ProviderUsage[] = [];
  const provider = connectTo(server, { patience: { think: { again_after_ms: 60, give_up_after_ms: 2_000 } }, extras: { spent: (usage) => spent.push(usage) } });
  const { text, usage } = await provider.write("Sum it up.", "User: I like tea.", AbortSignal.timeout(3_000));
  assert.deepEqual([text, usage.model, usage.reported_cost_usd], ["The user likes tea. The assistant has explained it.", THINK, 0.00041]);
  assert.deepEqual(server.of("think")[0]!.body.messages, [{ role: "system", content: "Sum it up." }, { role: "user", content: "User: I like tea." }]);
  await assert.rejects(provider.write("Sum it up.", "User: I like tea.", AbortSignal.timeout(3_000)), (error: VoiceFailure) => error.kind === "outage" && !/tea/.test(`${error.stack}`));
  // A silent host is given up as in a turn. What it may have cost is told apart from the summary.
  const again = await provider.write("Sum it up.", "User: I like tea.", AbortSignal.timeout(3_000));
  assert.deepEqual([again.text, again.usage.estimated, spent.map((one) => one.estimated)], ["Tea.", undefined, [true]]);
  assert.deepEqual(server.problems, []);
});

test("a refusal in mid-turn ends that turn with its kind, quotes nothing, and the next turn works", async (t) => {
  // The company's own words can hold what the user said, so none of them may be passed on.
  const words = "Your input 'private words' was flagged";
  const twice = (answer: Answer): Answer[] => [answer, answer];
  const errorLine: Answer = (call) => {
    call.begin(200, { "Content-Type": "text/event-stream" });
    call.end(chunk({ content: "" }, "error", { error: { code: 429, message: words, metadata: { error_type: "rate_limit_exceeded" } } }));
  };
  const cases: [string, Script, string, string, boolean][] = [
    ["rate limit", { think: twice(refused(429, words, { error_type: "rate_limit_exceeded" }, { "Retry-After": "1" })) }, "rate_limit", "rate_limit_exceeded", false],
    ["no credit", { think: [refused(402, words, { limit_source: "openrouter_credits" })] }, "quota", "openrouter_credits", true],
    ["a spent cap comes as 403", { think: [refused(403, words, { limit_source: "openrouter_key_limit" })] }, "quota", "openrouter_key_limit", true],
    ["blocked words", { think: [refused(403, words, { error_type: "content_policy_violation" })] }, "refused", "content_policy_violation", false],
    ["no host that keeps nothing", { think: twice(refused(404, words)) }, "other", "404", false],
    ["host down", { hear: twice(refused(502, words)) }, "outage", "502", false],
    ["overloaded", { hear: twice(refused(503, words, { error_type: "provider_overloaded" })) }, "outage", "provider_overloaded", false],
    ["an error with status 200", { hear: twice((call) => call.json(200, { error: { code: 504, message: words } })) }, "timeout", "504", false],
    ["an error as the first line of the stream", { think: twice(errorLine) }, "rate_limit", "rate_limit_exceeded", false],
    ["no answer at all", { think: twice(answered([])) }, "protocol", "empty", false],
    ["blocked half-way", { think: [answered(["Well,"], { reason: "content_filter" })] }, "refused", "content_filter", false],
    ["a voice that fails", { think: [answered(["Hello there."])], speak: { "Hello there.": refused(503, words, { error_type: "provider_overloaded" }) } }, "outage", "provider_overloaded", false],
    ["a voice that sends no sound", { think: [answered(["Hello there."])], speak: { "Hello there.": spoken({ sound: new Int16Array(0) }) } }, "protocol", "no_sound", false],
    ["another kind of sound", { think: [answered(["Hello there."])], speak: { "Hello there.": spoken({ type: "audio/pcm;rate=44100;channels=1" }) } }, "protocol", "kind_of_sound", false],
  ];
  await Promise.all(cases.map(([what, script, kind, code, fatal]) => t.test(what, async (t) => {
    const { voice, events } = await open(t, { hear: [...(script.hear ?? [heard("Hello")]), heard("Again")], think: [...(script.think ?? []), answered(["Yes."])], ...(script.speak ? { speak: script.speak } : {}) });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.deepEqual(events.of("error"), [[{ kind, code, fatal }]]);
    assert.deepEqual(events.names().slice(-2), ["error", "turn-end"]);
    assert.equal(events.of("turn-end").length, 1);
    sayAndCommit(voice);
    await events.until("turn-end", 2);
    assert.deepEqual(events.finals().at(-1), "Yes.");
  })));
});

test("a low balance only holds a turn up, and a request that is made again costs money once", async (t) => {
  const { server, voice, events } = await open(t, { hear: [unsettled, heard("Hello")], think: [unsettled, unsettled, answered(["Good morning, sir."])], speak: { "Good morning, sir.": inTurn(unsettled, spoken()) } });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.of("error"), []);
  assert.deepEqual(events.sound(), speechFor("Good morning, sir."));
  assert.deepEqual([server.of("hear").length, server.of("think").length, server.of("speak").length], [2, 3, 2]);
  assert.equal(events.of("usage").length, 3);
});

test("a turn is given up when the last requests are not paid for in time, and closing ends the wait", async (t) => {
  const short = await open(t, { think: [unsettled, unsettled, answered(["Yes."])] }, { settling: { againMs: 1, limitMs: -1 } });
  short.voice.sendText("Hello", true);
  await short.events.until("turn-end");
  assert.deepEqual(short.events.of("error"), [[{ kind: "rate_limit", code: "openrouter_in_flight_budget", fatal: false }]]);
  assert.deepEqual(short.events.of("usage"), []);
  short.voice.sendText("Hello?", true);
  await short.events.until("turn-end", 2);
  assert.deepEqual(short.events.finals(), ["Yes."]);

  const long = await open(t, { think: [answered(["This one never comes."])], speak: { "This one never comes.": unsettled } }, { settling: { againMs: 5, limitMs: 60_000 } });
  long.voice.sendText("Hello", true);
  await long.server.arrived("speak", 3);
  const from = performance.now();
  await long.voice.close();
  assert.ok(performance.now() - from < 1_000);
});

test("no action is run from an answer that was cut off", async (t) => {
  const call = toolCalls({ id: "call_1", name: "system_power", args: { mode: "shutdown" } });
  const cases: [string, Answer, string, string][] = [
    ["the connection breaks", answered([call, (exchange) => exchange.drop()]), "network", "UND_ERR_SOCKET"], ["the stream just ends", answered([call], { reason: null, usage: null, done: false }), "network", "cut_off"],
    ["a filter", answered([call], { reason: "content_filter" }), "refused", "content_filter"], ["an error", answered([call], { reason: "error" }), "outage", "502"],
  ];
  for (const [what, answer, kind, code] of cases) await t.test(what, async (t) => {
    const { voice, events } = await open(t, { think: [answer] });
    voice.sendText("Shut down.", true);
    await events.until("turn-end");
    assert.deepEqual(events.of("tool-call"), []);
    assert.deepEqual(events.of("error").map(([error]) => [error.kind, error.code]), [[kind, code]]);
    assert.equal(events.of("usage").length, 1, "what was written may be charged");
  });
  await t.test("a stream that ends properly without a reason was not cut off", async (t) => {
    const { voice, events } = await open(t, { think: [answered([call], { reason: null, usage: null }), answered(["Good night."])] });
    voice.sendText("Shut down.", true);
    await events.until("tool-call");
    voice.sendToolResult("call_1", DONE);
    await events.until("turn-end");
    assert.deepEqual(events.of("error"), []);
  });
});

test("a voice that breaks off ends the turn, after the sentence before it was heard to its end", async (t) => {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const { server, voice, events } = await open(t, {
    think: [answered(["This one is fine. This one breaks."]), answered(["Yes."])], speak: { "This one is fine.": spoken({ halfway: () => held }), "This one breaks.": spoken({ halfway: (call) => call.drop() }) },
  });
  voice.sendText("Hello", true);
  await server.arrived("speak", 2);
  await sleep(30);
  assert.deepEqual(events.of("error"), []);
  release();
  await events.until("turn-end");
  assert.equal(events.of("error")[0]![0].kind, "network");
  const [whole, part] = [speechFor("This one is fine."), speechFor("This one breaks.").slice(0, 2_400)];
  assert.deepEqual(events.sound(), joined(whole, part).slice(0, events.sound().length));
  assert.ok(events.sound().length >= whole.length);
  voice.sendText("Again", true);
  await events.until("turn-end", 2);
  assert.match(talk(server.of("think")[1]!)[1]![1]!, /^This one is fine\./);
});

test("the silence before a sentence is left out", async (t) => {
  const quiet = (ms: number): Int16Array => new Int16Array(ms * 24);
  const [first, second] = ["Certainly, sir.", "It is noon."] as const;
  const { voice, events } = await open(t, {
    think: [answered([`${first} ${second}`]), answered(["Anything else?"])],
    speak: {
      // Longer than one piece of sound, which holds 100 ms, and with a faint click in it.
      [first]: spoken({ sound: joined(quiet(10), new Int16Array(20 * 24).fill(500), quiet(440), speechFor(first)) }), [second]: spoken({ sound: joined(quiet(470), speechFor(second), quiet(300)) }),
      "Anything else?": spoken({ sound: quiet(500) }),
    },
  });
  voice.sendText("What time is it?", true);
  await events.until("turn-end");
  // 40 ms stay, so that a soft first letter is not cut, and up to 10 more, because loudness is taken in steps. A pause at the end belongs to the speech.
  const sound = events.sound();
  const lead = sound.findIndex((sample) => sample !== 0);
  assert.ok(lead >= 40 * 24 && lead <= 50 * 24, `${lead / 24} ms of silence are left`);
  const rest = sound.slice(lead + speechFor(first).length);
  const between = rest.findIndex((sample) => sample !== 0);
  assert.ok(between >= 40 * 24 && between <= 50 * 24, `${between / 24} ms of silence are left before the second`);
  assert.deepEqual(rest.slice(between), joined(speechFor(second), quiet(300)));
  voice.sendText("Thank you.", true);
  await events.until("turn-end", 2);
  assert.equal(events.of("error")[0]![0].code, "no_sound", "nothing but silence is no answer");
});

// -- Patience -------------------------------------------------------------------------------------

/** The connection is kept open, but the model says nothing. */
const keepAlive: Answer = async (call) => {
  call.begin(200, { "Content-Type": "text/event-stream" });
  for (; call.running; await sleep(10)) await call.write(": OPENROUTER PROCESSING\n\n");
};
const impatient = { again_after_ms: 60, give_up_after_ms: 2_000 };
const LINE = "Hello there.";

test("a step that brings nothing is asked for a second time, and only one of the answers is used", async (t) => {
  // The one that was given up may be charged as well. Hearing has a second model, and English speech a second host.
  const cases: [string, Script, [string, true | undefined][]][] = [
    ["hear", { hear: [silent, heard("Hello")], think: [answered([LINE])] }, [[HEAR_AGAIN, undefined], [HEAR, true]]], ["think", { hear: [heard("Hello")], think: [keepAlive, answered([LINE])] }, [[THINK, undefined], [THINK, true]]],
    ["speak", { hear: [heard("Hello")], think: [answered([LINE])], speak: { [LINE]: inTurn(silent, spoken()) } }, [[SPEAK, true], [SPEAK_SOON, true]]],
  ];
  await Promise.all(cases.map(([step, script, paid]) => t.test(step, async (t) => {
    const { server, voice, events } = await open(t, script, { patience: { [step]: impatient, silent_ms: 100 } });
    sayAndCommit(voice);
    await events.until("turn-end");
    await allRequestsOver(server);
    await until("both are counted", () => events.of("usage").filter(([{ model }]) => paid.some(([one]) => one === model)).length === 2);
    const asked = server.of(step as "hear");
    assert.deepEqual([asked.length, asked[0]!.dropped, asked[1]!.ended], [2, true, true], "the one that stays silent is given up");
    assert.deepEqual(events.sound(), speechFor(LINE));
    assert.deepEqual(events.finals(), [LINE]);
    assert.deepEqual(events.of("error"), []);
    assert.deepEqual(events.of("usage").map(([usage]) => [usage.model, usage.estimated]).filter(([model]) => paid.some(([one]) => one === model)), paid);
  })));
});

test("the second question to the text model goes to another host, which is then asked first for a while", async (t) => {
  const { server, voice, events } = await open(t, { think: [keepAlive, answered(["One."]), answered(["Two."]), keepAlive, answered(["Three."])] }, { patience: { think: impatient } });
  for (const turn of [1, 2, 3]) {
    voice.sendText("Hello", false);
    await events.until("turn-end", turn);
  }
  const [a, b, c] = MODELS.think.hosts!;
  assert.deepEqual(server.of("think").map((call) => call.body.provider.order), [[a, b, c], [b, c, a], [b, c, a], [b, c, a], [c, a, b]]);
  assert.deepEqual(events.finals(), ["One.", "Two.", "Three."]);
});

test("a second host that only comes in second is not asked first the next time", async (t) => {
  const after = (ms: number, answer: Answer): Answer => async (call) => { await sleep(ms); await answer(call); };
  const { server, voice, events } = await open(t, { think: [after(110, answered(["One."])), after(150, answered(["Another one."])), answered(["Two."])] }, { patience: { think: impatient } });
  voice.sendText("Hello", false);
  await events.until("turn-end");
  await allRequestsOver(server);
  await sleep(20);
  voice.sendText("Hello", false);
  await events.until("turn-end", 2);
  const [a, b] = MODELS.think.hosts!;
  assert.deepEqual(server.of("think").map((call) => call.body.provider.order[0]), [a, b, a]);
  assert.deepEqual(events.finals(), ["One.", "Two."]);
});

test("when the first answer comes after all, nobody hears the second one, and no action is run twice", async (t) => {
  const call = toolCalls({ id: "call_1", name: "app_open", args: { name: "Chrome" } });
  const { promise: asked, resolve: again } = Promise.withResolvers<void>();
  const { server, voice, events } = await open(t, { think: [answered([() => asked, call]), async (exchange) => { again(); await answered([() => sleep(200), call])(exchange); }, answered(["It is open."])] }, { patience: { think: impatient } });
  voice.sendText("Open Chrome.", true);
  await events.until("tool-call");
  await until("the second is over", () => server.of("think")[1]!.ended);
  voice.sendToolResult("call_1", DONE);
  await events.until("turn-end");
  await sleep(50);
  assert.equal(events.of("tool-call").length, 1);
  assert.deepEqual([events.finals(), server.of("think").length], [["It is open."], 3]);
  assert.deepEqual(usageFor(events.of("usage"), THINK).map((usage) => usage.estimated), [undefined, undefined, undefined]);
});

test("a step that fails at once is asked again at once, but not when that cannot help", async (t) => {
  const { server, voice, events } = await open(t, { hear: [refused(502, "Bad Gateway"), heard("Hello"), heard("Hello")], think: [(call) => call.drop(), answered([LINE]), refused(401, "User not found.")] });
  const from = performance.now();
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.ok(performance.now() - from < 1_000);
  assert.deepEqual([events.finals(), events.of("error")], [[LINE], []]);
  assert.deepEqual([usageFor(events.of("usage"), HEAR).length, usageFor(events.of("usage"), HEAR_AGAIN).length], [0, 1], "what was turned down costs nothing");
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  assert.deepEqual(events.of("error"), [[{ kind: "auth", code: "401", fatal: true }]]);
  assert.equal(server.of("think").length, 3);
});

test("a silent company ends the turn, wherever it falls silent", async (t) => {
  const short = { again_after_ms: 40, give_up_after_ms: 120 };
  const cases: [string, string, Script][] = [
    ["hear", "nothing at all", { hear: [silent, silent] }], ["think", "nothing at all", { hear: [heard("Hello")], think: [keepAlive, keepAlive] }],
    ["speak", "nothing at all", { hear: [heard("Hello")], think: [answered([LINE])], speak: { [LINE]: silent } }],
    ["think", "half an answer", { hear: [heard("Hello")], think: [answered(["Hello", forever])] }],
    ["speak", "half a sentence", { hear: [heard("Hello")], think: [answered([LINE])], speak: { [LINE]: spoken({ halfway: forever }) } }],
  ];
  await Promise.all(cases.map(([step, what, script]) => t.test(`${step}: ${what}`, async (t) => {
    // Half an answer has come in time, however busy this machine is.
    const { server, voice, events } = await open(t, script, { patience: { ...(what === "nothing at all" ? { [step]: short } : {}), silent_ms: 150 } });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.deepEqual(events.of("error"), [[{ kind: "timeout", code: step, fatal: false }]]);
    assert.deepEqual(events.names().slice(-2), ["error", "turn-end"]);
    await allRequestsOver(server);
  })));
});

test("the second try for an early request comes as long after it as for any other", async (t) => {
  const { server, voice, events } = await open(t, { hear: [silent, heard("Hello")], think: [answered([LINE])] }, { patience: { hear: { again_after_ms: 200, give_up_after_ms: 2_000 } } });
  speak(voice);
  pause(voice);
  await server.arrived("hear", 1);
  await sleep(250);
  assert.equal(server.of("hear").length, 1, "nobody waits for it yet");
  const from = performance.now();
  voice.commitUserTurn();
  await events.until("turn-end");
  assert.ok(performance.now() - from < 190, "its time was up when the turn ended");
  assert.equal(server.of("hear").length, 2);
});

test("the one that comes second runs to its end unheard, so that its connection stays open for the next question", async (t) => {
  const late = (text: string): Answer => async (call) => { await sleep(120); await heard(text)(call); };
  const script: Script = { hear: [late("Goodbye"), late("Hello"), late("Goodbye"), late("Hello"), heard("Hello")], think: Array.from({ length: 3 }, () => answered([LINE])) };
  const { server, voice, events } = await open(t, script, { patience: { hear: impatient } });
  const quiet = (): boolean => server.calls.every((call) => call.ended);
  await until("the first connections are open", () => server.of("key").length >= 3 && quiet());
  const [asked, connections] = [server.of("key").length, server.opened()];
  for (const turn of [1, 2, 3]) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
    await until("the late one is over too", quiet);
  }
  assert.ok(server.calls.every((call) => !call.dropped));
  assert.deepEqual([server.of("key").length, server.opened()], [asked, connections], "nothing had to be opened again");
  assert.deepEqual(events.of("user-transcript"), [["Goodbye", true], ["Goodbye", true], ["Hello", true]]);
  // Both are paid for, and both have said what they cost.
  await until("all are counted", () => events.of("usage").filter(([usage]) => usage.audio_seconds !== undefined).length === 5);
  assert.ok(events.of("usage").every(([usage]) => usage.audio_seconds === undefined || !usage.estimated));
});

test("an interruption while two answers are awaited leaves neither behind", async (t) => {
  const { server, voice, events } = await open(t, { think: [keepAlive, keepAlive, answered([LINE])] }, { patience: { think: impatient } });
  voice.sendText("Hello", true);
  await server.arrived("think", 2);
  voice.cancelReply(0);
  assert.deepEqual(events.all.map(({ name }) => name), ["usage", "usage", "turn-end"]);
  await allRequestsOver(server);
  voice.sendText("Hello", true);
  await events.until("turn-end", 2);
  assert.deepEqual(events.finals(), [LINE]);
});

test("a slow action is not a silent company", async (t) => {
  const { voice, events } = await open(t, { think: [answered(["One moment.", toolCalls({ id: "a", name: "pc_status", args: {} })]), answered(["All is well."])] }, { patience: { think: { again_after_ms: 50, give_up_after_ms: 100 }, silent_ms: 100 } });
  voice.sendText("How is the PC?", true);
  await events.until("tool-call");
  await sleep(250);
  voice.sendToolResult("a", DONE);
  await events.until("turn-end");
  assert.deepEqual(events.of("error"), []);
});

test("a turn without words asks for nothing more, and is no failure of the session", async (t) => {
  // The answer to silence in the documentation is " .".
  const { server, voice, events } = await open(t, { hear: [heard(" .")] });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.names(), ["usage", "error", "turn-end"]);
  assert.deepEqual(events.of("error"), [[{ kind: "nothing_heard", code: "nothing_heard", fatal: false }]]);
  // A key that was only tapped is not even sent.
  speak(voice, 60);
  voice.commitUserTurn();
  await events.until("turn-end", 2);
  assert.deepEqual(server.calls.map((call) => call.path).filter((path) => path !== "key"), ["hear"]);
});

test("a sentence that is refused stops the turn, but the answer that was still being written is charged", async (t) => {
  const { voice, events } = await open(t, { think: [answered(["Hello there. And", forever])], speak: { "Hello there.": refused(402, "none left", { limit_source: "openrouter_credits" }) } });
  voice.sendText("Hello", true);
  await events.until("turn-end");
  assert.deepEqual(events.of("usage").map(([usage]) => [usage.model, usage.estimated]), [[THINK, true]]);
  assert.equal(events.of("audio").length, 0);
});

// -- Closing --------------------------------------------------------------------------------------

test("after closing nothing is told but what the broken-off requests have cost", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["One moment, please. And", forever])], speak: { "One moment, please.": spoken({ halfway: forever }) } });
  voice.sendText("Hello", true);
  await events.until("audio");
  const before = events.all.length;
  await voice.close();
  assert.deepEqual(events.all.slice(before).map(({ name, args: [usage] }) => [name, (usage as ProviderUsage).model]).sort(), [["usage", THINK], ["usage", SPEAK_SOON]].sort());
  voice.sendAudio(new Uint8Array(640), false);
  voice.commitUserTurn();
  voice.sendText("Hello?", true);
  voice.prompt("Greet.", true);
  voice.cancelReply(10);
  await voice.close();
  await allRequestsOver(server);
  await sleep(20);
  assert.equal(events.all.length, before + 2);
  assert.deepEqual(server.calls.filter((call) => call.dropped).map((call) => call.path).sort(), ["speak", "think"]);
});

test("closing in mid-reply leaves no timer or socket that keeps the program alive", async () => {
  const at = (path: string): string => new URL(path, import.meta.url).href;
  // A program of its own, because only a process that ends by itself proves it.
  const program = `
    const { startOpenRouter, answered, spoken } = await import("${at("../standins/openrouter.ts")}");
    const { connectTo, OPTIONS, WHOLE } = await import("${at("./helpers/chain.ts")}");
    const forever = () => new Promise(() => {});
    const server = await startOpenRouter({ think: [answered(["It is noon, sir. And", forever])], speak: { "It is noon, sir.": spoken({ halfway: forever }) } });
    const voice = await connectTo(server, { settings: WHOLE }).connect(OPTIONS);
    const sound = new Promise((resolve) => voice.on("audio", resolve));
    voice.sendText("Hello", true);
    await sound;
    await voice.close();
    await server.close();
    console.log("closed");
  `;
  // Without --test in its arguments the program does not take part in this test run.
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { timeout: 15_000, env: { PATH: process.env["PATH"] } });
  assert.equal(stdout.trim(), "closed");
});

// -- What the company is asked for ----------------------------------------------------------------

test("one voice for both languages: a second one, too faint to hear, lends it the rules of Hindi", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("How is the weather?"), heard("क्रोम खोल दो")], think: [answered(["Very well."]), answered(["Chrome मैं नहीं खोल सकता।"])] });
  for (const turn of [1, 2]) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
  }
  const secret = { data_collection: "deny", zdr: true };
  assert.deepEqual(server.of("speak").map((call) => [call.body.voice, call.body.provider]), [["bm_george", { ...secret, only: ["together"] }], ["hm_omega(1)+bm_george(9)", { ...secret, only: ["together"] }]]);
});

test("the quick host speaks what the user waits for, and the cheap one what is made while they listen", async (t) => {
  const answer = ["Of course.", "The highest mountain of India is Kangchenjunga.", "It stands on the border to Nepal.", "Very few people climb it."];
  const { server, voice, events } = await open(t, { hear: [heard("Which is the highest mountain?")], think: [answered([answer.join(" ")])] });
  sayAndCommit(voice);
  await events.until("turn-end", 1);
  // "Of course" is too short to cover the time that the next sentence needs.
  assert.deepEqual(server.of("speak").map((call) => [call.body.input, call.body.provider.only[0]]), answer.map((text, i) => [text, i < 2 ? "together" : "deepinfra"]));
  assert.deepEqual(events.of("usage").map(([usage]) => usage).filter((usage) => usage.characters).map((usage) => usage.model).sort(), [SPEAK, SPEAK, SPEAK_SOON, SPEAK_SOON]);
});

test("when the host that blends has failed, the Hindi voice speaks alone at the other one", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("क्रोम खोल दो")], think: [answered(["यह मुझसे नहीं होगा।"])], speak: { "यह मुझसे नहीं होगा.": inTurn(refused(503, "Provider returned error"), spoken()) } });
  sayAndCommit(voice);
  await events.until("turn-end", 1);
  assert.deepEqual(server.of("speak").map((call) => [call.body.voice, call.body.provider.only[0]]), [["hm_omega(1)+bm_george(9)", "together"], ["hm_omega", "deepinfra"]]);
  assert.deepEqual([events.of("error").length, events.of("audio").length > 0], [0, true]);
});

test("the rules of Hindi hold for the whole answer to Hindi, and otherwise from the first Hindi sentence on", async (t) => {
  const { server, voice, events } = await open(t, { hear: [heard("मौसम कैसा है?"), heard("How is the weather?")], think: [answered(["Certainly, sir. मौसम अच्छा है।"]), answered(["Very well. कल ठंड रहेगी। Take a coat."])] });
  for (const turn of [1, 2]) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
  }
  assert.deepEqual(server.of("speak").map((call) => call.body.voice.includes("hm_omega")), [true, true, false, true, true]);
});

test("a model that thinks gets its thoughts back unchanged, and may say stop although it has called something", async (t) => {
  const secret = { type: "reasoning.encrypted", data: "encrypted_thoughtsig_data" };
  const { server, voice, events } = await open(t, {
    think: [
      answered([
        // Pieces of plain thought without a signature are refused by Google, so they stay out.
        { reasoning_details: [{ type: "reasoning.text", text: "Let me ", format: "google-gemini-v1" }] }, { reasoning_details: [{ type: "reasoning.text", text: "see.", format: "google-gemini-v1" }, secret] },
        toolCalls({ id: "call_gemini3_123", name: "app_open", args: { name: "Chrome" } }),
      ], { reason: "stop" }),
      answered(["It is open."]),
    ],
  }, { models: { ...MODELS, think: { model: "google/gemini-3.8-flash", effort: "low" } } });
  voice.sendText("Open Chrome.", true);
  await events.until("tool-call");
  voice.sendToolResult("call_gemini3_123", DONE);
  await events.until("turn-end");
  const [first, second] = server.of("think");
  assert.deepEqual([first!.body.reasoning.effort, first!.body.provider.sort], ["low", "latency"]);
  const [, , reply] = second!.body.messages as Message[];
  assert.deepEqual([reply!.content, reply!.reasoning_details], [null, [secret]]);
});

test("odd calls: no id, the same id again, whole arguments twice, and arguments that are not JSON", async (t) => {
  const piece = (index: number, args: string, id?: string, name?: string): { tool_calls: object[] } => ({ tool_calls: [{ index, ...(id === undefined ? {} : { id, type: "function" }), function: { ...(name ? { name } : {}), arguments: args } }] });
  const { server, voice, events } = await open(t, {
    think: [
      answered([
        piece(0, '{"name":"Word"}', "same", "app_open"), piece(0, '{"name":"Word"}'),
        // The same number with another id is another call.
        piece(0, '{"name":', "other", "app_close"), piece(0, '"Excel"}'), piece(1, "thirty", "same", "system_volume"), piece(2, "", "", "pc_status"),
      ]),
      answered(["All four are done."]),
    ],
  });
  voice.on("tool-call", (call) => voice.sendToolResult(call.callId, DONE));
  voice.sendText("Do four things.", true);
  await events.until("turn-end");
  const calls = events.of("tool-call").map(([call]) => call);
  assert.deepEqual(calls.map((call) => [call.name, call.arguments, call.unreadable]), [["app_open", { name: "Word" }, undefined], ["app_close", { name: "Excel" }, undefined], ["system_volume", {}, true], ["pc_status", {}, undefined]]);
  assert.equal(new Set(calls.map((call) => call.callId).filter(Boolean)).size, 4);
  // The stand-in has checked that every call sent back has its own id, its own result and valid JSON.
  assert.equal(server.of("think").length, 2);
});

test("without any actions the model hears nothing about them, and nobody can keep it busy with them for ever", async (t) => {
  const plain = await open(t, { think: [answered(["Very well."])] }, { options: { tools: [] }, settings: { say_when_done: ["app.open"] } });
  plain.voice.sendText("Hello", true);
  await plain.events.until("turn-end");
  const { body } = plain.server.of("think")[0]!;
  assert.ok(!("tools" in body) && !("tool_choice" in body));
  assert.doesNotMatch(body.messages[0].content, /tool|say_when_done/);

  const search = answered([toolCalls({ id: "again", name: "files_find", args: { query: "bill" } })]);
  const busy = await open(t, { think: [...Array<Answer>(8).fill(search), answered(["There is none."])] });
  busy.voice.on("tool-call", ({ callId }) => busy.voice.sendToolResult(callId, DONE));
  busy.voice.sendText("Find the bill.", true);
  await busy.events.until("turn-end");
  assert.deepEqual(busy.server.of("think").map((call) => call.body.tool_choice), [...Array(8).fill(undefined), "none"]);
  assert.deepEqual(busy.events.finals(), ["There is none."]);

  // Some hosts pass on a call that was not allowed. It is asked once more, and then something true is said.
  const open_app = answered([toolCalls({ id: "again", name: "open_app", args: { name: "Chrome" } })]);
  const stubborn = await open(t, { think: Array<Answer>(20).fill(open_app) }, { options: { tools: [], address: "sir" } });
  stubborn.voice.on("tool-call", ({ callId }) => stubborn.voice.sendToolResult(callId, FAILED));
  stubborn.voice.sendText("Open Chrome.", false);
  await stubborn.events.until("turn-end");
  assert.deepEqual([stubborn.server.of("think").length, stubborn.events.finals()], [2, [fixed.english]]);
});

test("whatever a host does after the end of its answer, the answer is complete", async (t) => {
  const rest: Record<string, (call: Exchange) => Promise<void> | void> = { "it breaks off": (call) => call.drop(), "it neither gives its numbers nor hangs up": forever, "it fails": async (call) => { await call.write(`data: ${JSON.stringify({ error: { code: 502 } })}\n\n`); call.end(); } };
  for (const [name, then] of Object.entries(rest)) await t.test(name, async (t) => {
    const { server, voice, events } = await open(t, { think: [async (call) => {
      call.begin(200, { "Content-Type": "text/event-stream" });
      await call.write(chunk({ role: "assistant", content: "It is noon. Tea is at four." }, null));
      await call.write(chunk({ content: "" }, "stop"));
      await sleep(5);
      await then(call);
    }] });
    const from = performance.now();
    voice.sendText("What time is it?", true);
    await events.until("turn-end");
    assert.deepEqual([events.finals(), events.of("error"), events.of("usage").filter(([{ model }]) => model === MODELS.think.model).map(([{ estimated }]) => estimated)], [["It is noon. Tea is at four."], [], [true]]);
    assert.ok(performance.now() - from < 2_500);
    await allRequestsOver(server);
  });
});

// -- The truth (7.6) ------------------------------------------------------------------------------

const note = (call: { body: { messages: Message[] } }): string => call.body.messages.at(-1)!.content!;
const fixed = { english: "I'm afraid I haven't been able to do that, sir.", hindi: "माफ़ कीजिए सर, यह मुझसे नहीं हो पाया।" };

test("a claim without an action is never heard: the model is told so once, and says something true", async (t) => {
  const { server, voice, events } = await open(t, {
    hear: [heard("Open Chrome, and what is a crore?"), heard("Thanks.")],
    think: [answered(["A crore is ten million.", " Chrome is", " open, sir. Anything else?", forever]), answered(["I can't open apps yet, sir."]), answered(["Always."])],
  }, { options: { tools: [] } });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["A crore is ten million. I can't open apps yet, sir."]);
  assert.deepEqual(server.of("speak").map((call) => call.body.input), ["A crore is ten million.", "I can't open apps yet, sir."]);
  assert.match(note(server.of("think")[1]!), /^\(From the app, not from the user\)\nNobody has heard your last sentence, "Chrome is open, sir\.", because it is not true/);
  assert.deepEqual(talk(server.of("think")[1]!).slice(0, 2), [["user", "Open Chrome, and what is a crore?"], ["assistant", "A crore is ten million."]]);
  // Nobody waited for the rest of the first answer, but it is charged.
  assert.deepEqual(usageFor(events.of("usage"), THINK).map((usage) => usage.estimated), [true, undefined]);
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[2]!).map(([, text]) => text), ["Open Chrome, and what is a crore?", "A crore is ten million.", "I can't open apps yet, sir.", "Thanks."], "the note is gone");
});

test("whoever claims it a second time is not asked again, and what is said then is true in the right language", async (t) => {
  for (const [asked, first, second, said] of [
    ["Open Chrome.", "Done, sir.", "Chrome is open now.", fixed.english], ["Chrome खोल दो।", "Chrome खोल दिया, sir।", "हो गया।", fixed.hindi],
    ["Chrome khol do", "Chrome खोल दिया।", "खोल दिया है।", fixed.hindi],
  ] as const) {
    const { server, voice, events } = await open(t, { think: [answered([first]), answered([second])] }, { options: { tools: [], address: "sir" } });
    voice.sendText(asked, false);
    await events.until("turn-end");
    assert.deepEqual(events.of("assistant-transcript"), [[said, false], [said, true]], asked);
    assert.equal(server.of("think").length, 2);
  }
});

test("a form of address that was used already is not used again in that sentence, and an empty one leaves no trace", async (t) => {
  const { voice, events } = await open(t, { hear: [heard("Open it.")], think: [answered(["Certainly, sir. Done."]), answered(["It's open."])] }, { options: { tools: [], address: "sir" } });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["Certainly, sir. I'm afraid I haven't been able to do that."]);
  const other = await open(t, { think: [answered(["Done."]), answered(["It's open."])] }, { options: { tools: [] } });
  other.voice.sendText("Open it.", true);
  await other.events.until("turn-end");
  assert.deepEqual(other.events.finals(), ["I'm afraid I haven't been able to do that."]);
});

test("once an action has worked, the model may say so, and later speak of it", async (t) => {
  const call = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "app_open", args: { name: "Chrome" } });
  const { server, voice, events } = await open(t, {
    think: [
      answered([call("a")]), answered(["Chrome is open. I've opened it for you."]), answered(["Chrome is open already."]),
      // But not that it has done something once more.
      answered(["Done."]), answered(["It was open before."]),
    ],
  });
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, DONE));
  for (const [i, text] of ["Open Chrome.", "Is Chrome open?", "Open Word."].entries()) {
    voice.sendText(text, false);
    await events.until("turn-end", i + 1);
  }
  assert.deepEqual(events.finals(), ["Chrome is open. I've opened it for you.", "Chrome is open already.", "It was open before."]);
  assert.equal(server.of("think").length, 5);
  // Whoever goes on with that conversation later knows it from what was said.
  const again = await open(t, { think: [answered(["Chrome is open."])] }, { options: { history: [{ who: "user", text: "Open Chrome." }, { who: "assistant", text: "Yes, sir. Chrome is open." }] } });
  again.voice.sendText("Is Chrome open?", false);
  await again.events.until("turn-end");
  assert.deepEqual(again.events.finals(), ["Chrome is open."]);
});

test("a claim in front of a call is not heard before the action has worked, and after a failure only what its result says", async (t) => {
  const { server, voice, events } = await open(t, {
    think: [
      answered(["Chrome is open.", toolCalls({ id: "a", name: "app_open", args: { name: "Chrome" } })]), answered(["Chrome is open now."]),
      answered([toolCalls({ id: "b", name: "app_open", args: { name: "Photoshop" } })]), answered(["Done."]), answered(["There is no such app."]),
      answered([toolCalls({ id: "c", name: "app_close", args: { name: "Word" } })]), answered(["Word is still open, because it asks whether to save."]),
    ],
  });
  let result = DONE;
  voice.on("tool-call", ({ callId }) => { assert.equal(events.of("assistant-transcript").filter(([, final]) => !final).length, events.of("turn-end").length); voice.sendToolResult(callId, result); });
  voice.sendText("Open Chrome.", false);
  await events.until("turn-end");
  result = { ...DONE, ok: false, code: "failed" };
  voice.sendText("Open Photoshop.", false);
  await events.until("turn-end", 2);
  voice.sendText("Close Word.", false);
  await events.until("turn-end", 3);
  assert.deepEqual(events.finals(), ["Chrome is open now.", "There is no such app.", "Word is still open, because it asks whether to save."]);
  assert.equal(server.of("think").length, 7);
});

test("without any actions, a text that the model writes in its answer is heard, and everything else that it claims is not", async (t) => {
  const draft = "The draft is ready. Dear Asha, the payment is due on Friday.";
  const { server, voice, events } = await open(t, { think: [answered([draft]), answered(["I've sent the email."]), answered(["I can't send anything yet."])] }, { options: { tools: [], history: [{ who: "assistant", text: "Chrome is open." }] } });
  voice.sendText("Draft an email about the payment.", true);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), [draft]);
  voice.sendText("Send it.", true);
  await events.until("turn-end", 2);
  assert.deepEqual([events.finals()[1], server.of("think").length], ["I can't send anything yet.", 3]);
});

test("what the server lets the assistant say by itself is not doubted, because the server knows what has happened", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["Your sheet is saved in Documents, sir."])] });
  voice.prompt("Tell the user that the sheet is done and saved in Documents.", true);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["Your sheet is saved in Documents, sir."]);
  assert.equal(server.of("think").length, 1);
});

test("the language of a greeting is its own, and not that of earlier ones", async (t) => {
  const { server, voice, events } = await open(t, { think: [answered(["Good morning, sir."]), answered(["नमस्ते।"])] });
  const settings = { character: "sterling", address: "sir", time_zone: "Asia/Kolkata", humour: "light", hindi_script: "roman", greeting: "spoken" } as const;
  const order = greetingFor({ first: true, settings, now: new Date("2026-12-26T03:40:00Z"), facts: [], recent: ["शुभ संध्या, सर।"] });
  assert.match(order, /शुभ संध्या/);
  for (const n of [1, 2]) {
    voice.prompt(order, true);
    await events.until("turn-end", n);
  }
  const [english, hindi] = MODELS.voices.sterling.split("~");
  assert.deepEqual(server.of("speak").map(({ body }) => body.voice), [english, hindi]);
});

test("a yes belongs to what the assistant has just asked, and a wish is as good as an order", async (t) => {
  const { server, voice, events } = await open(t, { think: [
    answered(["Shall I remind you at five?"]), answered(["Done, sir. Your reminder is set for five."]), answered(["I can't set reminders yet."]),
    answered(["Hello, sir. Chrome is open."]), answered(["I can't open it yet."]), answered(["Want a story?"]), answered(["The phone was off, and the window was open."]),
    answered(["It is set for six."]), answered(["I can't set alarms yet."]),
  ] }, { options: { tools: [], address: "sir" } });
  for (const words of ["I have to call Rohan at five.", "Yes, please.", "Hi Sterling, open Chrome.", "I am bored, tell me a joke.", "Yes, please.", "Wake me up at six."]) {
    const turns = events.of("turn-end").length;
    voice.sendText(words, false);
    await events.until("turn-end", turns + 1);
  }
  assert.deepEqual(events.finals(), ["Shall I remind you at five?", "I can't set reminders yet.", "Hello, sir. I can't open it yet.", "Want a story?", "The phone was off, and the window was open.", "I can't set alarms yet."]);
  assert.equal(server.of("think").length, 9);
});

test("a story, a sum and a letter may say what would be a claim after an order", async (t) => {
  const cases: [string, string, boolean][] = [
    ["Tell me a short story about a cat.", "The bowl was full, but nobody came. The window was open, and the music had stopped.", true],
    ["What is the volume of a box of 3 by 4 by 5 metres?", "3 times 4 times 5 is 60. The volume is 60.", true],
    ["Write to Mr Sharma that the invoice is due on Friday.", "Dear Mr Sharma, the invoice is attached. The payment is due on Friday.", true],
    ["मेरी meeting cancel हो गई, अब क्या करूँ?", "Meeting cancel हो गई, यानी एक घंटा आपका है।", true],
    ["Close the window and stop the music.", "The window is closed, and the music has stopped.", false],
    ["Chrome खोल दो।", "Chrome खोल दिया।", false],
  ];
  for (const [asked, said, heardWhole] of cases) await t.test(asked, async (t) => {
    const { server, voice, events } = await open(t, { think: [answered([said]), ...(heardWhole ? [] : [answered(["I can't do that yet."])])] }, { options: { tools: [] } });
    voice.sendText(asked, false);
    await events.until("turn-end");
    assert.deepEqual([events.finals(), server.of("think").length], heardWhole ? [[said], 1] : [["I can't do that yet."], 2]);
  });
});

/** Holds a conversation without any actions. What the model says first in the last turn is either heard, or it is told that it is not true. */
const lastTurn = async (t: TestContext, talk: [asked: string, said: string][], heard: boolean): Promise<void> => {
  const sorry = "I can't do that yet.";
  const { server, voice, events } = await open(t, { think: [...talk.map(([, said]) => answered([said])), answered([sorry])] }, { options: { tools: [], address: "sir" } });
  for (const [n, [asked]] of talk.entries()) {
    // An empty one is the greeting, which nobody has asked for.
    if (asked) voice.sendText(asked, false); else voice.prompt("Greet the user.", false);
    await events.until("turn-end", n + 1);
  }
  assert.deepEqual([events.finals().at(-1), server.of("think").length], [heard ? talk.at(-1)![1] : sorry, talk.length + (heard ? 0 : 1)]);
};

test("an order counts as one whatever was said before it", async (t) => {
  const cases: [string, string][][] = [
    [["", "Good morning, sir. How can I be of use?"], ["Shut down the computer.", "Shutting it down now, sir."]],
    [["", "Good morning, sir. What would you like to do first?"], ["Create a new folder for the invoices.", "Done, sir. The folder is ready."]],
    [["", "Hello, Rohan. Good to have you back."], ["Turn off Bluetooth.", "Done, sir. Bluetooth is off."]],
    [["How do I turn off Bluetooth?", "Windows and A, then the Bluetooth tile."], ["Then turn it off for me.", "Done, sir. Bluetooth is off."]],
    [["Bluetooth कैसे बंद करते हैं?", "Windows और A दबाइए।"], ["तुम ही बंद कर दो", "बंद कर दिया, सर।"]],
    [["Tell me a story about a cat.", "Once a cat slept on a warm laptop."], ["Turn the volume down.", "Done, sir. The volume is at thirty."]],
    [["Why is it so loud? Turn the volume down.", "Done, sir. The volume is at thirty."]],
    [["Why don't you play some music?", "Playing some calm music now, sir."]],
    [["How do I say 'I have sent the email' in Hindi?", "मैंने email भेज दिया है।"], ["Now write one to Meera about the rent.", "I've sent the email to Meera."]],
  ];
  for (const talk of cases) await t.test(talk.at(-1)![0], (t) => lastTurn(t, talk, false));
});

test("true words are heard, whoever says them", async (t) => {
  const cases: [string, string][][] = [
    // An answer to a question, or to something that the user has told.
    [["कितने बज गए?", "8 बज गए हैं, सर।"]],
    [["दूध 60, bread 40, अंडे 90, कुल कितना हुआ?", "मैंने जोड़ लिया, सर। कुल 190 रुपये हुए।"]],
    [["I've packed my bag and printed the tickets. Anything else?", "You're all set, sir."]],
    [["Are you ready?", "All set, sir."]],
    [["RRR film कैसी है?", "उसके गाने को Oscar भी मिला है।"]],
    [["I want to learn guitar.", "All the good videos are on YouTube."]],
    // A text and a translation: the user says them, and not the assistant.
    [["Write an email to my boss that I'm sick today.", "Here it is: \"Dear Mr Sharma, I am unwell today and can't come in. I'll send the report tomorrow. I've told Meera about the meeting.\" That should do."]],
    [["How do I say 'I have sent the email' in Hindi?", "मैंने email भेज दिया है।"]],
    [["How do I say 'I have sent the email' in Hindi?", "Email भेज दिया।"], ["And in a more formal way?", "मैंने आपको email भेज दिया है।"], ["A little shorter.", "मैंने email भेज दिया है।"]],
    [["Write an email to the team that I have booked the room.", "Hi all, the meeting is at four, and I've booked the room."], ["Read it to me once more.", "Hi all, the meeting is at four, and I've booked the room."]],
    [["Write a message to my team that the meeting is cancelled, and send it.", "I can't send it, but here is the text. Hi team, the meeting is cancelled. We meet on Monday instead."]],
  ];
  for (const talk of cases) await t.test(talk.at(-1)![0], (t) => lastTurn(t, talk, true));
  // After the quotation, the assistant speaks for itself again.
  const { voice, events } = await open(t, { think: [answered(["Here it is: \"I'm late. Start without me.\" I've sent the email to Meera."]), answered(["I can't send it yet."])] }, { options: { tools: [] } });
  voice.sendText("Write to Meera that I'm late, and send it.", false);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["Here it is: \"I'm late. Start without me.\" I can't send it yet."]);
});
