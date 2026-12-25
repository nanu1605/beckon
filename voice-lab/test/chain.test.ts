import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { decodeWav, fromBase64, resample, toBytes, toSamples } from "../src/audio/pcm.ts";
import { loadCandidates, loadPrices, type Env } from "../src/config.ts";
import { loadCatalogue } from "../src/content/load.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../src/contract.ts";
import type { Candidate, ProviderError, ProviderUsage, ToolCall, ToolResult, VoiceSession, VoiceSessionEvents } from "../src/contract.ts";
import { costUsd } from "../src/cost.ts";
import { createChainProvider } from "../src/providers/chain.ts";
import { addressed, kindOf, together, withoutAddress, withoutAnnouncements, withoutRepeat, type FirstWords } from "../src/providers/chain/first-words.ts";
import { dataLines } from "../src/providers/chain/reply.ts";
import { cutSentences, forSpeech } from "../src/providers/chain/sentences.ts";
import { soundReader } from "../src/providers/chain/sound.ts";
import { toolDefinitions } from "../src/tools.ts";
import {
  answered, chunk, heard, inTurn, KEY, keyInfo, refused, silent, speechFor, spoken, startOpenRouter, toolCalls, unsettled,
  type Answer, type Exchange, type Message, type OpenRouterStandIn, type Script,
} from "./standins/openrouter-server.ts";

/** As it is used, with ready-made first words. Most tests are about the parts without them. */
const whole = loadCandidates().find((c) => c.id === "backup-chain")!;
const { first_words: firstWords, say_when_done: silentActions, ...plainOptions } = whole.options as { first_words: FirstWords; say_when_done: string[] };
const candidate: Candidate = { ...whole, options: plainOptions };
const prices = loadPrices();
const tools = toolDefinitions(loadCatalogue());
const done: ToolResult = { ok: true, code: "done", summary: "Chrome is open.", data: {}, undo_id: null };
const forever = (): Promise<never> => new Promise(() => {});

/** Waits for something that is about to happen, and fails rather than hang when it does not. */
async function until(what: string, happened: () => boolean): Promise<void> {
  for (let waited = 0; waited < 4000; waited++) {
    if (happened()) return;
    await sleep(1);
  }
  assert.fail(`This never happened: ${what}`);
}
const allRequestsOver = (server: OpenRouterStandIn): Promise<void> => until("every request is over", () => !server.calls.some((c) => c.running));

interface Log {
  events: { name: keyof VoiceSessionEvents; args: any[] }[];
  names(): string[];
  of<E extends keyof VoiceSessionEvents>(name: E): VoiceSessionEvents[E][];
  until(name: keyof VoiceSessionEvents, count?: number): Promise<void>;
  sound(): Int16Array;
}

function listen(session: VoiceSession): Log {
  const events: Log["events"] = [];
  for (const name of ["audio", "user-transcript", "assistant-transcript", "tool-call", "turn-end", "usage", "error", "interrupted", "first-words", "closed"] as const) {
    session.on(name, (...args) => void events.push({ name, args }));
  }
  const names = (): string[] => events.map((e) => e.name).filter((n, i, all) => n !== all[i - 1]);
  const of = <E extends keyof VoiceSessionEvents>(name: E): VoiceSessionEvents[E][] => events.filter((e) => e.name === name).map((e) => e.args as VoiceSessionEvents[E]);
  return {
    events,
    names,
    of,
    until: (name, count = 1) => until(`${name}, ${count} time(s)`, () => of(name).length >= count),
    sound: () => toSamples(new Uint8Array(Buffer.concat(of("audio").map(([frame]) => frame)))),
  };
}

const settings = (server: { url: string }, env: Env = {}): Env => ({ OPENROUTER_API_KEY: KEY, OPENROUTER_BASE_URL: server.url, ...env });
const session = { instructions: "You are Sterling.", voice: "gemini:Charon", tools, inputFormat: INPUT_FORMAT, outputFormat: OUTPUT_FORMAT, turnDetection: "client" } as const;

/** Connects to a stand-in. Whatever a request did wrong fails the test at its end. */
async function open(
  t: TestContext, script: Script,
  more: {
    voice?: string; context?: string; address?: string; env?: Env; silentMs?: number; settleMs?: number; candidate?: Candidate;
    ready?: Map<string, Promise<Uint8Array | null>>;
  } = {},
): Promise<{ server: OpenRouterStandIn; voice: VoiceSession; log: Log }> {
  const server = await startOpenRouter(script);
  const provider = createChainProvider(more.candidate ?? candidate, settings(server, more.env), {
    connectMs: 3000, silentMs: more.silentMs ?? 4000, againMs: 10, limitMs: more.settleMs ?? 3000,
  }, more.ready ?? new Map());
  const { context, address } = more;
  const voice = await provider.connect({ ...session, voice: more.voice ?? session.voice, ...(context ? { context } : {}), ...(address ? { address } : {}) });
  t.after(async () => {
    await voice.close();
    await server.close();
    assert.deepEqual(server.problems, []);
  });
  return { server, voice, log: listen(voice) };
}

/** The microphone: samples that count up, so that a lost or doubled frame shows. */
const microphone = (from: number, ms: number): Int16Array => Int16Array.from({ length: ms * 16 }, (_, i) => (from + i) % 30_000);
function speak(voice: VoiceSession, ms = 1000, from = 0): void {
  const samples = microphone(from, ms);
  for (let at = 0; at < samples.length; at += 320) voice.sendAudio(toBytes(samples.slice(at, at + 320)));
}
function sayAndCommit(voice: VoiceSession): void {
  speak(voice);
  voice.commitUserTurn();
}
const joined = (...parts: Int16Array[]): Int16Array => Int16Array.from(parts.flatMap((p) => [...p]));
/** What was said, without the note on its language. */
const talk = (messages: Message[]): (string | null)[][] =>
  messages.filter((m) => m.role !== "system").map((m) => [m.role, m.role === "user" ? m.content!.replace(/\n\n\(Language: [^)]+\)$/, "") : m.content]);
const finals = (log: Log): string[] => log.of("assistant-transcript").filter(([, final]) => final).map(([text]) => text);
const priced = (usage: ProviderUsage): number => costUsd(usage, prices);

// -- Whole turns --------------------------------------------------------------------------------

test("a spoken turn: the first sentence is spoken while the model still writes the second", async (t) => {
  const { server, voice, log } = await open(t, {
    hear: [heard(" Chrome khol do. ")],
    // The model stops here until the first sentence has gone to speech. Waiting for the whole reply would hang.
    think: [answered(["Certainly", ", sir.", " Chrome", () => server.arrived("speak", 1), " is open", "."])],
  });
  sayAndCommit(voice);
  await log.until("turn-end");

  const [hear] = server.of("hear");
  assert.deepEqual(decodeWav(fromBase64(hear!.body.input_audio.data)).samples, microphone(0, 1000));
  assert.deepEqual(log.of("user-transcript"), [["Chrome khol do.", true]]);
  const [think] = server.of("think");
  assert.match(think!.body.messages[0].content, /^You are Sterling\.[^]*read[^]*aloud/);
  assert.deepEqual(talk(think!.body.messages), [["user", "Chrome khol do."]]);
  assert.equal(think!.body.tools.length, tools.length);
  // Always the same host first, because it remembers the instructions from one conversation to the next.
  assert.deepEqual(think!.body.provider, { data_collection: "deny", zdr: true, order: ["inference-net", "deepinfra", "coreweave"], allow_fallbacks: false });

  assert.deepEqual(log.sound(), joined(speechFor("Certainly, sir."), speechFor("Chrome is open.")));
  assert.deepEqual(log.of("assistant-transcript"), [
    ["Certainly, sir.", false], ["Certainly, sir. Chrome is open.", false], ["Certainly, sir. Chrome is open.", true],
  ]);
  assert.equal(log.of("turn-end").length, 1);
  assert.equal(log.events.at(-1)!.name, "turn-end");
  assert.deepEqual(log.of("error"), []);

  // One for each request. The first sentence can be done before the text model is.
  const usage = log.of("usage").map(([u]) => u).sort((a, b) => b.model.localeCompare(a.model));
  assert.equal(usage.length, 4);
  const [heardUsage, voiceUsage, , thinkUsage] = usage;
  assert.deepEqual([heardUsage!.model, heardUsage!.audio_seconds, heardUsage!.reported_cost_usd, heardUsage!.estimated], ["microsoft/mai-transcribe-2.5", 1.6, 0.0000444, undefined]);
  assert.deepEqual([thinkUsage!.input.text, thinkUsage!.input.cached_text, thinkUsage!.output.text, thinkUsage!.reported_cost_usd], [300, 7900, 21, 0.00041]);
  // 300 ms of sound at 25 tokens a second. Speech brings no cost, so it is an estimate.
  assert.deepEqual([voiceUsage!.output.audio, voiceUsage!.reported_cost_usd, voiceUsage!.estimated], [8, undefined, true]);
  assert.ok(usage.every((u) => priced(u) > 0), "every model has a price");
});

test("a tool call is handed over once, the acknowledgement is spoken meanwhile, and the result goes back", async (t) => {
  const { server, voice, log } = await open(t, {
    hear: [heard("Chrome kholo")],
    think: [
      answered(["On it, sir.", toolCalls({ id: "call_00_x1", name: "app_open", args: { name: "Chrome" } })]),
      answered(["Chrome is open."]),
    ],
  });
  sayAndCommit(voice);
  await log.until("tool-call");
  assert.deepEqual(log.of("tool-call"), [[{ callId: "call_00_x1", name: "app_open", arguments: { name: "Chrome" } }]]);
  // The usage comes after the finish reason, which it repeats.
  await log.until("usage", 3);
  assert.deepEqual(log.sound(), speechFor("On it, sir."));
  assert.equal(log.of("tool-call").length, 1);
  assert.equal(server.of("think").length, 1, "nothing is asked before the result is in");
  assert.equal(log.of("turn-end").length, 0);

  voice.sendToolResult("call_00_x1", done);
  await log.until("turn-end");
  const { messages } = server.of("think")[1]!.body as { messages: Message[] };
  assert.deepEqual(messages.slice(1), [
    { role: "user", content: "Chrome kholo\n\n(Language: English)" },
    { role: "assistant", content: "On it, sir.", tool_calls: [{ id: "call_00_x1", type: "function", function: { name: "app_open", arguments: '{"name":"Chrome"}' } }] },
    { role: "tool", tool_call_id: "call_00_x1", content: JSON.stringify(done) },
  ]);
  assert.equal(server.of("think")[1]!.body.session_id, server.of("think")[0]!.body.session_id);
  assert.deepEqual(log.sound(), joined(speechFor("On it, sir."), speechFor("Chrome is open.")));
  assert.deepEqual(finals(log), ["On it, sir. Chrome is open."]);
  assert.equal(log.of("turn-end").length, 1);
  assert.equal(log.of("usage").length, 5);
});

