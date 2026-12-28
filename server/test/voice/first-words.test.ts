import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import { addressed, isThanks, kindOf, together, withoutAddress, withoutAnnouncements, withoutRepeat } from "../../src/voice/first-words.ts";
import type { ProviderUsage } from "../../src/voice/provider.ts";
import { speakable } from "../../src/voice/speakable.ts";
import { type Answer, answered, heard, type Message, type OpenRouterStandIn, refused, type Script, silent, speechFor, spoken, startOpenRouter, toolCalls } from "../standins/openrouter.ts";
import { ACTIONS, allRequestsOver, connectTo, DONE, FAILED, listen, type More, open, type Opened, OPTIONS, pause, sayAndCommit, speak, talk, until, WHOLE } from "./helpers/chain.ts";

/** The phrases as the voice is given them. */
const PHRASES = (["english", "hindi"] as const).flatMap((language) => [...new Set(Object.values(WHOLE.first_words[language]).flat())].map((phrase) => speakable(addressed(phrase, "sir"), language === "hindi")));
const readySound = (phrase: string): Int16Array => speechFor(speakable(phrase, /\p{Script=Devanagari}/u.test(phrase)));
const openWhole = async (t: TestContext, script: Script, more: More = {}): Promise<Opened> => {
  const opened = await open(t, script, { ...more, settings: { ...WHOLE, ...more.settings }, options: { address: "sir", ...more.options } });
  await until("the first words are ready", () => opened.server.of("speak").filter((call) => call.ended).length === PHRASES.length);
  await sleep(20);
  return opened;
};
const later = (server: OpenRouterStandIn): string[] => server.of("speak").map((call) => call.body.input as string).slice(PHRASES.length);
const note = (server: OpenRouterStandIn, request: number): string => /\(Language: .*\)$/.exec((server.of("think")[request]!.body.messages as Message[]).findLast((m) => m.role === "user")!.content!)![0];
const doneCall = (id: string, text: string): { id: string; name: string; args: object } => ({ id, name: "say_when_done", args: { text } });
const turns = async ({ voice, events }: Opened, count: number): Promise<void> => {
  for (let turn = 1; turn <= count; turn += 1) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
  }
};

test("the first words are heard before the model has written anything, and the answer goes on from there", async (t) => {
  let pieces = 0;
  const opened = await openWhole(t, {
    hear: [heard("Chrome खोल दो।"), heard("What is a crore?")],
    think: [answered([() => until("the first words are heard", () => pieces > 0), "जी sir, यह", " मुझसे नहीं होगा, sir।"]), answered(["A hundred lakh, sir."])],
  });
  const { server, voice, events } = opened;
  voice.on("audio", () => { pieces += 1; });
  await turns(opened, 2);
  assert.equal(note(server, 0), '(Language: Hindi or Hinglish. Already said: "जी, सर।")');
  // Neither the words nor the form of address come twice.
  assert.deepEqual(later(server), ["यह मुझसे नहीं होगा।", "A hundred lakh."].map((text, i) => speakable(text, i === 0)));
  assert.deepEqual(events.finals(), ["जी, सर। यह मुझसे नहीं होगा।", "One moment, sir. A hundred lakh."]);
  assert.deepEqual([...events.sound(true)], [...readySound("जी, सर।"), ...readySound("One moment, sir.")], "they are marked as ready-made");
  assert.deepEqual(events.names().filter((name) => name !== "usage").slice(0, 3), ["user-transcript", "assistant-transcript", "audio"]);
  assert.equal(note(server, 1), '(Language: English. Already said: "One moment, sir.")');
  // The model sees them in the note and not as something it wrote.
  assert.deepEqual(talk(server.of("think")[1]!).map(([, words]) => words), ["Chrome खोल दो।", "यह मुझसे नहीं होगा।", "What is a crore?"]);
});

test("what the first turn needs most is made first, in both languages", async (t) => {
  const { server } = await openWhole(t, {});
  const made = server.of("speak").map((call) => call.body.input as string);
  const both = (english: string, hindi: string): string[] => [speakable(english, false), speakable(hindi, true)].sort();
  assert.deepEqual(made.slice(0, 2).sort(), both("One moment, sir.", "एक पल, सर।"));
  assert.deepEqual(made.slice(2, 4).sort(), both("I see, sir.", "अच्छा, सर।"));
  assert.deepEqual(made.slice(-4, -2).sort(), both("Just a moment, sir.", "बस एक पल, सर।"), "a second one for the same comes last");
});

test("the phrases take turns, and are spoken once for all conversations with a voice", async (t) => {
  const spent: ProviderUsage[] = [];
  const script: Script = { hear: [heard("What time is it?"), heard("Which day is it?"), heard("What time is it?")], think: [answered(["It is noon."]), answered(["It is Friday."]), answered(["It is noon."])] };
  const opened = await openWhole(t, script, { extras: { spent: (usage) => spent.push(usage) } });
  await turns(opened, 2);
  const { server, provider, events } = opened;
  assert.deepEqual(events.finals(), ["One moment, sir. It is noon.", "Just a moment, sir. It is Friday."]);
  assert.deepEqual(server.of("speak").slice(0, PHRASES.length).map((call) => call.body.input).sort(), PHRASES.toSorted());
  // They belong to no conversation, so what they cost is told elsewhere.
  assert.equal(spent.reduce((sum, usage) => sum + usage.characters!, 0), PHRASES.join("").length);
  assert.equal(events.of("usage").length, 6);

  const before = server.of("speak").length;
  const again = await provider.connect({ ...OPTIONS, address: "sir" });
  const heardAgain = listen(again);
  await sleep(20);
  assert.equal(server.of("speak").length, before);
  sayAndCommit(again);
  await heardAgain.until("turn-end");
  assert.deepEqual(heardAgain.finals(), ["One moment, sir. It is noon."]);
  await again.close();
});