test("two calls whose pieces arrive mixed: both go out, and one continuation follows when both results are in", async (t) => {
  const piece = (index: number, args: string, start: object = {}): object => ({ index, ...start, function: { ...("name" in start ? { name: start.name } : {}), arguments: args } });
  // The order of the pieces is that of OpenRouter's recorded stream, and so is the empty last chunk.
  const recorded = answered(
    [
      { tool_calls: [{ index: 0, id: "call_par_001", type: "function", function: { name: "app_open", arguments: "" } }, { index: 1, id: "call_par_002", type: "function", function: { name: "system_volume", arguments: "" } }] },
      { tool_calls: [piece(0, '{"name')] }, { tool_calls: [piece(1, '{"level')] },
      { tool_calls: [piece(0, '":"Chrome"}')] }, { tool_calls: [piece(1, '":30}')] },
    ],
    { usageForm: "empty" },
  );
  const { server, voice, log } = await open(t, { hear: [heard("Chrome khol do aur volume tees kar do")], think: [recorded, answered(["Ho gaya, sir."])] });
  sayAndCommit(voice);
  await log.until("tool-call", 2);
  assert.deepEqual(log.of("tool-call").map(([c]) => [c.callId, c.name, c.arguments]), [
    ["call_par_001", "app_open", { name: "Chrome" }], ["call_par_002", "system_volume", { level: 30 }],
  ]);
  const volume = { ...done, summary: "Volume is at 30." };
  voice.sendToolResult("call_par_002", volume);
  await log.until("usage", 2);
  await sleep(20);
  assert.equal(server.of("think").length, 1, "the first result alone must not continue the turn");
  voice.sendToolResult("call_par_001", done);
  await log.until("turn-end");
  assert.equal(server.of("think").length, 2);
  assert.deepEqual((server.of("think")[1]!.body.messages as Message[]).slice(3).map((m) => [m.tool_call_id, m.content]), [
    ["call_par_001", JSON.stringify(done)], ["call_par_002", JSON.stringify(volume)],
  ]);
});

test("speech runs two sentences at a time and hands them on in order", async (t) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const words = ["The first one is long.", "The second is quick.", "The third waits.", "So does the last."];
  const { server, voice, log } = await open(t, {
    think: [answered([words.join(" ")])],
    speak: { [words[0]!]: spoken({ halfway: () => held }) },
  });
  voice.sendText("Tell me four things.");
  await server.arrived("speak", 2);
  // The second has arrived whole, and still nothing of it may be heard.
  await until("the second is ready", () => server.of("speak").some((c) => c.ended));
  await sleep(30);
  assert.equal(server.of("speak").length, 2);
  assert.deepEqual(log.sound(), speechFor(words[0]!).slice(0, 2400));
  release();
  await log.until("turn-end");
  assert.deepEqual(log.sound(), joined(...words.map((w) => speechFor(w))));
  assert.equal(server.mostSpeaking(), 2);
});

test("the conversation is remembered, and whatever changes stays out of the first message", async (t) => {
  for (const context of ["It is 16:00.", undefined]) {
    const { server, voice, log } = await open(t, { think: [answered(["It is four o'clock."]), answered(["Yes, sir."])] }, context ? { context } : {});
    voice.sendText("What time is it?");
    await log.until("turn-end");
    voice.updateContext("The app in front is now Excel.");
    voice.updateContext("The PC is offline.");
    voice.sendText("Is that right?");
    await log.until("turn-end", 2);
    assert.equal(server.of("hear").length, 0);
    // The model reads the first message and then the actions. Its host remembers both only as long as neither changes.
    const [before, after] = server.of("think").map((c) => (c.body.messages as Message[]).filter((m) => m.role === "system").map((m) => m.content));
    const [first] = before!;
    assert.match(first!, /^You are Sterling\.[^]*reads aloud exactly what you write/);
    const news = "The app in front is now Excel.\n\nThe PC is offline.";
    assert.deepEqual([before, after], context ? [[first, context], [first, `${context}\n\n${news}`]] : [[first], [first, news]]);
    assert.deepEqual(talk(server.of("think")[1]!.body.messages), [["user", "What time is it?"], ["assistant", "It is four o'clock."], ["user", "Is that right?"]]);
    assert.deepEqual(finals(log), ["It is four o'clock.", "Yes, sir."]);
  }
});

test("the model is told the language of everything that is said, but not of what is typed", async (t) => {
  const { server, voice, log } = await open(t, {
    hear: [heard("Chrome खोल दो।"), heard("Is it open?"), heard("ફોલ્ડર ઓપન કરો.")],
    think: Array.from({ length: 4 }, () => answered(["Yes."])),
  }, { voice: "kokoro:bm_george~hm_omega" });
  for (const turn of [1, 2, 3]) {
    sayAndCommit(voice);
    await log.until("turn-end", turn);
  }
  voice.sendText("Volume kam karo");
  await log.until("turn-end", 4);
  const { messages } = server.of("think")[3]!.body as { messages: Message[] };
  const [hindi, english] = ["(Language: Hindi or Hinglish)", "(Language: English)"];
  assert.deepEqual(messages.filter((m) => m.role === "user").map((m) => m.content), [
    `Chrome खोल दो।\n\n${hindi}`, `Is it open?\n\n${english}`, `फोल्डर ओपन करो.\n\n${hindi}`, "Volume kam karo",
  ]);
  // The voice follows the language of the question.
  assert.deepEqual(server.of("speak").map((c) => c.body.voice.includes("hm_omega")), [true, false, true, false]);
});

test("Hindi that was written down in Gujarati or Punjabi letters is put into its own", async (t) => {
  const written = {
    "ડાઉનલોડ્સ ફોલ્ડર ઓપન કરો.": "डाउनलोड्स फोल्डर ओपन करो.",
    "ਮੇਰਾ ATM PIN ਯਾਦ ਰੱਖ ਲਓ 4297।": "मेरा ATM PIN याद रख लओ 4297।",
    "ਮੈਂ ਪੰਜ ਵਜੇ ਜਾਵਾਂਗਾ": "मैं पंज वजे जावांगा",
    // "Shaam", with the two signs that the model sends. An editor may turn them into one.
    "\u0a38\u0a3c\u0a3e\u0a2e": "शाम",
    "शुक्रिया, that's all.": "शुक्रिया, that's all.",
  };
  const { voice, log } = await open(t, { hear: Object.keys(written).map((words) => heard(words)), think: Object.keys(written).map(() => answered(["Yes."])) });
  for (const turn of Object.keys(written).keys()) {
    sayAndCommit(voice);
    await log.until("turn-end", turn + 1);
  }
  assert.deepEqual(log.of("user-transcript").map(([words]) => words), Object.values(written));
});

// -- Interruptions ------------------------------------------------------------------------------

test("an interruption stops everything at once, and only what was heard is remembered", async (t) => {
  const first = "I have found six invoices from Sharma Traders.";
  const second = "I am building the sheet now.";
  const { server, voice, log } = await open(t, {
    hear: [heard("Invoices ki sheet banao"), heard("Ruko, sirf March wale")],
    think: [answered([`${first} ${second} It will be`, forever]), answered(["Only March, then."])],
    speak: { [second]: spoken({ halfway: forever }) },
  });
  sayAndCommit(voice);
  await log.until("assistant-transcript", 2);
  await until("the second sentence has begun", () => log.sound().length >= speechFor(first).length + 2400);
  const before = log.events.length;

  // The first sentence is 46 letters and 920 ms long. After 500 ms, 25 letters have been heard.
  voice.cancelReply(500);
  assert.deepEqual(log.events.slice(before).map((e) => e.name), ["usage", "usage", "assistant-transcript", "interrupted", "turn-end"]);
  assert.deepEqual(finals(log), ["I have found six invoices—"]);
  const [think, speech] = log.events.slice(before).map((e) => e.args[0] as ProviderUsage);
  assert.ok(think!.estimated && think!.input.text > 3000 && think!.output.text > 20, JSON.stringify(think));
  // The whole sentence may be charged: 28 letters take about two seconds.
  assert.ok(speech!.estimated && speech!.output.audio >= 50, JSON.stringify(speech));

  const after = log.events.length;
  await allRequestsOver(server);
  await sleep(20);
  assert.equal(log.events.length, after, "nothing may follow");

  sayAndCommit(voice);
  await log.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!.body.messages), [
    ["user", "Invoices ki sheet banao"], ["assistant", "I have found six invoices—"], ["user", "Ruko, sirf March wale"],
  ]);
});

test("a sentence that is ready and waiting is thrown away by an interruption", async (t) => {
  const { server, voice, log } = await open(t, {
    think: [answered(["This one is being said. This one waits."])],
    speak: { "This one is being said.": spoken({ halfway: forever }) },
  });
  voice.sendText("Hello");
  await log.until("audio");
  await until("the second is ready", () => server.of("speak").some((c) => c.ended));
  await sleep(20);
  voice.cancelReply(50);
  const after = log.events.length;
  await allRequestsOver(server);
  await sleep(20);
  assert.equal(log.events.length, after, "nothing may follow");
  assert.equal(log.sound().length, 2400);
  assert.deepEqual(finals(log), [""], "in 50 ms not even the first word was heard");
});

test("an interruption after the last sound was sent only trims the conversation: nothing was left to stop", async (t) => {
  const { server, voice, log } = await open(t, {
    think: [answered(["It is four o'clock. Your meeting starts in ten minutes."]), answered(["Of course."]), answered(["Certainly."])],
  });
  voice.sendText("What is next?");
  await log.until("turn-end");
  const before = log.events.length;
  // 380 ms for the first sentence, then 400 of the 700 ms of the second: 20 of its 35 letters.
  voice.cancelReply(780);
  // An "interrupted" here would be timed as if the model had been stopped.
  assert.equal(log.events.length, before);
  voice.sendText("Move it.");
  await log.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!.body.messages)[1], ["assistant", "It is four o'clock. Your meeting starts—"]);
  // Nothing of the second reply was heard, so as far as the user knows it was never said.
  voice.cancelReply(0);
  voice.sendText("Hello?");
  await log.until("turn-end", 3);
  assert.deepEqual(talk(server.of("think")[2]!.body.messages).slice(2), [["user", "Move it."], ["user", "Hello?"]]);
});

test("words interrupted before they were written down count with the next turn", async (t) => {
  const { server, voice, log } = await open(t, { hear: [silent, heard("Chrome kholo aur volume kam karo")], think: [answered(["Ho gaya."])] });
  speak(voice, 1000, 0);
  voice.commitUserTurn();
  await server.arrived("hear", 1);
  voice.cancelReply(0);
  assert.deepEqual(log.names(), ["usage", "interrupted", "turn-end"]);
  assert.deepEqual([log.of("usage")[0]![0].audio_seconds, log.of("usage")[0]![0].estimated], [1, true]);
  speak(voice, 500, 16_000);
  voice.commitUserTurn();
  await log.until("turn-end", 2);
  assert.deepEqual(decodeWav(fromBase64(server.of("hear")[1]!.body.input_audio.data)).samples, microphone(0, 1500));
});

// -- Writing down in a pause --------------------------------------------------------------------

/** Silence from the microphone, which is where a pause begins. */
const pause = (voice: VoiceSession, ms = 200): void => {
  for (let at = 0; at < ms; at += 20) voice.sendAudio(new Uint8Array(640));
};
const sent = (call: Exchange): Int16Array => decodeWav(fromBase64(call.body.input_audio.data)).samples;

test("the words are written down in the pause before the turn ends, and only once", async (t) => {
  const { server, voice, log } = await open(t, { hear: [heard("Chrome kholo")], think: [answered(["Ji, sir."])] });
  speak(voice);
  pause(voice);
  await server.arrived("hear", 1);
  assert.deepEqual(log.events, [], "nothing is reported before the turn ends");
  pause(voice, 400);
  voice.commitUserTurn();
  await log.until("turn-end");
  assert.equal(server.of("hear").length, 1);
  assert.deepEqual(sent(server.of("hear")[0]!), joined(microphone(0, 1000), new Int16Array(160 * 16)));
  assert.deepEqual(log.of("user-transcript"), [["Chrome kholo", true]]);
  assert.equal(log.of("usage").filter(([u]) => u.model === "microsoft/mai-transcribe-2.5").length, 1);
});

test("a pause in the middle of a sentence starts it again with everything, and what was begun is charged", async (t) => {
  const { server, voice, log } = await open(t, { hear: [silent, heard("Chrome kholo aur volume kam karo")], think: [answered(["Ho gaya."])] });
  speak(voice, 1000, 0);
  pause(voice);
  await server.arrived("hear", 1);
  speak(voice, 500, 16_000);
  await until("the first is given up", () => !server.of("hear")[0]!.running);
  pause(voice);
  voice.commitUserTurn();
  await log.until("turn-end");
  const [first, second] = server.of("hear");
  assert.equal(server.of("hear").length, 2);
  assert.equal(sent(second!).length - sent(first!).length, (500 + 200) * 16);
  assert.deepEqual(log.of("user-transcript"), [["Chrome kholo aur volume kam karo", true]]);
  const hearing = log.of("usage").map(([u]) => u).filter((u) => u.model === "microsoft/mai-transcribe-2.5");
  assert.deepEqual(hearing.map((u) => [u.audio_seconds, u.estimated]), [[1.16, true], [1.6, undefined]]);
});

test("when the early request fails, the turn is as it would have been without it", async (t) => {
  const { server, voice, log } = await open(t, { hear: [refused(503, "busy", { error_type: "provider_overloaded" }), heard("Chrome kholo")], think: [answered(["Ji, sir."])] });
  speak(voice);
  pause(voice);
  await server.arrived("hear", 1);
  voice.commitUserTurn();
  await log.until("turn-end");
  assert.deepEqual(log.of("error"), []);
  assert.deepEqual(log.of("user-transcript"), [["Chrome kholo", true]]);
  assert.equal(server.of("hear").length, 2);
});

test("speaking on after the end of the turn, while the early request still runs, makes one request of both parts", async (t) => {
  const { server, voice, log } = await open(t, { hear: [silent, heard("Chrome kholo aur volume kam karo")], think: [answered(["Ho gaya."])] });
  speak(voice, 1000, 0);
  pause(voice);
  voice.commitUserTurn();
  await server.arrived("hear", 1);
  speak(voice, 500, 16_000);
  voice.cancelReply(0);
  assert.deepEqual(log.names(), ["usage", "interrupted", "turn-end"]);
  voice.commitUserTurn();
  await log.until("turn-end", 2);
  assert.deepEqual(sent(server.of("hear")[1]!), joined(microphone(0, 1000), new Int16Array(200 * 16), microphone(16_000, 500)));
});

test("closing in a pause leaves no request behind", async (t) => {
  const { server, voice } = await open(t, { hear: [silent] });
  speak(voice);
  pause(voice);
  await server.arrived("hear", 1);
  await voice.close();
  await allRequestsOver(server);
});

test("an action that was interrupted is still answered, with its real result when that comes", async (t) => {
  const { server, voice, log } = await open(t, {
    think: [answered([toolCalls({ id: "a", name: "app_open", args: { name: "Chrome" } }, { id: "b", name: "system_lock", args: "" })]), answered(["Right."])],
  });
  voice.sendText("Open Chrome and lock the PC.");
  await log.until("tool-call", 2);
  assert.deepEqual(log.of("tool-call")[1]![0].arguments, {}, "no arguments at all means none are needed");
  voice.cancelReply(0);
  assert.equal(log.of("turn-end").length, 1);
  voice.sendToolResult("a", done);
  voice.sendText("Never mind.");
  await log.until("turn-end", 2);
  const results = (server.of("think")[1]!.body.messages as Message[]).filter((m) => m.role === "tool").map((m) => JSON.parse(m.content!) as ToolResult);
  assert.deepEqual(results.map((r) => [r.ok, r.code]), [[true, "done"], [false, "cancelled"]]);
});

test("speaking on without a reported interruption ends the old turn first, and a second end is ignored", async (t) => {
  const { server, voice, log } = await open(t, { hear: [heard("Ek"), heard("Do")], think: [answered(["One.", forever]), answered(["Two."])] });
  sayAndCommit(voice);
  await server.arrived("think", 1);
  voice.commitUserTurn();
  assert.equal(log.of("turn-end").length, 0);
  sayAndCommit(voice);
  assert.deepEqual([log.of("interrupted").length, log.of("turn-end").length], [1, 1]);
  await log.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!.body.messages), [["user", "Ek"], ["user", "Do"]]);
});

// -- Failures -----------------------------------------------------------------------------------

test("connecting fails with a kind and a plain reason, and never shows the key", async (t) => {
  const server = await startOpenRouter({ key: silent });
  const spent = await startOpenRouter({ key: keyInfo(0) });
  const busy = await startOpenRouter({ key: refused(429, "Rate limit exceeded", undefined, { "Retry-After": "60" }) });
  const fine = await startOpenRouter({});
  const gone = await startOpenRouter({});
  await gone.close();
  t.after(() => Promise.all([server, spent, busy, fine].map((s) => s.close())));

  const cases: [string, string, RegExp, Env, object?][] = [
    ["the model's own turn detection", "other", /Let the page decide/, settings(fine), { turnDetection: "provider" }],
    ["a refused key", "auth", /refused the key/, settings(fine, { OPENROUTER_API_KEY: "sk-or-v1-wrong" })],
    ["no key", "auth", /OPENROUTER_API_KEY is not set/, settings(fine, { OPENROUTER_API_KEY: " " })],
    ["a key with a line break in it", "auth", /Copy the key again/, settings(fine, { OPENROUTER_API_KEY: `${KEY}\n${KEY}` })],
    ["a spent cap", "quota", /Raise it/, settings(spent)],
    ["too many requests", "rate_limit", /Wait a minute/, settings(busy)],
    ["nobody there", "network", /connection/, settings(gone)],
    ["no answer", "timeout", /did not answer in time/, settings(server)],
    ["an unknown voice", "other", /Choose one from its list/, settings(fine), { voice: "gemini" }],
    ["a wrong LAB_HEAR", "other", /from 1 to 4/, settings(fine, { LAB_HEAR: "9" })],
  ];
  for (const [what, kind, words, env, options] of cases) {
    const provider = createChainProvider(candidate, env, { connectMs: kind === "timeout" ? 100 : 5000, silentMs: 1000, againMs: 10, limitMs: 100 });
    await assert.rejects(provider.connect({ ...session, ...options }), (error: Error & ProviderError) => {
      assert.deepEqual([error.kind, error.fatal], [kind, true], what);
      assert.match(error.message, words, what);
      assert.ok(!`${error.message} ${error.code} ${error.stack}`.includes("sk-or"), what);
      return true;
    });
  }
  assert.deepEqual([...server.problems, ...spent.problems, ...busy.problems, ...fine.problems], []);
});

test("the health check asks one free question", async (t) => {
  const server = await startOpenRouter({ key: keyInfo(20.5) });
  const uncapped = await startOpenRouter({ key: keyInfo(null) });
  t.after(() => Promise.all([server.close(), uncapped.close()]));
  assert.deepEqual(await createChainProvider(candidate, settings(server)).health(), {
    ok: true, detail: "The OpenRouter key works. $20.50 of its spending cap is left.",
  });
  assert.deepEqual(server.calls.map((c) => c.path), ["key"]);
  assert.equal((await createChainProvider(candidate, settings(uncapped)).health()).detail, "The OpenRouter key works. It has no spending cap.");
  const refusing = await createChainProvider(candidate, settings(server, { OPENROUTER_API_KEY: "sk-or-v1-wrong" })).health();
  assert.deepEqual([refusing.ok, refusing.detail], [false, "OpenRouter refused the key. Check OPENROUTER_API_KEY on the server."]);
  assert.equal((await createChainProvider(candidate, {}).health()).ok, false);
});

test("a refusal in mid-turn ends that turn with its kind, quotes nothing, and the next turn works", async (t) => {
  // The provider's own words can hold what the user said, so none of them may be passed on.
  const words = "Your input 'private words' was flagged";
  const cases: [string, Script, string, string, boolean][] = [
    // Not tried again, although it says when: the lab has to see every one of these.
    ["rate limit", { think: [refused(429, words, { error_type: "rate_limit_exceeded" }, { "Retry-After": "1" })] }, "rate_limit", "rate_limit_exceeded", false],
    ["no credit", { think: [refused(402, words, { limit_source: "openrouter_credits" })] }, "quota", "openrouter_credits", true],
    ["a spent cap comes as 403", { think: [refused(403, words, { limit_source: "openrouter_key_limit" })] }, "quota", "openrouter_key_limit", true],
    ["blocked words", { think: [refused(403, words, { error_type: "content_policy_violation" })] }, "refused", "content_policy_violation", false],
    ["no host that keeps nothing", { think: [refused(404, words)] }, "other", "404", false],
    ["host down", { hear: [refused(502, words)] }, "other", "502", false],
    ["an error with status 200", { hear: [(call) => call.json(200, { error: { code: 504, message: words } })] }, "timeout", "504", false],
    ["an error as the first line of the stream", { think: [(call) => {
      call.begin(200, { "Content-Type": "text/event-stream" });
      call.end(chunk({ content: "" }, "error", { error: { code: 429, message: words, metadata: { error_type: "rate_limit_exceeded" } } }));
    }] }, "rate_limit", "rate_limit_exceeded", false],
    ["blocked half-way", { think: [answered(["Well,"], { reason: "content_filter" })] }, "refused", "content_filter", false],
    ["a voice that fails", { think: [answered(["Hello there."])], speak: { "Hello there.": refused(503, words, { error_type: "provider_overloaded" }) } }, "other", "provider_overloaded", false],
    ["a voice that sends no sound", { think: [answered(["Hello there."])], speak: { "Hello there.": spoken({ sound: new Int16Array(0) }) } }, "protocol", "no_sound", false],
  ];
  for (const [what, script, kind, code, fatal] of cases) {
    await t.test(what, async (t) => {
      const { voice, log } = await open(t, {
        hear: [...(script.hear ?? [heard("Hello")]), heard("Again")],
        think: [...(script.think ?? []), answered(["Yes."])],
        ...(script.speak ? { speak: script.speak } : {}),
      });
      sayAndCommit(voice);
      await log.until("turn-end");
      const [[error]] = log.of("error") as [[ProviderError]];
      assert.deepEqual([error.kind, error.code, error.fatal], [kind, code, fatal]);
      assert.deepEqual(Object.keys(error).sort(), ["code", "fatal", "kind", "message"]);
      assert.doesNotMatch(error.message, /private|flagged/);
      assert.deepEqual(log.names().slice(-2), ["error", "turn-end"]);
      assert.deepEqual([log.of("error").length, log.of("turn-end").length], [1, 1]);
      sayAndCommit(voice);
      await log.until("turn-end", 2);
      assert.deepEqual(finals(log).at(-1), "Yes.");
    });
  }
});

test("a low balance only holds a turn up, and the turn is marked, because its delay says nothing about the models", async (t) => {
  const { server, voice, log } = await open(t, {
    hear: [unsettled, heard("Hello")],
    think: [unsettled, unsettled, answered(["Good morning, sir."])],
    speak: { "Good morning, sir.": inTurn(unsettled, spoken()) },
  });
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(log.of("error").map(([e]) => [e.kind, e.code, e.fatal]), [["rate_limit", "openrouter_in_flight_budget", false]]);
  assert.match(log.of("error")[0]![0].message, /Its delay does not count\.$/);
  assert.deepEqual(log.sound(), speechFor("Good morning, sir."));
  assert.deepEqual([server.of("hear").length, server.of("think").length, server.of("speak").length], [2, 3, 2]);
  assert.equal(log.of("usage").length, 3, "a request that is made again costs money once");
});