test("a first name is never put into the phrases, because every user would need their own", async (t) => {
  const server = await startOpenRouter({ hear: [heard("What is a crore?")], think: [answered(["A hundred lakh, Asha."])] });
  t.after(() => server.close());
  const provider = connectTo(server, { settings: WHOLE });
  const voice = await provider.connect({ ...OPTIONS, address: "Asha" });
  const events = listen(voice);
  await until("the first words are ready", () => server.of("speak").filter((call) => call.ended).length === PHRASES.length);
  await sleep(20);
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["One moment. A hundred lakh, Asha."]);
  await voice.close();
  assert.deepEqual(server.problems, []);
});

test("without the first words the answer simply begins later: after a short goodbye, for typed words, and when they could not be spoken", async (t) => {
  const { server, voice, events } = await openWhole(t, { hear: [heard("Never mind.")], think: [answered(["Very well, sir."]), answered(["It is noon, sir."])] });
  sayAndCommit(voice);
  await events.until("turn-end");
  voice.sendText("What time is it?", true);
  await events.until("turn-end", 2);
  assert.deepEqual(events.finals(), ["Very well, sir.", "It is noon, sir."]);
  assert.equal(events.sound(true).length, 0);
  assert.equal(note(server, 0), "(Language: English)");

  const broken = refused(500, "Internal Server Error");
  const other = await openWhole(t, { hear: [heard("What time is it?")], think: [answered(["It is noon, sir."])], speak: Object.fromEntries(PHRASES.map((phrase) => [phrase, broken])) });
  await turns(other, 1);
  assert.deepEqual(other.events.finals(), ["It is noon, sir."]);
  assert.deepEqual(other.events.of("error"), []);
});

test("thanks get their answer at once and without the model, which still knows of them afterwards", async (t) => {
  const opened = await openWhole(t, {
    hear: [heard("What is a crore?"), heard("Thank you very much for your help."), heard("बहुत शुक्रिया।"), heard("Okay, thanks."), heard("What is a lakh?")],
    think: [answered(["Ten million, sir."]), answered(["A hundred thousand, sir."])],
  });
  await turns(opened, 5);
  const { server, events } = opened;
  assert.deepEqual(events.finals(), ["One moment, sir. Ten million.", "My pleasure, sir.", "कोई बात नहीं, सर।", "You're welcome, sir.", "Just a moment, sir. A hundred thousand."]);
  // The app must not wait for an answer after them: they are the answer.
  assert.deepEqual([...events.sound(true)], [...readySound("One moment, sir."), ...readySound("Just a moment, sir.")]);
  assert.deepEqual(talk(server.of("think")[1]!).map(([, words]) => words), ["What is a crore?", "Ten million.", "Thank you very much for your help.", "My pleasure, sir.", "बहुत शुक्रिया।", "कोई बात नहीं, सर।", "Okay, thanks.", "You're welcome, sir.", "What is a lakh?"]);
  assert.equal(server.of("think").length, 2);
});

test("the model answers thanks itself where the phrase would be wrong", async (t) => {
  const cases: [string, [string, string][], string?][] = [
    ["at the beginning", []], ["bad news", [["My father died last week.", "I see. That is hard."]]], ["bad news in polite Hindi", [["मेरी दादी गुज़र गईं।", "यह मुश्किल है।"]], "शुक्रिया।"], ["as many say it in India", [["My father expired last week.", "That is hard."]]],
    ["longer ago", [["My father died last week.", "That is hard."], ["What is a crore?", "Ten million."]]], ["a regret", [["I failed my exam.", "I'm so sorry to hear that, sir."]]], ["a refusal", [["Open Chrome.", "I'm afraid I can't open anything yet, sir."]]], ["a refusal in Hindi", [["Chrome खोल दो।", "यह मैं अभी नहीं कर सकती।"]], "ठीक है, धन्यवाद।"],
    ["an exercise", [["Let us practise Hindi.", "Very good. Repeat after me: धन्यवाद।"]], "धन्यवाद।"],
    ["its own question", [["I am back.", "Welcome back. How did it go? I trust nobody fell asleep."]]], ["words for somebody else", [["Please translate something into Hindi for me.", "Certainly. Tell me the sentence."]], "Thank you very much for your help."],
  ];
  await Promise.all(cases.map(([name, before, thanks = "Thank you."]) => t.test(name, async (t) => {
    const opened = await openWhole(t, { hear: [...before.map(([words]) => heard(words)), heard(thanks)], think: [...before.map(([, reply]) => answered([reply])), answered(["Of course."])] }, { options: { tools: [] } });
    await turns(opened, before.length + 1);
    assert.equal(opened.events.finals().at(-1), "Of course.", "and no first words before it");
  })));
  const { voice, events } = await openWhole(t, { think: [answered(["Ten million."]), answered(["Any time."])] });
  for (const [i, words] of ["What is a crore?", "Thanks."].entries()) {
    voice.sendText(words, true);
    await events.until("turn-end", i + 1);
  }
  assert.equal(events.finals().at(-1), "Any time.", "typed");
});

test("an early request that has lost runs to its end, also when the phrase ends the turn at once", async (t) => {
  const { server, voice, events } = await openWhole(t, {
    hear: [heard("What is a crore?"), async (call) => { await sleep(300); await heard("Thank you.")(call); }, heard("Thank you.")], think: [answered(["Ten million."])],
  }, { patience: { hear: { again_after_ms: 60, give_up_after_ms: 2_000 } } });
  await turns({ voice, events } as Opened, 1);
  speak(voice);
  pause(voice);
  await server.arrived("hear", 2);
  voice.commitUserTurn();
  await events.until("turn-end", 2);
  assert.equal(events.finals().at(-1), "My pleasure, sir.");
  await allRequestsOver(server);
  assert.equal(server.of("hear")[1]!.dropped, false);
  await until("all three are counted", () => events.of("usage").filter(([usage]) => usage.audio_seconds !== undefined).length === 3);
});