test("with a balance too low for two sentences at once, each follows as soon as the one before has arrived", async (t) => {
  // As OpenRouter really does it: a second request is refused until the first is complete.
  const alone = async (call: Exchange): Promise<void> => {
    if (server.of("speak").some((c) => c !== call && c.running)) return void unsettled(call);
    await spoken({ halfway: () => sleep(30) })(call);
  };
  const words = ["This one is first.", "This one is refused.", "This one waits.", "So does this."];
  const more = ["The next reply knows it.", "Nothing is refused."];
  const { server, voice, log } = await open(t, {
    think: [answered([words.join(" ")]), answered([more.join(" ")])],
    speak: Object.fromEntries([...words, ...more].map((w) => [w, alone])),
  });
  voice.sendText("Hello");
  await log.until("turn-end");
  assert.deepEqual(log.of("error"), [], "the user has heard the first one by then");
  assert.deepEqual(log.sound(), joined(...words.map((w) => speechFor(w))));
  assert.equal(server.of("speak").length, words.length + 1, "only one refusal: the others wait by themselves");
  assert.equal(log.of("usage").length, words.length + 1, "a request that is made again costs money once");

  voice.sendText("Hello?");
  await log.until("turn-end", 2);
  assert.equal(server.of("speak").length, words.length + 1 + more.length);
  assert.equal(server.mostSpeaking(), 2);
});

test("a turn is given up when the last requests are not paid for in time", async (t) => {
  const { voice, log } = await open(t, { think: [unsettled, unsettled, answered(["Yes."])] }, { settleMs: 5 });
  voice.sendText("Hello");
  await log.until("turn-end");
  assert.deepEqual(log.of("error").map(([e]) => [e.kind, e.code, e.fatal]), Array(2).fill(["rate_limit", "openrouter_in_flight_budget", false]));
  assert.match(log.of("error")[1]![0].message, /Wait a few seconds, or add credit/);
  assert.deepEqual(log.of("usage"), []);
  voice.sendText("Hello?");
  await log.until("turn-end", 2);
  assert.deepEqual(finals(log), ["Yes."]);
});

test("closing ends the wait for money", async (t) => {
  const { voice, log } = await open(t, { think: [answered(["This one never comes."])], speak: { "This one never comes.": unsettled } }, { settleMs: 60_000 });
  voice.sendText("Hello");
  await log.until("error");
  voice.cancelReply(0);
  assert.equal(log.of("turn-end").length, 1);
  const from = performance.now();
  await voice.close();
  assert.ok(performance.now() - from < 2000);
});

test("a request that was turned down is not counted as a cost", async (t) => {
  const { voice, log } = await open(t, { hear: [heard("Hello")], think: [refused(429, "Rate limit exceeded")] });
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(log.of("usage").map(([u]) => u.model), ["microsoft/mai-transcribe-2.5"]);
});

test("no action is run from an answer that was cut off", async (t) => {
  const call = toolCalls({ id: "call_1", name: "system_power", args: { mode: "shutdown" } });
  const cases: [string, Answer, string, string][] = [
    ["the connection breaks", answered([call, (c) => c.drop()]), "network", "UND_ERR_SOCKET"],
    ["the stream just ends", answered([call], { reason: null, usage: null, done: false }), "network", "cut_off"],
    ["the length limit", answered([call], { reason: "length" }), "other", "length"],
    ["a filter", answered([call], { reason: "content_filter" }), "refused", "content_filter"],
    ["an error", answered([call], { reason: "error" }), "other", "502"],
  ];
  for (const [what, answer, kind, code] of cases) {
    await t.test(what, async (t) => {
      const { voice, log } = await open(t, { think: [answer] });
      voice.sendText("Shut down.");
      await log.until("turn-end");
      assert.deepEqual(log.of("tool-call"), []);
      assert.deepEqual(log.of("error").map(([e]) => [e.kind, e.code]), [[kind, code]]);
      assert.ok(log.of("usage").length === 1, "what was written may be charged");
    });
  }
  await t.test("a stream that ends properly without a reason was not cut off", async (t) => {
    const { voice, log } = await open(t, { think: [answered([call], { reason: null, usage: null }), answered(["Done."])] });
    voice.sendText("Shut down.");
    await log.until("tool-call");
    voice.sendToolResult("call_1", done);
    await log.until("turn-end");
    assert.deepEqual(log.of("error"), []);
  });
});

test("a voice that breaks off ends the turn, after the sentence before it was heard to its end", async (t) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const { server, voice, log } = await open(t, {
    think: [answered(["This one is fine. This one breaks."]), answered(["Yes."])],
    speak: { "This one is fine.": spoken({ halfway: () => held }), "This one breaks.": spoken({ halfway: (c) => c.drop() }) },
  });
  voice.sendText("Hello");
  await server.arrived("speak", 2);
  await sleep(30);
  assert.deepEqual(log.of("error"), []);
  release();
  await log.until("turn-end");
  assert.equal(log.of("error")[0]![0].kind, "network");
  const [whole, part] = [speechFor("This one is fine."), speechFor("This one breaks.").slice(0, 2400)];
  assert.deepEqual(log.sound(), joined(whole, part).slice(0, log.sound().length));
  assert.ok(log.sound().length >= whole.length);
  voice.sendText("Again");
  await log.until("turn-end", 2);
  assert.match(talk(server.of("think")[1]!.body.messages)[1]![1]!, /^This one is fine\./);
});

test("the silence before a sentence is left out, but it is paid for", async (t) => {
  const quiet = (ms: number): Int16Array => new Int16Array(ms * 24);
  const [first, second] = ["Certainly, sir.", "Chrome is open."] as const;
  const { voice, log } = await open(t, {
    think: [answered([`${first} ${second}`]), answered(["Anything else?"])],
    speak: {
      // Longer than one piece of sound, which holds 100 ms, and with a faint click in it.
      [first]: spoken({ sound: joined(quiet(10), new Int16Array(20 * 24).fill(500), quiet(440), speechFor(first)) }),
      [second]: spoken({ sound: joined(quiet(470), speechFor(second), quiet(300)) }),
      "Anything else?": spoken({ sound: quiet(500) }),
    },
  });
  voice.sendText("Open Chrome.");
  await log.until("turn-end");
  // 40 ms stay, so that a soft first letter is not cut, and up to 10 more, because loudness is taken in
  // steps. A pause at the end belongs to the speech.
  const sound = log.sound();
  const lead = sound.findIndex((sample) => sample !== 0);
  assert.ok(lead >= 40 * 24 && lead <= 50 * 24, `${lead / 24} ms of silence are left`);
  const rest = sound.slice(lead + speechFor(first).length);
  const between = rest.findIndex((sample) => sample !== 0);
  assert.ok(between >= 40 * 24 && between <= 50 * 24, `${between / 24} ms of silence are left before the second`);
  assert.deepEqual(rest.slice(between), joined(speechFor(second), quiet(300)));
  const tokens = log.of("usage").map(([u]) => u.output.audio).filter((n) => n > 0);
  assert.deepEqual(tokens, [770, 1070].map((ms) => Math.ceil((ms / 1000) * 25)));

  voice.sendText("Thank you.");
  await log.until("turn-end", 2);
  assert.equal(log.of("error")[0]![0].code, "no_sound", "nothing but silence is no answer");
});

test("a silent provider ends the turn, wherever it falls silent", async (t) => {
  const keepAlive: Answer = async (call) => {
    call.begin(200, { "Content-Type": "text/event-stream" });
    // The connection is kept open, but the model says nothing.
    for (; call.running; await sleep(10)) await call.write(": OPENROUTER PROCESSING\n\n");
  };
  const cases: [string, Script][] = [
    ["hear", { hear: [silent] }],
    ["think", { hear: [heard("Hello")], think: [keepAlive] }],
    ["speak", { hear: [heard("Hello")], think: [answered(["Hello there."])], speak: { "Hello there.": spoken({ halfway: forever }) } }],
  ];
  await Promise.all(cases.map(([what, script]) =>
    t.test(what, async (t) => {
      const { voice, log } = await open(t, script, { silentMs: 300 });
      sayAndCommit(voice);
      await log.until("turn-end");
      assert.deepEqual(log.of("error").map(([e]) => [e.kind, e.code, e.fatal]), [["timeout", "silent", false]]);
      assert.deepEqual(log.names().slice(-2), ["error", "turn-end"]);
    }),
  ));
});

test("a slow action is not a silent provider", async (t) => {
  const { voice, log } = await open(t, {
    think: [answered(["One moment.", toolCalls({ id: "a", name: "pc_status", args: {} })]), answered(["All is well."])],
  }, { silentMs: 500 });
  voice.sendText("How is the PC?");
  await log.until("tool-call");
  await sleep(700);
  voice.sendToolResult("a", done);
  await log.until("turn-end");
  assert.deepEqual(log.of("error"), []);
});

test("a turn without words asks for nothing more", async (t) => {
  // The answer to silence in the documentation is " .".
  const { server, voice, log } = await open(t, { hear: [heard(" .")] });
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(log.names(), ["usage", "error", "turn-end"]);
  assert.equal(log.of("error")[0]![0].code, "nothing_heard");
  // A key that was only tapped is not even sent.
  speak(voice, 60);
  voice.commitUserTurn();
  await log.until("turn-end", 2);
  assert.deepEqual(server.calls.map((c) => c.path).filter((path) => path !== "key"), ["hear"]);
});

test("a sentence that is refused stops the turn, but the answer that was still being written is charged", async (t) => {
  const { voice, log } = await open(t, { think: [answered(["Hello there. And", forever])], speak: { "Hello there.": refused(429, "busy") } });
  voice.sendText("Hello");
  await log.until("turn-end");
  assert.deepEqual(log.of("usage").map(([u]) => [u.model, u.estimated]), [["deepseek/deepseek-v4.1-flash", true]]);
  assert.equal(log.of("audio").length, 0);
});

// -- Closing ------------------------------------------------------------------------------------

test("after closing nothing is emitted and every request is dropped", async (t) => {
  const { server, voice, log } = await open(t, { think: [answered(["One moment, please. And", forever])], speak: { "One moment, please.": spoken({ halfway: forever }) } });
  voice.sendText("Hello");
  await log.until("audio");
  const before = log.events.length;
  await voice.close();
  voice.sendAudio(new Uint8Array(640));
  voice.commitUserTurn();
  voice.sendText("Hello?");
  voice.cancelReply(10);
  await voice.close();
  await allRequestsOver(server);
  await sleep(20);
  assert.equal(log.events.length, before);
  assert.deepEqual(server.calls.filter((c) => c.dropped).map((c) => c.path).sort(), ["speak", "think"]);
});

test("closing in mid-reply leaves no timer or socket that keeps the program alive", async () => {
  const at = (path: string): string => new URL(path, import.meta.url).href;
  // A program of its own, because only a process that ends by itself proves it.
  const program = `
    const { startOpenRouter, answered, spoken, KEY } = await import("${at("./standins/openrouter-server.ts")}");
    const { createChainProvider } = await import("${at("../src/providers/chain.ts")}");
    const { loadCandidates } = await import("${at("../src/config.ts")}");
    const forever = () => new Promise(() => {});
    const server = await startOpenRouter({ think: [answered(["One moment, please. And", forever])], speak: { "One moment, please.": spoken({ halfway: forever }) } });
    const provider = createChainProvider(loadCandidates().find((c) => c.id === "backup-chain"), { OPENROUTER_API_KEY: KEY, OPENROUTER_BASE_URL: server.url });
    const voice = await provider.connect(${JSON.stringify({ ...session, tools: tools.slice(0, 1) })});
    const sound = new Promise((resolve) => voice.on("audio", resolve));
    voice.sendText("Hello");
    await sound;
    await voice.close();
    await server.close();
    console.log("closed");
  `;
  // Without --test in its arguments the program does not take part in this test run.
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", program], { timeout: 15_000, env: { PATH: process.env.PATH } });
  assert.equal(stdout.trim(), "closed");
});

// -- Settings -----------------------------------------------------------------------------------

test("LAB_HEAR picks another speech-to-text entry by its place in the list", async (t) => {
  const asked = async (env: Env): Promise<unknown[]> => {
    const { server, voice, log } = await open(t, { hear: [heard("Hello")], think: [answered(["Yes."])] }, { env });
    sayAndCommit(voice);
    await log.until("turn-end");
    const { model, language, provider } = server.of("hear")[0]!.body;
    assert.equal(log.of("usage")[0]![0].model, model);
    return [model, language, provider.only];
  };
  assert.deepEqual(await asked({}), ["microsoft/mai-transcribe-2.5", undefined, undefined]);
  assert.deepEqual(await asked({ LAB_HEAR: "2" }), ["openai/whisper-large-v3-turbo", "hi", ["groq"]]);
  assert.deepEqual(await asked({ LAB_HEAR: "4" }), ["elevenlabs/scribe-v3", undefined, undefined]);
});

test("the voice id chooses the speech model, its style and how it is paid for", async (t) => {
  const spokenBy = async (id: string, rate: number | null): Promise<[Record<string, unknown>, ProviderUsage]> => {
    const { server, voice, log } = await open(t, { think: [answered(["Chrome is open."])], speak: { "Chrome is open.": spoken({ rate }) } }, { voice: id });
    voice.sendText("Open Chrome.");
    await log.until("turn-end");
    assert.deepEqual(log.sound(), speechFor("Chrome is open."));
    return [server.of("speak")[0]!.body, log.of("usage").at(-1)![0]];
  };
  const [charon] = await spokenBy("gemini:Charon", 24_000);
  assert.match(String(charon.instructions), /butler/);
  const [sulafat] = await spokenBy("gemini:Sulafat", 24_000);
  assert.match(String(sulafat.instructions), /woman/);
  // Kokoro takes no directions, is paid for by the letter, and may not say its sample rate.
  const [george, usage] = await spokenBy("kokoro:bm_george~hm_omega", null);
  assert.deepEqual([george.model, george.voice, "instructions" in george], ["hexgrad/kokoro-82m", "bm_george", false]);
  assert.deepEqual([usage.characters, usage.output.audio, usage.estimated], [15, 0, true]);
  assert.ok(priced(usage) > 0);
});

test("a voice from HeyGen is paid for by the letter, may be kept by its host, and reads Hindi in its own script", async (t) => {
  const words = "Chrome is open.";
  const { server, voice, log } = await open(t, { think: [answered([words])], speak: { [words]: spoken({ rate: 44_100, sound: speechFor(words, 44_100) }) } }, { voice: "heygen:tabitha" });
  voice.sendText("Open Chrome.");
  await log.until("turn-end");
  const { model, voice: name, provider, ...rest } = server.of("speak")[0]!.body;
  // Its host may keep what it is sent, so asking for one that does not would find none.
  assert.deepEqual([model, name, provider], ["heygen/heygen-voice-1-turbo", "tabitha", { data_collection: "deny", options: { heygen: { language: "en" } } }]);
  assert.deepEqual(Object.keys(rest), ["input", "response_format"]);
  assert.equal(log.sound().length, speechFor(words).length, "44.1 kHz becomes 24 kHz");
  assert.match(server.of("think")[0]!.body.messages[0].content, /Write every Hindi word in Devanagari/);
  const [usage] = log.of("usage").at(-1)!;
  assert.deepEqual([usage.characters, priced(usage)], [15, (15 * 4) / 1e6]);
});

test("one Kokoro voice for both languages: a second one, too faint to hear, lends it the rules of Hindi", async (t) => {
  const { server, voice, log } = await open(t, {
    hear: [heard("How is the weather?"), heard("क्रोम खोल दो")], think: [answered(["Very well."]), answered(["Chrome खोल दिया है।"])],
  }, { voice: "kokoro:bm_george~hm_omega" });
  sayAndCommit(voice);
  await log.until("turn-end");
  sayAndCommit(voice);
  await log.until("turn-end", 2);
  const secret = { data_collection: "deny", zdr: true };
  assert.deepEqual(server.of("speak").map((c) => [c.body.voice, c.body.provider]), [
    ["bm_george", { ...secret, only: ["deepinfra"] }], ["hm_omega(1)+bm_george(9)", { ...secret, only: ["together"] }],
  ]);
  assert.match(server.of("think")[0]!.body.messages[0].content, /Write every Hindi word in Devanagari/);
  // The host that blends costs four times as much.
  const paid = log.of("usage").map(([u]) => u).filter((u) => u.characters);
  assert.deepEqual(paid.map((u) => [u.model, priced(u) / u.characters!]), [
    ["hexgrad/kokoro-82m", 0.99 / 1e6], ["hexgrad/kokoro-82m@together", 4 / 1e6],
  ]);
});

test("the rules of Hindi hold for the whole answer to Hindi, and otherwise from the first Hindi sentence on", async (t) => {
  const { server, voice, log } = await open(t, {
    hear: [heard("क्रोम खोल दो"), heard("How is the weather?")],
    think: [answered(["Certainly, sir. Chrome खोल दिया है।"]), answered(["Very well. कल ठंड रहेगी। Take a coat."])],
  }, { voice: "kokoro:bm_george~hm_omega" });
  sayAndCommit(voice);
  await log.until("turn-end");
  sayAndCommit(voice);
  await log.until("turn-end", 2);
  const inHindi = "hm_omega(1)+bm_george(9)";
  assert.deepEqual(server.of("speak").map((c) => [c.body.input, c.body.voice]), [
    ["Certainly, sir.", inHindi], ["Chrome खोल दिया है।", inHindi],
    ["Very well.", "bm_george"], ["कल ठंड रहेगी।", inHindi], ["Take a coat.", inHindi],
  ]);
  assert.match(server.of("think")[0]!.body.messages[0].content, /Write every Hindi word in Devanagari/);
});

test("Google's voice reads Hindi in Roman letters well, so it gets no rule about the script", async (t) => {
  const { server, voice, log } = await open(t, { think: [answered(["Hello."])] });
  voice.sendText("Hello");
  await log.until("turn-end");
  assert.doesNotMatch(server.of("think")[0]!.body.messages[0].content, /Write every Hindi word/);
});

test("a model that thinks gets its thoughts back unchanged, and may say stop although it called a tool", async (t) => {
  const thinker = structuredClone(candidate);
  thinker.options.think = { model: "google/gemini-3.8-flash", reasoning_effort: "low" };
  const secret = { type: "reasoning.encrypted", data: "encrypted_thoughtsig_data" };
  const { server, voice, log } = await open(t, {
    think: [
      answered([
        // Pieces of plain thought without a signature are refused by Google, so they stay out.
        { reasoning_details: [{ type: "reasoning.text", text: "Let me ", format: "google-gemini-v1" }] },
        { reasoning_details: [{ type: "reasoning.text", text: "see.", format: "google-gemini-v1" }, secret] },
        toolCalls({ id: "call_gemini3_123", name: "app_open", args: { name: "Chrome" } }),
      ], { reason: "stop" }),
      answered(["Done."]),
    ],
  }, { candidate: thinker });
  voice.sendText("Open Chrome.");
  await log.until("tool-call");
  voice.sendToolResult("call_gemini3_123", done);
  await log.until("turn-end");
  assert.equal(server.of("think")[0]!.body.reasoning.effort, "low");
  const [, , reply] = server.of("think")[1]!.body.messages as Message[];
  assert.deepEqual([reply!.content, reply!.reasoning_details], [null, [secret]]);
});

test("odd tool calls: no id, the same id again, whole arguments twice, and arguments that are not JSON", async (t) => {
  const { server, voice, log } = await open(t, {
    think: [
      answered([
        { tool_calls: [{ index: 0, id: "same", type: "function", function: { name: "app_open", arguments: '{"name":"Word"}' } }] },
        { tool_calls: [{ index: 0, function: { arguments: '{"name":"Word"}' } }] },
        // The same number with another id is another call.
        { tool_calls: [{ index: 0, id: "other", type: "function", function: { name: "app_close", arguments: '{"name":' } }] },
        { tool_calls: [{ index: 0, function: { arguments: '"Excel"}' } }] },
        { tool_calls: [{ index: 1, id: "same", type: "function", function: { name: "system_volume", arguments: "thirty" } }] },
        { tool_calls: [{ index: 2, id: "", type: "function", function: { name: "pc_status", arguments: "" } }] },
      ]),
      answered(["Done."]),
    ],
  });
  voice.on("tool-call", (call: ToolCall) => voice.sendToolResult(call.callId, done));
  voice.sendText("Do four things.");
  await log.until("turn-end");
  const calls = log.of("tool-call").map(([c]) => c);
  assert.deepEqual(calls.map((c) => [c.name, c.arguments, c.invalidArguments]), [
    ["app_open", { name: "Word" }, undefined], ["app_close", { name: "Excel" }, undefined], ["system_volume", {}, "thirty"], ["pc_status", {}, undefined],
  ]);
  assert.equal(new Set(calls.map((c) => c.callId).filter(Boolean)).size, 4);
  // The stand-in has checked that every call sent back has its own id, its own result and valid JSON.
  assert.equal(server.of("think").length, 2);
});

// -- The small parts ----------------------------------------------------------------------------

test("sentences end where a listener would hear an end", () => {
  const cases: [string, string[]][] = [
    ["Certainly, sir. Chrome is open.", ["Certainly, sir.", "Chrome is open."]],
    ["That costs Rs. 500. Shall I buy it?", ["That costs Rs. 500.", "Shall I buy it?"]],
    ["It is version 3.5 now! Good.", ["It is version 3.5 now!", "Good."]],
    ["I found budget.xlsx in Downloads. Shall I open budget.xlsx? It is new.", ["I found budget.xlsx in Downloads.", "Shall I open budget.xlsx?", "It is new."]],
    ["The file is budget.xlsx. Open it?", ["The file is budget.xlsx.", "Open it?"]],
    ["Chrome khul gaya hai। Volume tees par hai।", ["Chrome khul gaya hai।", "Volume tees par hai।"]],
    ["हो गया। क्रोम खुला है। और कुछ?", ["हो गया।", "क्रोम खुला है।", "और कुछ?"]],
    ["कीमत रु. 500 है. ठीक है?", ["कीमत रु. 500 है.", "ठीक है?"]],
    ["Your meeting with Dr. Mehta is at 4 p.m. on Dec. 25. Shall I remind you?", ["Your meeting with Dr. Mehta is at 4 p.m. on Dec. 25.", "Shall I remind you?"]],
    ["J. K. Rowling wrote it. Really?!", ["J. K. Rowling wrote it.", "Really?!"]],
    ["He said \"stop.\" Then he left.", ["He said \"stop.\"", "Then he left."]],
    ["**Done.** Chrome is open.", ["**Done.**", "Chrome is open."]],
    ["Hmm... let me look. Found it…", ["Hmm... let me look.", "Found it…"]],
    ["Your files:\n- a.txt\n- b.txt", ["Your files:\n", "- a.txt\n", "- b.txt"]],
    ["1. Open it. 2. Close it.", ["1. Open it.", "2. Close it."]],
    ["No sign at the end", ["No sign at the end"]],
    ["...", []],
  ];
  const tidy = (list: string[]): string[] => list.map((s) => s.trim());
  for (const [text, want] of cases) {
    assert.deepEqual(tidy(cutSentences(text, true).sentences), tidy(want), text);
    // The same when it arrives letter by letter, as the worst case of a stream.
    const got: string[] = [];
    let rest = "";
    for (const letter of text) {
      const cut = cutSentences(rest + letter, false);
      got.push(...cut.sentences);
      rest = cut.rest;
    }
    got.push(...cutSentences(rest, true).sentences);
    assert.deepEqual(tidy(got), tidy(want), `in pieces: ${text}`);
  }
});