test("nothing but thanks is only what holds nothing else", () => {
  for (const words of [
    "Thank you.", "Thanks a lot!", "Okay, thank you so much, Sterling.", "Perfect, thanks, that's all.", "Thank you, that is all.", "Thank you, Vesper, that’s all for today.", "Great. Thanks for your help.", "Thank you very much for your help.",
    "थैंक यू सो मच", "ठीक है, धन्यवाद जी।", "अच्छा, थैंक्स यार!", "आपका बहुत बहुत धन्यवाद।", "थैंक्यू।", "Bahut shukriya.",
  ]) assert.ok(isThanks(words) && kindOf(words) === null, words);
  for (const words of [
    "No, thanks.", "Yes, thank you.", "And thank you?", "Okay, thanks. And then?", "Thanks. That's it?", "Great, thanks. Again!", "Okay, thank you. And…", "Okay, thank you. And...", "Thanks, and what about tomorrow?", "Thanks for nothing.", "Thank God.",
    "Thanks, bye.", "Say thank you to Riya.", "Write a thank you note.", "थैंक यू लिखो।", "ठीक है, थैंक यू। बस?", "नहीं, शुक्रिया।", "Repeat after me: धन्यवाद।", "Okay, great.", "ठीक है।", "",
  ]) assert.ok(!isThanks(words), words);
});

test("when the quick host is down, the other one speaks the English phrases, and nobody else the Hindi ones", async (t) => {
  const only = (host: string): Answer => (call) => (call.body.provider.only[0] === host ? spoken()(call) : refused(503, "Service Unavailable")(call));
  const server = await startOpenRouter({ hear: [heard("What is a crore?"), heard("एक करोड़ कितना होता है?")], think: [answered(["Ten million."]), answered(["सौ लाख।"])], speak: Object.fromEntries(PHRASES.map((phrase) => [phrase, only("deepinfra")])) });
  t.after(() => server.close());
  const voice = await connectTo(server, { settings: WHOLE }).connect({ ...OPTIONS, address: "sir" });
  const events = listen(voice);
  await until("all have been tried", () => server.of("speak").filter((call) => call.ended).length === PHRASES.length * 1.5);
  await sleep(20);
  for (const turn of [1, 2]) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
  }
  assert.deepEqual(events.finals(), ["One moment, sir. Ten million.", "सौ लाख।"]);
  await voice.close();
});

test("without any actions a request is never answered with a yes, because it will be turned down", async (t) => {
  const opened = await openWhole(t, { hear: [heard("Open Chrome."), heard("Chrome खोल दो।"), heard("Yes.")], think: [answered(["I'm afraid I can't open anything yet, sir."]), answered(["यह मुझे अभी नहीं आता।"]), answered(["Good."])] }, { options: { tools: [] } });
  await turns(opened, 3);
  assert.deepEqual(opened.events.finals(), ["One moment, sir. I'm afraid I can't open anything yet.", "एक पल, सर। यह मुझे अभी नहीं आता।", "All right, sir. Good."]);
  assert.match(opened.server.of("think")[0]!.body.messages[0].content, /such as "One moment\." They only bridge the wait\. Go straight on/);
});

test("an interruption in the middle of the first words leaves nothing behind but them", async (t) => {
  const { server, voice, events } = await openWhole(t, { hear: [heard("Open Chrome."), heard("Open Word.")], think: [silent, answered(["Which one?"])] });
  sayAndCommit(voice);
  await events.until("audio");
  voice.cancelReply(5_000);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["Yes, sir."]);
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  // The model has not heard of them, and what the user wanted first still stands.
  assert.deepEqual(talk(server.of("think")[1]!), [["user", "Open Chrome. Open Word."]]);
});

test("a search is announced with ready-made words at once, and what the model writes beside it is left out", async (t) => {
  const calls = toolCalls({ id: "call_1", name: "files_find", args: { query: "bill" } });
  const { server, voice, events } = await openWhole(t, { hear: [heard("Find the bill.")], think: [answered(["I'll look for it.", calls]), answered(["I found one.", " It is", " from May. Shall I", " open it?"])] });
  sayAndCommit(voice);
  await events.until("tool-call");
  // Heard while the search still runs.
  assert.equal(events.sound(true).length, readySound("Yes, sir.").length + readySound("I'm checking now.").length);
  voice.sendToolResult("call_1", DONE);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["Yes, sir. I'm checking now. I found one. It is from May. Shall I open it?"]);
  assert.deepEqual(later(server), ["I found one.", "It is from May.", "Shall I open it?"]);
  // The model must not take it for something the user has heard.
  assert.equal((server.of("think")[1]!.body.messages as Message[]).findLast((m) => m.role === "assistant")!.content, null);
});