test("what is spoken holds no markdown and no emoji, and names stay whole", () => {
  const cases: [string, string][] = [
    ["**Done.** `Chrome` is _open_.", "Done. Chrome is open."],
    ["## Your files", "Your files"],
    ["- my_budget_2026.xlsx", "my_budget_2026.xlsx"],
    ["* first of them", "first of them"],
    ["See [the report](https://example.com/a_b).", "See the report."],
    ["Ho gaya 👍🏽 sir 😀!", "Ho gaya sir !"],
    ["It is -5 degrees, 30% humid.", "It is -5 degrees, 30% humid."],
    ["क्‍या मैं खोलूँ?", "क्‍या मैं खोलूँ?"],
    ["👨‍👩‍👧", ""],
  ];
  for (const [text, want] of cases) assert.equal(forSpeech(text), want);
});

test("stream lines survive any cut, also inside a letter, and an unfinished last line is dropped", async () => {
  const bytes = new TextEncoder().encode(': OPENROUTER PROCESSING\n\ndata: {"a":"खुला"}\r\n\r\ndata: [DONE]\n\ndata: {"cut');
  for (const size of [1, 2, 7, bytes.length]) {
    const pieces = (async function* (): AsyncGenerator<Uint8Array> {
      for (let at = 0; at < bytes.length; at += size) yield bytes.slice(at, at + size);
    })();
    const lines: string[] = [];
    for await (const line of dataLines(pieces)) lines.push(line);
    assert.deepEqual(lines, ['{"a":"खुला"}', "[DONE]"], `pieces of ${size}`);
  }
});

test("sound survives odd pieces, and another sample rate becomes 24 kHz without a seam", () => {
  const read = (type: string, samples: Int16Array, size: number): Int16Array => {
    const next = soundReader(type);
    const bytes = toBytes(samples);
    const out: Uint8Array[] = [];
    for (let at = 0; at < bytes.length; at += size) out.push(next(bytes.slice(at, at + size)));
    out.push(next(null));
    for (const piece of out) assert.equal(piece.length % 2, 0);
    return toSamples(new Uint8Array(Buffer.concat(out)));
  };
  const words = speechFor("Any words at all.");
  for (const size of [1, 3, 777, 100_000]) assert.deepEqual(read("audio/pcm;rate=24000;channels=1", words, size), words);

  for (const rate of [16_000, 22_050, 44_100, 48_000]) {
    const tone = Int16Array.from({ length: rate }, (_, i) => Math.round(12_000 * Math.sin((2 * Math.PI * 440 * i) / rate)));
    const got = read(`audio/pcm; rate=${rate}`, tone, 4801);
    const want = resample(tone, rate, 24_000);
    assert.ok(Math.abs(got.length - 24_000) <= 1, `${rate}: ${got.length} samples`);
    // The very ends differ, because the whole clip has nothing before and after it.
    const worst = Math.max(...got.slice(200, -200).map((v, i) => Math.abs(v - want[i + 200]!)));
    assert.ok(worst <= 1, `${rate}: off by ${worst}`);
  }
  for (const type of ["audio/mpeg", "audio/pcm;rate=24000;channels=2", null]) {
    assert.throws(() => soundReader(type), /kind of sound the lab cannot play/);
  }
});

test("every voice in the list is one that its service knows and that has a price, in English and in Hindi", async (t) => {
  for (const { id } of candidate.voices) {
    const { voice, log } = await open(t, { think: [answered(["Very well. कल ठंड रहेगी।"])] }, { voice: id });
    voice.sendText("Hello");
    await log.until("turn-end");
    assert.deepEqual(log.of("error"), [], id);
    assert.ok(log.of("usage").every(([u]) => priced(u) > 0), id);
  }
});

// -- Ready-made first words, and the sentence that waits for its action -----------------------------

/** The phrases a conversation has spoken beforehand, as they are asked for: without the full stop, and three times each. */
const bare = (phrase: string): string => phrase.replace(/[,.।]+$/, "");
const phrases = (address: string): string[] =>
  [...new Set(Object.values(addressed(firstWords, address)).flatMap((kinds) => Object.values(kinds).flat()))].flatMap((phrase) => [bare(phrase), bare(phrase), bare(phrase)]);
const readySound = (phrase: string): Int16Array => speechFor(bare(phrase));
const withFirstWords = { candidate: whole, voice: "heygen:tabitha", address: "sir" };
async function openWhole(t: TestContext, script: Script, more: Parameters<typeof open>[2] = {}): Promise<Awaited<ReturnType<typeof open>>> {
  const opened = await open(t, script, { ...withFirstWords, ...more });
  const { server } = opened;
  await until("the first words are ready", () => server.of("speak").filter((c) => c.ended).length === phrases("sir").length);
  await sleep(20);
  return opened;
}
const later = (server: OpenRouterStandIn): string[] => server.of("speak").map((c) => c.body.input as string).slice(phrases("sir").length);
const note = (server: OpenRouterStandIn, request: number): string => /\(Language: .*\)$/.exec(server.of("think")[request]!.body.messages.findLast((m: Message) => m.role === "user").content)![0];
const doneCall = (id: string, text: string): { id: string; name: string; args: object } => ({ id, name: "say_when_done", args: { text } });

test("the first words are heard before the model has written anything, and the answer goes on from there", async (t) => {
  let sound = 0;
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Chrome खोल दो।"), heard("What is a crore?")],
    think: [
      answered([() => until("the first words are heard", () => sound > 0), "जी sir, Chrome", " खुल गया, sir।"]),
      answered(["A hundred lakh, sir."]),
    ],
  });
  voice.on("audio", () => sound++);
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.equal(note(server, 0), '(Language: Hindi or Hinglish. Already said: "जी, sir।")');
  // Neither the words nor the form of address come twice.
  assert.deepEqual(later(server), ["Chrome खुल गया।"]);
  assert.deepEqual(finals(log), ["जी, sir। Chrome खुल गया।"]);
  const ready = readySound("जी, sir।").length;
  assert.deepEqual(log.of("first-words"), [[ready / 24]]);
  assert.equal(log.sound().length, ready + speechFor("Chrome खुल गया।").length);
  assert.deepEqual(log.names().filter((name) => name !== "usage").slice(0, 4), ["user-transcript", "assistant-transcript", "first-words", "audio"]);

  sayAndCommit(voice);
  await log.until("turn-end", 2);
  assert.equal(note(server, 1), '(Language: English. Already said: "One moment, sir.")');
  // The model sees them in the note and not as something it wrote.
  assert.deepEqual(talk(server.of("think")[1]!.body.messages).map(([, words]) => words?.split("\n")[0]), ["Chrome खोल दो।", "Chrome खुल गया।", "What is a crore?"]);
  assert.deepEqual(finals(log)[1], "One moment, sir. A hundred lakh.");
});

test("the phrases take turns, and are spoken once for all conversations with a voice", async (t) => {
  const script = (): Script => ({ hear: [heard("What time is it?"), heard("Which day is it?")], think: [answered(["It is noon."]), answered(["It is Friday."])] });
  const ready = new Map<string, Promise<Uint8Array | null>>();
  const { server, voice, log } = await openWhole(t, script(), { ready });
  for (const turn of [1, 2]) {
    sayAndCommit(voice);
    await log.until("turn-end", turn);
  }
  assert.deepEqual(finals(log), ["One moment, sir. It is noon.", "Just a moment, sir. It is Friday."]);
  assert.deepEqual(server.of("speak").slice(0, phrases("sir").length).map((c) => c.body.input).sort(), phrases("sir").sort());

  const again = await open(t, script(), { ...withFirstWords, ready });
  await sleep(20);
  assert.equal(again.server.of("speak").length, 0);
  sayAndCommit(again.voice);
  await again.log.until("turn-end");
  assert.deepEqual(finals(again.log), ["One moment, sir. It is noon."]);
});

test("of three takes the shortest is played, because the voice says short words twice now and then", async (t) => {
  const twice = joined(speechFor("Yes, sir"), speechFor("Yes, sir"));
  const { server, voice, log } = await open(t, {
    hear: [heard("Open Chrome.")], think: [answered(["It is open."])],
    speak: { "Yes, sir": inTurn(spoken({ sound: twice }), refused(500, "Internal Server Error"), spoken()) },
  }, withFirstWords);
  await until("the first words are ready", () => server.of("speak").filter((c) => c.ended).length === phrases("sir").length);
  await sleep(20);
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.equal(log.sound().length, speechFor("Yes, sir").length + speechFor("It is open.").length);
});

test("without the first words the answer simply begins later: after a short goodbye, for typed words, and when they could not be spoken", async (t) => {
  const { server, voice, log } = await openWhole(t, { hear: [heard("Never mind.")], think: [answered(["Very well, sir."]), answered(["It is open, sir."])] });
  sayAndCommit(voice);
  await log.until("turn-end");
  voice.sendText("Open Chrome.");
  await log.until("turn-end", 2);
  assert.deepEqual(finals(log), ["Very well, sir.", "It is open, sir."]);
  assert.deepEqual(log.of("first-words"), []);
  assert.equal(note(server, 0), "(Language: English)");

  const broken = refused(500, "Internal Server Error");
  const other = await open(t, { hear: [heard("Open Chrome.")], think: [answered(["It is open, sir."])], speak: Object.fromEntries(phrases("sir").map((p) => [p, broken])) }, withFirstWords);
  await until("all have failed", () => other.server.of("speak").filter((c) => c.ended).length === phrases("sir").length);
  await sleep(20);
  sayAndCommit(other.voice);
  await other.log.until("turn-end");
  assert.deepEqual(finals(other.log), ["It is open, sir."]);
  assert.deepEqual(other.log.of("error"), []);
});

test("an interruption in the middle of the first words leaves nothing behind but them", async (t) => {
  const { server, voice, log } = await openWhole(t, { hear: [heard("Open Chrome."), heard("Open Word.")], think: [silent, answered(["It is open."])] });
  sayAndCommit(voice);
  await log.until("audio");
  voice.cancelReply(5000);
  await log.until("turn-end");
  assert.deepEqual(finals(log), ["Yes, sir."]);
  sayAndCommit(voice);
  await log.until("turn-end", 2);
  assert.deepEqual(talk(server.of("think")[1]!.body.messages).map(([role]) => role), ["user", "user"]);
});

test("a search is announced with ready-made words at once, and what the model writes beside it is left out", async (t) => {
  const calls = toolCalls({ id: "call_1", name: "files_find", args: { query: "bill" } });
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Find the bill.")],
    think: [answered(["I'll look for it.", calls]), answered(["I found one.", " It is", " from May. Shall I", " open it?"])],
  });
  sayAndCommit(voice);
  await log.until("tool-call");
  // Heard while the search still runs.
  await until("the second phrase is heard", () => log.of("first-words").length === 2);
  assert.equal(log.sound().length, readySound("Yes, sir.").length + readySound("I'm checking now.").length);
  voice.sendToolResult("call_1", done);
  await log.until("turn-end");
  assert.deepEqual(finals(log), ["Yes, sir. I'm checking now. I found one. It is from May. Shall I open it?"]);
  assert.deepEqual(later(server), ["I found one.", "It is from May.", "Shall I open it?"]);
  // The model must not take it for something the user has heard.
  assert.equal(server.of("think")[1]!.body.messages.findLast((m: Message) => m.role === "assistant").content, null);
});