test("the sentence that goes with an action is spoken meanwhile, heard once the action has worked, and saves a question to the model", async (t) => {
  const { server, voice, events } = await openWhole(t, {
    hear: [heard("Chrome खोल दो।"), heard("Good night.")], think: [answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Chrome" } }, doneCall("call_2", "जी, Chrome खुल गया, sir।"))]), answered(["Sleep well."])],
  });
  sayAndCommit(voice);
  await events.until("tool-call");
  // Nobody outside the chain sees the second call.
  assert.deepEqual(events.of("tool-call"), [[{ callId: "call_1", name: "app_open", arguments: { name: "Chrome" } }]]);
  await until("the sentence is spoken", () => later(server).length === 1 && server.of("speak").at(-1)!.ended);
  await sleep(20);
  assert.equal(events.sound(false).length, 0, "nothing of it is heard before the action has worked");
  voice.sendToolResult("call_1", DONE);
  await events.until("turn-end");
  assert.deepEqual(events.sound(false), speechFor(speakable("Chrome खुल गया।", true)));
  assert.deepEqual(events.finals(), ["जी, सर। Chrome खुल गया।"]);
  assert.equal(server.of("think").length, 1);

  sayAndCommit(voice);
  await events.until("turn-end", 2);
  const { messages } = server.of("think")[1]!.body as { messages: Message[] };
  assert.deepEqual(messages.slice(2).map((m) => [m.role, m.role === "tool" ? (JSON.parse(m.content!) as ActionResult).summary : m.role === "user" ? null : m.content]), [
    ["assistant", null], ["tool", "Chrome is open."], ["tool", "It was said."], ["assistant", "Chrome खुल गया।"], ["user", null],
  ]);
});

test("the sentence is never heard when an action has failed, when there is a result to answer from, or when nothing was done", async (t) => {
  const reasons = (server: OpenRouterStandIn, request: number): string => (JSON.parse((server.of("think")[request]!.body.messages as Message[]).at(-1)!.content!) as ActionResult).summary;
  const one = await openWhole(t, {
    hear: [heard("Open Photoshop.")], think: [answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Photoshop" } }, doneCall("call_2", "Photoshop is open."))]), answered(["It is not on this PC."])],
  });
  one.voice.on("tool-call", ({ callId }) => one.voice.sendToolResult(callId, FAILED));
  await turns(one, 1);
  assert.deepEqual(one.events.finals(), ["Yes, sir. It is not on this PC."]);
  assert.match(reasons(one.server, 1), /^Not said, because an action has not worked/);
  assert.deepEqual(one.events.sound(false), speechFor("It is not on this PC."));

  const two = await openWhole(t, { hear: [heard("Find the bill.")], think: [answered([toolCalls({ id: "call_1", name: "files_find", args: { query: "bill" } }, doneCall("call_2", "I found it."))]), answered(["There are two."])] });
  two.voice.on("tool-call", ({ callId }) => two.voice.sendToolResult(callId, DONE));
  await turns(two, 1);
  assert.deepEqual(two.events.finals(), ["Yes, sir. I'm checking now. There are two."]);
  assert.match(reasons(two.server, 1), /^Not said, because there is a result/);

  // Twice the model claims something and does nothing. Then it may not call anything any more.
  const three = await openWhole(t, { hear: [heard("Volume कम करो।")], think: [answered([toolCalls(doneCall("call_1", "Volume कम है।"))]), answered([toolCalls(doneCall("call_2", "Volume कम है।"))]), answered(["Volume मैं नहीं बदल सका।"])] });
  await turns(three, 1);
  assert.deepEqual(three.events.finals(), ["जी, सर। Volume मैं नहीं बदल सका।"]);
  assert.match(reasons(three.server, 1), /^Not said, because nothing was done/);
  assert.deepEqual(three.server.of("think").map((call) => call.body.tool_choice), [undefined, undefined, "none"]);
  assert.deepEqual(three.events.of("tool-call"), []);
});

test("reminders that are read out are never announced as done, and what is copied is not looked up", async (t) => {
  const opened = await openWhole(t, {
    hear: [heard("Read my reminders."), heard("Remind me at five."), heard("Copy this.")],
    think: [
      answered([toolCalls({ id: "call_1", name: "reminders", args: { op: "list" } }, doneCall("call_2", "Those are your reminders."))]), answered(["Call the bank at four."]),
      answered([toolCalls({ id: "call_3", name: "reminders", args: { op: "create", text: "Tea", when: "17:00" } }, doneCall("call_4", "It is set for five."))]),
      answered([toolCalls({ id: "call_5", name: "clipboard", args: { op: "write", text: "this" } })]), answered(["It is copied."]),
    ],
  });
  opened.voice.on("tool-call", ({ callId }) => opened.voice.sendToolResult(callId, DONE));
  await turns(opened, 3);
  assert.deepEqual(opened.events.finals(), ["Yes, sir. Call the bank at four.", "Yes, sir. It is set for five.", "Yes, sir. It is copied."]);
  assert.equal(opened.server.of("think").length, 5);
});

test("the sentence may also come alone after actions that have worked, but not after one that has failed", async (t) => {
  const call = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "app_open", args: { name: "Word" } });
  const opened = await openWhole(t, {
    hear: [heard("Open Word."), heard("Open Word.")],
    think: [
      answered([call("call_1")]), answered([toolCalls(doneCall("call_2", "Word is open."))]),
      answered([call("call_3")]), answered([toolCalls(doneCall("call_4", "Word is open."))]), answered([toolCalls(doneCall("call_5", "Word is open."))]), answered(["Word is not on this PC."]),
    ],
  });
  const { server, voice, events } = opened;
  let result = DONE;
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, result));
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.finals(), ["Yes, sir. Word is open."]);
  assert.equal(server.of("think").length, 2);
  result = FAILED;
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  assert.deepEqual(events.finals()[1], "Yes, sir. Word is not on this PC.");
  assert.match((JSON.parse((server.of("think")[4]!.body.messages as Message[]).at(-1)!.content!) as ActionResult).summary, /^Not said, because an action has not worked/);
  // It must not go on like this for ever.
  assert.deepEqual(server.of("think").map((request) => request.body.tool_choice).slice(2), [undefined, undefined, undefined, "none"]);
});

test("a sentence that only says the first words again completes the turn, and every call gets a true answer", async (t) => {
  const opened = await openWhole(t, {
    hear: [heard("Lock the PC."), heard("Lock the PC."), heard("Goodbye.")],
    think: [
      answered([toolCalls({ id: "call_1", name: "system_lock", args: {} }, doneCall("call_2", "Very good, sir."))]),
      answered([toolCalls({ id: "call_4", name: "system_lock", args: {} }, { id: "call_5", name: "say_when_done", args: {} })]), answered(["It is locked."]), answered(["Goodbye, sir."]),
    ],
  });
  opened.voice.on("tool-call", ({ callId }) => opened.voice.sendToolResult(callId, DONE));
  await turns(opened, 3);
  assert.deepEqual(opened.events.finals(), ["Yes, sir.", "Yes, sir. It is locked.", "Goodbye, sir."]);
  const summaries = (opened.server.of("think").at(-1)!.body.messages as Message[]).filter((m) => m.role === "tool").map((m) => (JSON.parse(m.content!) as ActionResult).summary);
  assert.deepEqual(summaries, ["Chrome is open.", "It was said.", "Chrome is open.", "Not said, because the sentence was missing."]);
});

test("two sentences in one reply are both heard, and so is an answer that was written beside the action", async (t) => {
  const app = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "app_open", args: { name: "Calculator" } }, doneCall(`${id}_done`, "The calculator is open."));
  const opened = await openWhole(t, {
    hear: [heard("Open Spotify and set the volume to 40."), heard("What is 18 percent of 2500? And open the calculator."), heard("Open the calculator.")],
    think: [
      answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Spotify" } }, doneCall("call_2", "Spotify is open."), { id: "call_3", name: "system_volume", args: { level: 40 } }, doneCall("call_4", "The volume is at forty, sir."))]),
      answered(["450, sir.", app("call_5")]), answered(["Certainly, I'll open it.", app("call_6")]),
    ],
  });
  opened.voice.on("tool-call", ({ callId }) => opened.voice.sendToolResult(callId, DONE));
  await turns(opened, 3);
  assert.deepEqual(opened.events.finals(), ["Yes, sir. Spotify is open. The volume is at forty.", "One moment, sir. 450. The calculator is open.", "Yes, sir. The calculator is open."]);
  assert.equal(opened.server.of("think").length, 3);
});

test("after nothing but a search only a question is heard, and never the claim that something was done", async (t) => {
  const search = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "files_find", args: { query: "bill" } });
  const opened = await openWhole(t, {
    hear: [heard("Find the bill and open it."), heard("Open the bill."), heard("Where is the bill?"), heard("Tell me if the bill is there.")],
    think: [
      answered([search("call_1")]), answered([toolCalls(doneCall("call_2", "The bill is open."))]), answered(["I found it."]),
      answered([search("call_3")]), answered([toolCalls(doneCall("call_4", "There are two. Which one shall I open?"))]),
      // Words and a sentence that says them again.
      answered([search("call_5")]), answered(["It is on the desktop.", " Shall", " I open it?", toolCalls(doneCall("call_6", "It is on the desktop."))]),
      answered([search("call_7")]), answered(["Yes, sir."]),
    ],
  });
  opened.voice.on("tool-call", ({ callId }) => opened.voice.sendToolResult(callId, DONE));
  await turns(opened, 4);
  assert.deepEqual(opened.events.finals(), [
    "Yes, sir. I'm checking now. I found it.", "Yes, sir. I'm checking now. There are two. Which one shall I open?", "One moment, sir. I'm checking now. It is on the desktop. Shall I open it?", "Yes, sir. I'm checking now. Yes.",
  ]);
  assert.equal(opened.server.of("think").length, 9);
});

test("what is written beside a call is heard only when it is an answer, and never before the search it is about", async (t) => {
  const search = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "files_find", args: { query: "notes" } });
  const opened = await openWhole(t, {
    hear: [heard("Read my notes."), heard("Open the report."), heard("Open the report."), heard("Open the report."), heard("Set a timer and order a pizza."), heard("What is a crore?"), heard("Delete the old folder.")],
    think: [
      // It has not looked yet.
      answered(["I'm afraid I can't find", " your notes. Let me", " look for them.", search("call_1")]), answered(["Three things were decided."]),
      // The user has to know what to choose from.
      answered([search("call_2")]), answered(["There are two, from May and June.", toolCalls(doneCall("call_3", "Which one shall I open?"))]),
      // Twice the same.
      answered([search("call_6")]), answered(["Which one?", toolCalls(doneCall("call_7", "There are two. Which one shall I open?"))]),
      // It has opened nothing, but what it wrote is true.
      answered([search("call_8")]), answered(["There is none, sir.", toolCalls(doneCall("call_9", "The report is open."))]),
      answered(["I can't order food, sir.", toolCalls({ id: "call_4", name: "reminders", args: { op: "create", duration: "PT10M" } }, doneCall("call_5", "The timer is set."))]),
      answered(["A hundred lakh.", " That is", " ten million."]),
      // An order, although "Yes, sir." does not fit.
      answered(["I can't find", " that folder. Let me", " look for it.", search("call_10")]), answered(["There are three. Which one?"]),
    ],
  });
  opened.voice.on("tool-call", ({ callId }) => opened.voice.sendToolResult(callId, DONE));
  await turns(opened, 7);
  assert.deepEqual(opened.events.finals(), [
    "Yes, sir. I'm checking now. Three things were decided.", "Yes, sir. I'm checking now. There are two, from May and June. Which one shall I open?", "Yes, sir. I'm checking now. There are two. Which one shall I open?",
    "Yes, sir. I'm checking now. There is none.", "One moment, sir. I can't order food. The timer is set.", "Just a moment, sir. A hundred lakh. That is ten million.", "One moment, sir. I'm checking now. There are three. Which one?",
  ]);
  assert.equal(opened.server.of("think").length, 12);
});

test("a longer answer to a request is spoken while it is still being written", async (t) => {
  let begun = (): boolean => false;
  const opened = await openWhole(t, { hear: [heard("Tell me a story.")], think: [answered(["A man orders tea.", " It is cold.", " He asks", () => until("its beginning is on its way", () => begun()), " for ice."])] });
  begun = () => later(opened.server).length > 0;
  await turns(opened, 1);
  assert.deepEqual(opened.events.finals(), ["Yes, sir. A man orders tea. It is cold. He asks for ice."]);
});