test("the sentence that goes with an action is spoken meanwhile, heard once the action has worked, and saves a question to the model", async (t) => {
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Chrome खोल दो।"), heard("Thanks.")],
    think: [answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Chrome" } }, doneCall("call_2", "जी, Chrome खुल गया, sir।"))]), answered(["Always."])],
  });
  sayAndCommit(voice);
  await log.until("tool-call");
  // Nobody outside the chain sees the second call.
  assert.deepEqual(log.of("tool-call"), [[{ callId: "call_1", name: "app_open", arguments: { name: "Chrome" } }]]);
  await until("the sentence is spoken", () => later(server).length === 1 && server.of("speak").at(-1)!.ended);
  await sleep(20);
  const ready = readySound("जी, sir।").length;
  assert.equal(log.sound().length, ready, "nothing of it is heard before the action has worked");
  voice.sendToolResult("call_1", done);
  await log.until("turn-end");
  assert.equal(log.sound().length, ready + speechFor("Chrome खुल गया।").length);
  assert.deepEqual(finals(log), ["जी, sir। Chrome खुल गया।"]);
  assert.equal(server.of("think").length, 1);

  sayAndCommit(voice);
  await log.until("turn-end", 2);
  const { messages } = server.of("think")[1]!.body as { messages: Message[] };
  assert.deepEqual(messages.slice(2).map((m) => [m.role, m.role === "tool" ? JSON.parse(m.content!).summary : m.role === "user" ? null : m.content]), [
    ["assistant", null], ["tool", "Chrome is open."], ["tool", "It was said."], ["assistant", "Chrome खुल गया।"], ["user", null],
  ]);
});

test("the sentence is never heard when an action has failed, when there is a result to answer from, or when nothing was done", async (t) => {
  const failed: ToolResult = { ok: false, code: "not_found", summary: "There is no such app.", data: {}, undo_id: null };
  const reasons = (server: OpenRouterStandIn, request: number): string => JSON.parse(server.of("think")[request]!.body.messages.at(-1).content).summary;

  const one = await openWhole(t, {
    hear: [heard("Open Photoshop.")],
    think: [answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Photoshop" } }, doneCall("call_2", "Photoshop is open."))]), answered(["It is not on this PC."])],
  });
  sayAndCommit(one.voice);
  await one.log.until("tool-call");
  one.voice.sendToolResult("call_1", failed);
  await one.log.until("turn-end");
  assert.deepEqual(finals(one.log), ["Yes, sir. It is not on this PC."]);
  assert.match(reasons(one.server, 1), /^Not said, because an action has not worked/);
  assert.equal(one.log.sound().length, readySound("Yes, sir.").length + speechFor("It is not on this PC.").length);

  const two = await openWhole(t, {
    hear: [heard("Find the bill.")],
    think: [answered([toolCalls({ id: "call_1", name: "files_find", args: { query: "bill" } }, doneCall("call_2", "I found it."))]), answered(["There are two."])],
  });
  sayAndCommit(two.voice);
  await two.log.until("tool-call");
  two.voice.sendToolResult("call_1", done);
  await two.log.until("turn-end");
  assert.deepEqual(finals(two.log), ["Yes, sir. I'm checking now. There are two."]);
  assert.match(reasons(two.server, 1), /^Not said, because there is a result/);

  // Twice the model claims something and does nothing. Then it may not call anything any more.
  const three = await openWhole(t, {
    hear: [heard("Volume कम करो।")],
    think: [answered([toolCalls(doneCall("call_1", "Volume कम है।"))]), answered([toolCalls(doneCall("call_2", "Volume कम है।"))]), answered(["Volume मैं नहीं बदल सका।"])],
  });
  sayAndCommit(three.voice);
  await three.log.until("turn-end");
  assert.deepEqual(finals(three.log), ["जी, sir। Volume मैं नहीं बदल सका।"]);
  assert.match(reasons(three.server, 1), /^Not said, because nothing was done/);
  assert.deepEqual(three.server.of("think").map((c) => c.body.tool_choice), [undefined, undefined, "none"]);
  assert.deepEqual(three.log.of("tool-call"), []);
});

test("reminders that are read out are never announced as done, and what is copied is not looked up", async (t) => {
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Read my reminders."), heard("Remind me at five."), heard("Copy this.")],
    think: [
      answered([toolCalls({ id: "call_1", name: "reminders", args: { op: "list" } }, doneCall("call_2", "Those are your reminders."))]), answered(["Call the bank at four."]),
      answered([toolCalls({ id: "call_3", name: "reminders", args: { op: "create", text: "Tea", when: "17:00" } }, doneCall("call_4", "It is set for five."))]),
      answered([toolCalls({ id: "call_5", name: "clipboard", args: { op: "write", text: "this" } })]), answered(["It is copied."]),
    ],
  });
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, done));
  for (const turn of [1, 2, 3]) {
    sayAndCommit(voice);
    await log.until("turn-end", turn);
  }
  assert.deepEqual(finals(log), ["Yes, sir. Call the bank at four.", "Yes, sir. It is set for five.", "Yes, sir. It is copied."]);
  assert.equal(server.of("think").length, 5);
});

test("the sentence may also come alone after actions that have worked, but not after one that has failed", async (t) => {
  const failed: ToolResult = { ok: false, code: "not_found", summary: "There is no such app.", data: {}, undo_id: null };
  const call = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "app_open", args: { name: "Word" } });
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Open Word."), heard("Open Word.")],
    think: [
      answered([call("call_1")]), answered([toolCalls(doneCall("call_2", "Word is open."))]),
      answered([call("call_3")]), answered([toolCalls(doneCall("call_4", "Word is open."))]), answered([toolCalls(doneCall("call_5", "Word is open."))]),
      answered(["Word is not on this PC."]),
    ],
  });
  let result = done;
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, result));
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(finals(log), ["Yes, sir. Word is open."]);
  assert.equal(server.of("think").length, 2);

  result = failed;
  sayAndCommit(voice);
  await log.until("turn-end", 2);
  assert.deepEqual(finals(log)[1], "Yes, sir. Word is not on this PC.");
  assert.match(JSON.parse(server.of("think")[4]!.body.messages.at(-1).content).summary, /^Not said, because an action has not worked/);
  // It must not go on like this for ever.
  assert.deepEqual(server.of("think").map((c) => c.body.tool_choice).slice(2), [undefined, undefined, undefined, "none"]);
});

test("a sentence that only says the first words again completes the turn, and every call gets a true answer", async (t) => {
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Lock the PC."), heard("Lock the PC."), heard("Goodbye.")],
    think: [
      answered([toolCalls({ id: "call_1", name: "system_lock", args: {} }, doneCall("call_2", "Very good, sir."))]),
      answered([toolCalls({ id: "call_4", name: "system_lock", args: {} }, { id: "call_5", name: "say_when_done", args: {} })]), answered(["It is locked."]),
      answered(["Goodbye, sir."]),
    ],
  });
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, done));
  for (const turn of [1, 2, 3]) {
    sayAndCommit(voice);
    await log.until("turn-end", turn);
  }
  assert.deepEqual(finals(log), ["Yes, sir.", "Yes, sir. It is locked.", "Goodbye, sir."]);
  const summaries = (server.of("think").at(-1)!.body.messages as Message[]).filter((m) => m.role === "tool").map((m) => JSON.parse(m.content!).summary);
  assert.deepEqual(summaries, ["Chrome is open.", "It was said.", "Chrome is open.", "Not said, because the sentence was missing."]);
});

test("two sentences in one reply are both heard, and so is an answer that was written beside the action", async (t) => {
  const app = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "app_open", args: { name: "Calculator" } }, doneCall(`${id}_done`, "The calculator is open."));
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Open Spotify and set the volume to 40."), heard("What is 18 percent of 2500? And open the calculator."), heard("Open the calculator.")],
    think: [
      answered([toolCalls(
        { id: "call_1", name: "app_open", args: { name: "Spotify" } }, doneCall("call_2", "Spotify is open."),
        { id: "call_3", name: "system_volume", args: { level: 40 } }, doneCall("call_4", "The volume is at forty, sir."),
      )]),
      answered(["450, sir.", app("call_5")]), answered(["Certainly, I'll open it.", app("call_6")]),
    ],
  });
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, done));
  for (const turn of [1, 2, 3]) {
    sayAndCommit(voice);
    await log.until("turn-end", turn);
  }
  assert.deepEqual(finals(log), ["Yes, sir. Spotify is open. The volume is at forty.", "One moment, sir. 450. The calculator is open.", "Yes, sir. The calculator is open."]);
  assert.equal(server.of("think").length, 3);
});

test("after nothing but a search only a question is heard, and never the claim that something was done", async (t) => {
  const search = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "files_find", args: { query: "bill" } });
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Find the bill and open it."), heard("Open the bill."), heard("Where is the bill?"), heard("Tell me if the bill is there.")],
    think: [
      answered([search("call_1")]), answered([toolCalls(doneCall("call_2", "The bill is open."))]), answered(["I found it."]),
      answered([search("call_3")]), answered([toolCalls(doneCall("call_4", "There are two. Which one shall I open?"))]),
      // Words and a sentence that says them again.
      answered([search("call_5")]), answered(["It is on the desktop.", " Shall", " I open it?", toolCalls(doneCall("call_6", "It is on the desktop."))]),
      answered([search("call_7")]), answered(["Yes, sir."]),
    ],
  });
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, done));
  for (const turn of [1, 2, 3, 4]) {
    sayAndCommit(voice);
    await log.until("turn-end", turn);
  }
  assert.deepEqual(finals(log), [
    "Yes, sir. I'm checking now. I found it.", "Yes, sir. I'm checking now. There are two. Which one shall I open?", "One moment, sir. I'm checking now. It is on the desktop. Shall I open it?",
    "Yes, sir. I'm checking now. Yes.",
  ]);
  assert.equal(server.of("think").length, 9);
});

test("what is written beside a call is heard only when it is an answer, and never before the search it is about", async (t) => {
  const search = (id: string): ReturnType<typeof toolCalls> => toolCalls({ id, name: "files_find", args: { query: "notes" } });
  const { server, voice, log } = await openWhole(t, {
    hear: [
      heard("Read my notes."), heard("Open the report."), heard("Open the report."), heard("Open the report."), heard("Set a timer and order a pizza."), heard("What is a crore?"),
      heard("Delete the old folder."),
    ],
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
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, done));
  for (const turn of [1, 2, 3, 4, 5, 6, 7]) {
    sayAndCommit(voice);
    await log.until("turn-end", turn);
  }
  assert.deepEqual(finals(log), [
    "Yes, sir. I'm checking now. Three things were decided.", "Yes, sir. I'm checking now. There are two, from May and June. Which one shall I open?",
    "Yes, sir. I'm checking now. There are two. Which one shall I open?", "Yes, sir. I'm checking now. There is none.",
    "One moment, sir. I can't order food. The timer is set.", "Just a moment, sir. A hundred lakh. That is ten million.",
    "One moment, sir. I'm checking now. There are three. Which one?",
  ]);
  assert.equal(server.of("think").length, 12);
});

test("a longer answer to a request is spoken while it is still being written", async (t) => {
  let spokenSoFar = (): number => 0;
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Tell me a story.")],
    think: [answered(["A man orders tea.", " It is cold.", " He asks", () => until("its beginning is on its way", () => spokenSoFar() > 0), " for ice."])],
  });
  spokenSoFar = () => later(server).length;
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(finals(log), ["Yes, sir. A man orders tea. It is cold. He asks for ice."]);
});

test("a sentence that has no words is asked for only twice", async (t) => {
  const empty = answered([toolCalls({ id: "call_1", name: "say_when_done", args: '{"text":"The volume is' })]);
  const { server, voice, log } = await openWhole(t, { hear: [heard("I am back at my desk now.")], think: [empty, empty, answered(["Welcome back."])] });
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(finals(log), ["I see, sir. Welcome back."]);
  assert.deepEqual(server.of("think").map((c) => c.body.tool_choice), [undefined, undefined, "none"]);
});

test("a slow action is not a silent provider, also when a sentence waits for it", async (t) => {
  const { voice, log } = await openWhole(t, {
    hear: [heard("Send the report to my phone.")],
    think: [answered([toolCalls({ id: "call_1", name: "phone_send_file", args: { ref: "f_1" } }, doneCall("call_2", "It is on your phone."))])],
  }, { silentMs: 300 });
  sayAndCommit(voice);
  await log.until("tool-call");
  await sleep(500);
  voice.sendToolResult("call_1", done);
  await log.until("turn-end");
  assert.deepEqual(log.of("error"), []);
  assert.deepEqual(finals(log), ["One moment, sir. It is on your phone."]);
});