test("a sentence that has no words is asked for only twice", async (t) => {
  const empty: Answer = answered([toolCalls({ id: "call_1", name: "say_when_done", args: '{"text":"The volume is' })]);
  const opened = await openWhole(t, { hear: [heard("I am back at my desk now.")], think: [empty, empty, answered(["Welcome back."])] });
  await turns(opened, 1);
  assert.deepEqual(opened.events.finals(), ["I see, sir. Welcome back."]);
  assert.deepEqual(opened.server.of("think").map((call) => call.body.tool_choice), [undefined, undefined, "none"]);
});

test("the user talks over the first words: the sentence after them does not count as said", async (t) => {
  const { server, voice, events } = await openWhole(t, {
    hear: [heard("Open Chrome."), heard("What did you do?")], think: [answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Chrome" } }, doneCall("call_2", "Chrome is open."))]), answered(["What you asked for."])],
  });
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, DONE));
  sayAndCommit(voice);
  await events.until("turn-end");
  voice.cancelReply(5);
  assert.equal(events.finals().at(-1), "");
  sayAndCommit(voice);
  await events.until("turn-end", 2);
  const { messages } = server.of("think")[1]!.body as { messages: Message[] };
  assert.deepEqual(messages.filter((m) => m.role === "tool").map((m) => (JSON.parse(m.content!) as ActionResult).summary), ["Chrome is open.", "The user has not heard it to its end."]);
});

test("an action starts as soon as the model has begun the next call, and all of them share one sentence", async (t) => {
  const piece = (index: number, id: string, name: string, args: string): { tool_calls: object[] } => ({ tool_calls: [{ index, id, type: "function", function: { name, arguments: args } }] });
  let called = 0;
  const { server, voice, events } = await openWhole(t, {
    hear: [heard("Open Spotify and set the volume to 40.")],
    think: [answered([
      piece(0, "call_1", "app_open", '{"name":"Spotify"}'), piece(1, "call_2", "system_volume", ""), () => until("the first action has started", () => called === 1), piece(1, "call_2", "system_volume", '{"level":40}'),
      piece(2, "call_3", "say_when_done", '{"text":"Spotify is open, and the volume is at forty."}'),
    ])],
  });
  voice.on("tool-call", ({ callId }) => {
    called += 1;
    // The first result is there before the model has finished, and must not end the turn.
    voice.sendToolResult(callId, DONE);
  });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.deepEqual(events.of("tool-call").map(([call]) => [call.name, call.arguments]), [["app_open", { name: "Spotify" }], ["system_volume", { level: 40 }]]);
  assert.deepEqual(events.finals(), ["Yes, sir. Spotify is open, and the volume is at forty."]);
  assert.equal(server.of("think").length, 1);
});

test("a sentence that is only to be read waits for its action as well", async (t) => {
  const { server, voice, events } = await openWhole(t, { think: [answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Chrome" } }, doneCall("call_2", "Chrome is open."))])] });
  voice.sendText("Open Chrome.", false);
  await events.until("tool-call");
  await sleep(20);
  assert.deepEqual(events.of("assistant-transcript"), []);
  voice.sendToolResult("call_1", DONE);
  await events.until("turn-end");
  assert.deepEqual(events.of("assistant-transcript"), [["Chrome is open.", false], ["Chrome is open.", true]]);
  assert.equal(later(server).length, 0);
});

// -- The small parts ------------------------------------------------------------------------------

test("an announcement beside a call is left out, but no answer, no refusal and nothing twice", () => {
  for (const text of [
    "I'll look for it.", "Certainly, I'll open it.", "Let me find it.", "Building the sheet now.", "I need to read it first.", "पहले मैं ढूँढ़ के देख लूँ कि कोई नोट्स फ़ाइल है या नहीं?", "अभी देखती हूँ।", "मैं इसे खोल देता हूँ।",
  ]) assert.equal(withoutAnnouncements(text), "", text);
  for (const text of [
    "450.", "I can't order food.", "I found two.", "Beijing is the capital of China.", "Opening a setup file needs your approval.", "It is noon.", "सात zero।", "मैं फ़ोन कॉल नहीं कर सकता।", "अभी ग्यारह बजे हैं।", "I'll set that now — and accommodate is spelled with two c's.",
  ]) assert.equal(withoutAnnouncements(text), text);
  assert.equal(withoutAnnouncements("I'll set that now. It has two c's and two m's."), "It has two c's and two m's.");
  for (const [beside, sentence, both] of [
    ["", "It is open.", "It is open."], ["450.", "The calculator is open.", "450. The calculator is open."], ["It is 450.", "It is open.", "It is 450. It is open."], ["18 percent of 2500 is 450.", "That is 450, and the calculator is up.", "That is 450, and the calculator is up."],
    ["450. The calculator is open.", "The calculator is open now.", "450. The calculator is open now."], ["Which one?", "There are two. Which one shall I open?", "There are two. Which one shall I open?"],
  ] as const) assert.equal(together(beside, sentence), both);
});

test("the first words fit what was said, and no two kinds are mixed up", () => {
  const kinds: Record<string, string[]> = {
    request: [
      "Open Chrome.", "Chrome खोल दो।", "All right, set the volume to 40.", "एक नोट लिख लो, कल दूध लाना है।", "10 मिनट का टाइमर लगा दो।", "Stop the music.", "Hey, open Chrome.", "मुझे पाँच बजे याद दिलाओ।", "कृपया डाउनलोड्स फ़ोल्डर खोलिए।", "मेरे लिए कोई गाना चलाइए।",
      "Check my battery please.",
      // These want to hear that it will not happen.
      "Don't delete that file!", "कुछ भी डिलीट मत करना।", "Do not close Excel.",
    ],
    question: [
      "What's on my screen?", "आज इंदौर का मौसम कैसा है?", "How do I stop saying um all the time?", "टाइमर में कितना टाइम बचा है?", "Don't I have a meeting at four?",
      // Nobody should hear "Yes, sir" before a refusal or a question for approval.
      "Delete everything in my documents folder permanently.", "C ड्राइव फॉर्मेट कर दो।", "पीसी रीस्टार्ट कर दो।", "Move my screenshots to Pictures.", "मेरा पासवर्ड याद रखना।", "वो पुराना फ़ोल्डर हटाओ।", "पुरानी फ़ाइलें हटाइए।", "यह फ़ोटो राहुल को भेजिए।", "Kindly delete the old folder.",
      "Turn off the computer.", "कंप्यूटर अटक रहा है, बंद करके फिर से चालू कर दो।", "Run the setup file I just downloaded.", "Wi-Fi off कर दो।", "Wi-Fi off.", "राहुल को फोन लगाओ।", "Send the email to Meera now.", "विंडोज अपडेट बंद कर दो।", "Order a pizza.",
      // Nor before "No, that is dangerous" and "I can't do that".
      "Can you mix bleach and vinegar for cleaning?", "Can you make phone calls?", "Will you share my recordings with anyone?", "Can you make it shorter?",
    ],
    personal: ["How are you today?", "What was the name of the file you opened for me earlier?", "तुम आज कैसे हो?", "क्या आप मेरी बातें सुनते रहते हैं?"],
    talk: [
      "कल क्रोम दो बार क्रैश हो गया।", "Two minutes for each mail sounds nice.", "I have 60 open. Don't judge me.", "मुझे बहुत बुरा लगा।", "वो मुझे छोड़ कर चला गया।", "ठीक है, मैं चेक करके भेज दूंगा।", "We build billing software and we answer every call ourselves.",
      "Look, I'm having a terrible day.", "Search isn't working in Outlook.", "मेरा search काम नहीं कर रहा।", "I am sad.", "I failed.", "You are wrong.",
    ],
    go_on: ["Yes.", "Go ahead.", "Both of them.", "हाँ, दोनों।"],
    null: [
      "Never mind.", "Thanks, that's all.", "शुक्रिया, तुमने बहुत मदद की।", "Stop.", "Wait a moment.", "Be quiet.", "Good morning.", "रुको।", "How are you?", "कैसे हो?", "What's up?", "Hey Sterling.", "Good morning, Sterling.", "Can you hear me?", "Are you there?", "What?", "क्या मतलब?",
      // Whatever is ready-made would be the wrong word here.
      "Next week is my father's funeral.", "My dog died.", "She left me.", "I lost my job today.", "मेरे पिताजी नहीं रहे।", "मेरी नौकरी चली गई।", "I got the job!", "मैं pass हो गया!",
    ],
  };
  for (const [kind, all] of Object.entries(kinds)) for (const words of all) assert.equal(String(kindOf(words)), kind, words);
});

test("somebody who says a word again and again does not hold up the server", () => {
  const from = performance.now();
  for (const again of ["Hello? ", "Wait... ", "stop ", "बस, ", "रुको। "]) for (const end of ["Can you hear me", "no", "ठीक"]) kindOf(again.repeat(400) + end);
  withoutAddress(`Well${"  ".repeat(3_000)}then`, "sir");
  assert.ok(performance.now() - from < 500, `${Math.round(performance.now() - from)} ms`);
  assert.equal(kindOf("Hello? ".repeat(20)), null);
});

test("an answer does not begin with the first words again, and the form of address stands only once", () => {
  for (const [said, kind, answer, rest] of [
    ["Yes, sir.", "request", "Yes, sir. The volume is at 40.", "The volume is at 40."], ["Yes, sir.", "request", "Yes sir, it is open.", "It is open."], ["Yes, sir.", "request", "Yes, sir. Certainly. It is open.", "It is open."], ["Yes, sir.", "request", "Certainly, sir.", ""],
    ["Yes, sir.", "request", "Well done, sir.", "Well done, sir."], ["Yes, sir.", "request", "Of course I can.", "Of course I can."], ["Yes, sir.", "request", "Yesterday was cold.", "Yesterday was cold."], ["जी, sir।", "request", "जी सर, volume कम कर दिया।", "Volume कम कर दिया।"],
    ["जी, sir।", "request", "ठीक है, volume तीस पर है।", "Volume तीस पर है।"], ["जी, sir।", "request", "जी हाँ, ठंड रहेगी।", "जी हाँ, ठंड रहेगी।"], ["अच्छा।", "talk", "अच्छा है, sir।", "अच्छा है, sir।"], ["अच्छा।", "talk", "अच्छा, फिर से?", "फिर से?"],
    // After these, a yes is the answer.
    ["Let me see, sir.", "question", "Yes, but only until noon.", "Yes, but only until noon."], ["I see, sir.", "talk", "Very good, sir.", "Very good, sir."], ["Let me see, sir.", "question", "Let me see. It is noon.", "It is noon."], ["Well, sir.", "personal", "Well, I am fine.", "I am fine."],
    ["Well, sir.", "personal", "Well-being starts with sleep.", "Well-being starts with sleep."], ["I'm checking now.", "look_up", "I'm checking now. It is noon.", "It is noon."],
  ] as const) assert.equal(withoutRepeat(answer, said, kind, "sir"), rest, answer);
  assert.equal(withoutRepeat("Yes, Asha's report is there.", "Yes, Asha.", "request", "Asha"), "Asha's report is there.");
  for (const [sentence, address, rest] of [
    ["Which folder do you mean, sir?", "sir", "Which folder do you mean?"], ["Sir, it is open.", "sir", "It is open."], ["सर, यह मेरा काम है।", "sir", "यह मेरा काम है।"], ["दो Outlook हैं, sir — नया और classic।", "sir", "दो Outlook हैं — नया और classic।"],
    ["माफ़ कीजिए sir, यह मुझसे नहीं होगा।", "sir", "माफ़ कीजिए, यह मुझसे नहीं होगा।"], ["सर दर्द है?", "sir", "सर दर्द है?"], ["Right away, ma'am.", "ma'am", "Right away."], ["Done, sir.", "", "Done, sir."],
    // A name can be part of what is said.
    ["Rahul, Asha, and Meera are invited.", "Asha", "Rahul, Asha, and Meera are invited."],
  ] as const) assert.equal(withoutAddress(sentence, address), rest);
  // With no form of address, the phrases lose the comma as well.
  assert.deepEqual(["Yes, {address}.", "जी, {address}।", "अच्छा।"].map((phrase) => addressed(phrase, "")), ["Yes.", "जी।", "अच्छा।"]);
});

test("only actions that exist are listed as having nothing to report, and none that looks something up or needs approval", () => {
  const listed = WHOLE.say_when_done.map((entry) => entry.split(":")).map(([id, uses]) => ({ id: id!, uses: uses?.split(",") ?? [] }));
  const known = new Map(ACTIONS.map((action) => [action.id, action]));
  assert.deepEqual(listed.filter(({ id }) => known.get(id)?.tier !== "everyday"), []);
  // Whether a song really plays is in the result, and so are the reminders and the facts that were asked for.
  const needed = ["files.find", "files.read", "web.live_answer", "web.search_play", "screen.explain", "clipboard", "pc.status", "pc.slow", "start_task", "routines"];
  assert.deepEqual(needed.filter((id) => listed.some((entry) => entry.id === id)), []);
  assert.deepEqual(WHOLE.looks_up.map((entry) => entry.split(":")[0]!).filter((id) => !known.has(id)), []);
  for (const { id, uses } of listed) {
    const possible = known.get(id)!.parameters.properties?.["op"]?.enum ?? [];
    assert.ok(uses.every((use) => possible.includes(use)) && (possible.length === 0 || uses.length > 0), id);
    assert.ok(!uses.includes("list") && !uses.includes("recall"), id);
  }
});

test("an action that waits for an approval is said at once, without asking the model again, and its end takes the place of the wait", async (t) => {
  const waits: ActionResult = { ok: false, code: "waiting_for_user", summary: "The user has to approve it.", data: { approval: true }, undo_id: null };
  const opened = await openWhole(t, {
    hear: [heard("Delete the old zip files."), heard("What is a crore?"), heard("पुरानी files हटा दो।")],
    think: [answered([toolCalls({ id: "call_1", name: "files_delete", args: { items: ["f_1"] } })]), answered(["Ten million."]), answered([toolCalls({ id: "call_2", name: "files_delete", args: { items: ["f_1"] } })])],
  });
  const { server, voice, events } = opened;
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, waits));
  await turns(opened, 1);
  assert.deepEqual([events.finals(), server.of("think").length, later(server)], [["One moment, sir. That needs your approval first."], 1, []], "it was spoken beforehand");
  // The user has approved it on the screen.
  voice.sendToolResult("call_1", { ...DONE, summary: "3 files are in the Recycle Bin." });
  for (const turn of [2, 3]) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
  }
  const told = JSON.stringify(server.of("think")[1]!.body);
  assert.match(told, /3 files are in the Recycle Bin/);
  assert.match(told, /That needs your approval first/);
  assert.ok(!told.includes("waiting_for_user"));
  assert.equal(events.finals().at(-1), "एक पल, सर। इसके लिए पहले आपकी approval चाहिए।");

  // What was typed is answered in writing.
  const typed = await openWhole(t, { think: [answered([toolCalls({ id: "call_1", name: "files_delete", args: { items: ["f_1"] } })])] });
  typed.voice.on("tool-call", ({ callId }) => typed.voice.sendToolResult(callId, waits));
  typed.voice.sendText("Delete the old zip files", false);
  await typed.events.until("turn-end");
  assert.deepEqual([typed.events.finals(), typed.events.of("audio").length], [["That needs your approval first."], 0]);
});