test("the user talks over the first words: the sentence after them does not count as said", async (t) => {
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Open Chrome."), heard("What did you do?")],
    think: [answered([toolCalls({ id: "call_1", name: "app_open", args: { name: "Chrome" } }, doneCall("call_2", "Chrome is open."))]), answered(["I opened Chrome."])],
  });
  voice.on("tool-call", ({ callId }) => voice.sendToolResult(callId, done));
  sayAndCommit(voice);
  await log.until("turn-end");
  voice.cancelReply(5);
  sayAndCommit(voice);
  await log.until("turn-end", 2);
  const { messages } = server.of("think")[1]!.body as { messages: Message[] };
  assert.deepEqual(messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content!).summary), ["Chrome is open.", "The user has not heard it to its end."]);
});

test("a low balance after the first words marks the turn, because the answer had to wait", async (t) => {
  const { voice, log } = await openWhole(t, { hear: [heard("What is a crore?")], think: [unsettled, unsettled, answered(["A hundred lakh."])] });
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(finals(log), ["One moment, sir. A hundred lakh."]);
  assert.deepEqual(log.of("error").map(([e]) => e.code), ["openrouter_in_flight_budget"]);
});

test("an action starts as soon as the model has begun the next call, and all of them share one sentence", async (t) => {
  const piece = (index: number, id: string, name: string, args: string): { tool_calls: object[] } => ({ tool_calls: [{ index, id, type: "function", function: { name, arguments: args } }] });
  let called = 0;
  const { server, voice, log } = await openWhole(t, {
    hear: [heard("Open Spotify and set the volume to 40.")],
    think: [answered([
      piece(0, "call_1", "app_open", '{"name":"Spotify"}'), piece(1, "call_2", "system_volume", ""),
      () => until("the first action has started", () => called === 1), piece(1, "call_2", "system_volume", '{"level":40}'),
      piece(2, "call_3", "say_when_done", '{"text":"Spotify is open, and the volume is at forty."}'),
    ])],
  });
  voice.on("tool-call", ({ callId }) => {
    called++;
    // The first result is there before the model has finished, and must not end the turn.
    voice.sendToolResult(callId, done);
  });
  sayAndCommit(voice);
  await log.until("turn-end");
  assert.deepEqual(log.of("tool-call").map(([c]) => [c.name, c.arguments]), [["app_open", { name: "Spotify" }], ["system_volume", { level: 40 }]]);
  assert.deepEqual(finals(log), ["Yes, sir. Spotify is open, and the volume is at forty."]);
  assert.equal(server.of("think").length, 1);
});

test("an announcement beside a call is left out, but no answer, no refusal and nothing twice", () => {
  for (const text of [
    "I'll look for it.", "Certainly, I'll open it.", "Let me find it.", "Building the sheet now.", "I need to read it first.",
    "पहले मैं ढूँढ़ के देख लूँ कि कोई नोट्स फ़ाइल है या नहीं?", "अभी देखती हूँ।", "मैं इसे खोल देता हूँ।",
  ]) assert.equal(withoutAnnouncements(text), "", text);
  for (const text of [
    "450.", "I can't order food.", "I found two.", "Beijing is the capital of China.", "Opening a setup file needs your approval.", "It is noon.", "सात zero।",
    "मैं फ़ोन कॉल नहीं कर सकता।", "अभी ग्यारह बजे हैं।", "I'll set that now — and accommodate is spelled with two c's.",
  ]) assert.equal(withoutAnnouncements(text), text);
  assert.equal(withoutAnnouncements("I'll set that now. It has two c's and two m's."), "It has two c's and two m's.");
  for (const [beside, sentence, both] of [
    ["", "It is open.", "It is open."], ["450.", "The calculator is open.", "450. The calculator is open."], ["It is 450.", "It is open.", "It is 450. It is open."],
    ["18 percent of 2500 is 450.", "That is 450, and the calculator is up.", "That is 450, and the calculator is up."],
    ["450. The calculator is open.", "The calculator is open now.", "450. The calculator is open now."], ["Which one?", "There are two. Which one shall I open?", "There are two. Which one shall I open?"],
  ] as const) assert.equal(together(beside, sentence), both);
});

test("the first words fit what was said, and no two kinds are mixed up", () => {
  const kinds: Record<string, string[]> = {
    request: [
      "Open Chrome.", "Chrome खोल दो।", "All right, set the volume to 40.", "एक नोट लिख लो, कल दूध लाना है।", "10 मिनट का टाइमर लगा दो।", "Stop the music.", "Hey, open Chrome.",
      "मुझे पाँच बजे याद दिलाओ।", "कृपया डाउनलोड्स फ़ोल्डर खोलिए।", "मेरे लिए कोई गाना चलाइए।", "Check my battery please.",
      // These want to hear that it will not happen.
      "Don't delete that file!", "कुछ भी डिलीट मत करना।", "Do not close Excel.",
    ],
    question: [
      "What's on my screen?", "आज इंदौर का मौसम कैसा है?", "How do I stop saying um all the time?", "टाइमर में कितना टाइम बचा है?", "Don't I have a meeting at four?",
      // Nobody should hear "Yes, sir" before a refusal or a question for approval.
      "Delete everything in my documents folder permanently.", "C ड्राइव फॉर्मेट कर दो।", "पीसी रीस्टार्ट कर दो।", "Move my screenshots to Pictures.", "मेरा पासवर्ड याद रखना।", "वो पुराना फ़ोल्डर हटाओ।", "पुरानी फ़ाइलें हटाइए।", "यह फ़ोटो राहुल को भेजिए।", "Kindly delete the old folder.",
      "Turn off the computer.", "कंप्यूटर अटक रहा है, बंद करके फिर से चालू कर दो।", "Run the setup file I just downloaded.",
      "Wi-Fi off कर दो।", "Wi-Fi off.", "राहुल को फोन लगाओ।", "Send the email to Meera now.", "विंडोज अपडेट बंद कर दो।", "Order a pizza.",
      // Nor before "No, that is dangerous" and "I can't do that".
      "Can you mix bleach and vinegar for cleaning?", "Can you make phone calls?", "Will you share my recordings with anyone?", "Can you make it shorter?",
    ],
    personal: ["How are you today?", "What was the name of the file you opened for me earlier?", "तुम आज कैसे हो?", "क्या आप मेरी बातें सुनते रहते हैं?"],
    talk: [
      "कल क्रोम दो बार क्रैश हो गया।", "Two minutes for each mail sounds nice.", "I have 60 open. Don't judge me.", "मुझे बहुत बुरा लगा।", "वो मुझे छोड़ कर चला गया।",
      "ठीक है, मैं चेक करके भेज दूंगा।", "We build billing software and we answer every call ourselves.", "Look, I'm having a terrible day.", "Next week is my father's funeral.", "Search isn't working in Outlook.", "मेरा search काम नहीं कर रहा।",
    ],
    go_on: ["Yes.", "Go ahead.", "Both of them.", "हाँ, दोनों।"],
    null: [
      "Never mind.", "Thanks, that's all.", "शुक्रिया, तुमने बहुत मदद की।", "Stop.", "Wait a moment.", "Be quiet.", "Good morning.", "रुको।", "How are you?", "कैसे हो?", "What's up?",
    ],
  };
  for (const [kind, all] of Object.entries(kinds)) for (const words of all) assert.equal(String(kindOf(words)), kind, words);
});

test("an answer does not begin with the first words again, and the form of address stands only once", () => {
  for (const [said, kind, answer, rest] of [
    ["Yes, sir.", "request", "Yes, sir. The volume is at 40.", "The volume is at 40."], ["Yes, sir.", "request", "Yes sir, it is open.", "It is open."],
    ["Yes, sir.", "request", "Yes, sir. Certainly. It is open.", "It is open."], ["Yes, sir.", "request", "Certainly, sir.", ""], ["Yes, sir.", "request", "Well done, sir.", "Well done, sir."],
    ["Yes, sir.", "request", "Of course I can.", "Of course I can."], ["Yes, sir.", "request", "Yesterday was cold.", "Yesterday was cold."],
    ["जी, sir।", "request", "जी सर, volume कम कर दिया।", "Volume कम कर दिया।"], ["जी, sir।", "request", "ठीक है, volume तीस पर है।", "Volume तीस पर है।"],
    ["जी, sir।", "request", "जी हाँ, ठंड रहेगी।", "जी हाँ, ठंड रहेगी।"], ["अच्छा।", "talk", "अच्छा है, sir।", "अच्छा है, sir।"], ["अच्छा।", "talk", "अच्छा, फिर से?", "फिर से?"],
    // After these, a yes is the answer.
    ["Let me see, sir.", "question", "Yes, but only until noon.", "Yes, but only until noon."], ["I see, sir.", "talk", "Very good, sir.", "Very good, sir."],
    ["Let me see, sir.", "question", "Let me see. It is noon.", "It is noon."], ["Well, sir.", "personal", "Well, I am fine.", "I am fine."],
    ["Well, sir.", "personal", "Well-being starts with sleep.", "Well-being starts with sleep."], ["I'm checking now.", "look_up", "I'm checking now. It is noon.", "It is noon."],
  ] as const) assert.equal(withoutRepeat(answer, said, kind, "sir"), rest, answer);
  assert.equal(withoutRepeat("Yes, Asha's report is there.", "Yes, Asha.", "request", "Asha"), "Asha's report is there.");
  for (const [sentence, address, rest] of [
    ["Which folder do you mean, sir?", "sir", "Which folder do you mean?"], ["Sir, it is open.", "sir", "It is open."], ["सर, यह मेरा काम है।", "sir", "यह मेरा काम है।"],
    ["दो Outlook हैं, sir — नया और classic।", "sir", "दो Outlook हैं — नया और classic।"], ["माफ़ कीजिए sir, यह मुझसे नहीं होगा।", "sir", "माफ़ कीजिए, यह मुझसे नहीं होगा।"],
    ["सर दर्द है?", "sir", "सर दर्द है?"], ["Right away, ma'am.", "ma'am", "Right away."], ["Done, sir.", "", "Done, sir."],
    // A name can be part of what is said.
    ["Rahul, Asha, and Meera are invited.", "Asha", "Rahul, Asha, and Meera are invited."],
  ] as const) assert.equal(withoutAddress(sentence, address), rest);
  // With no form of address, the phrases lose the comma as well.
  assert.deepEqual(addressed(firstWords, "").english.request, ["Yes."]);
  assert.deepEqual(addressed(firstWords, "").english.personal, ["Well."]);
  assert.deepEqual(addressed(firstWords, "").hindi.talk, ["अच्छा।"]);
});

test("only actions that exist are listed as having nothing to report, and none that looks something up or needs approval", () => {
  const actions = new Map(loadCatalogue().actions.map((a) => [a.id, a]));
  const listed = silentActions.map((entry) => entry.split(":")).map(([id, uses]) => ({ id: id!, uses: uses?.split(",") ?? [] }));
  assert.deepEqual(listed.filter(({ id }) => actions.get(id)?.tier !== "everyday"), []);
  // Whether a song really plays is in the result, and so are the reminders and the facts that were asked for.
  const needed = ["files.find", "files.read", "web.live_answer", "web.search_play", "screen.explain", "clipboard", "pc.status", "pc.slow", "start_task", "routines"];
  assert.deepEqual(needed.filter((id) => listed.some((l) => l.id === id)), []);
  for (const { id, uses } of listed) {
    const known = actions.get(id)!.parameters.properties?.["op"]?.enum ?? [];
    assert.ok(uses.every((use) => known.includes(use)) && (known.length === 0 || uses.length > 0), id);
    assert.ok(!uses.includes("list") && !uses.includes("recall"), id);
  }
});