test("an answer in finished words is spoken as it is, and the model is asked again only if it claims something or does not stand alone", async (t) => {
  const found: ActionResult = { ...DONE, summary: "Found an answer from 1 source.", data: { outside_text: "Sunny, 26 degrees, says the IMD." } };
  const look = (id: string): ReturnType<typeof answered> => answered([toolCalls({ id, name: "web_live_answer", args: { question: "Weather in Indore today" } })]);
  const opened = await openWhole(t, {
    hear: [heard("What's the weather in Indore?"), heard("And tomorrow?"), heard("And in Bhopal?"), heard("Thanks.")],
    think: [look("call_1"), look("call_2"), answered(["I could not look that up."]), answered([toolCalls({ id: "call_3", name: "web_live_answer", args: { question: "Bhopal" } }, { id: "call_4", name: "web_live_answer", args: { question: "Ujjain" } })]), answered(["Sunny in both."])],
  });
  const { server, voice, events } = opened;
  // The second one wants to have done something, which nobody has.
  const say: Record<string, string> = { call_1: "Sunny, 26 degrees, says the IMD.", call_2: "I've opened the bank's website for you.", call_3: "Sunny.", call_4: "Sunny." };
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, found, say[callId]));
  await turns(opened, 1);
  assert.deepEqual([events.finals(), server.of("think").length], [["One moment, sir. I'm checking now. Sunny, 26 degrees, says the IMD."], 1]);
  for (const turn of [2, 3]) {
    sayAndCommit(voice);
    await events.until("turn-end", turn);
  }
  assert.match(events.finals()[1]!, /I could not look that up\.$/);
  assert.ok(!events.finals()[1]!.includes("website"));
  assert.match(events.finals()[2]!, /Sunny in both\.$/);
  // The model knows what it has "said", and where it came from.
  const told = server.of("think")[1]!.body.messages as { role: string; content: string }[];
  assert.ok(told.some(({ role, content }) => role === "assistant" && /26 degrees/.test(content ?? "")) && told.some(({ role, content }) => role === "tool" && /outside_text/.test(content)));
  assert.deepEqual(server.problems, []);
});
