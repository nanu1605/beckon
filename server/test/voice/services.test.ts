import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createChain } from "../../src/voice/chain.ts";
import { createOpenRouter } from "../../src/voice/openrouter.ts";
import type { ProviderUsage, VoiceFailure } from "../../src/voice/provider.ts";
import type { Job, Services } from "../../src/voice/services.ts";
import { STANDARD_VOICE } from "../../src/voice/settings.ts";
import { createTogether } from "../../src/voice/together.ts";
import { type Answer, answered, chunk, heard, KEY, type OpenRouterStandIn, refused, type Script, startOpenRouter, toolCalls } from "../standins/openrouter.ts";
import * as together from "../standins/together.ts";
import { ACTIONS, listen, OPTIONS, PLAIN, sayAndCommit, until, WHOLE } from "./helpers/chain.ts";

const SECOND = new Uint8Array(32_000);
const { sterling: GEORGE, vesper: ISABELLA } = STANDARD_VOICE.companies.openrouter.voices;
const ask = (again = false, failed = false): { signal: AbortSignal; again: boolean; failed: boolean } => ({ signal: AbortSignal.timeout(3_000), again, failed });
const all = async <T>(job: Job<T>): Promise<{ pieces: T[]; usage: ProviderUsage | undefined }> => {
  const pieces: T[] = [];
  for await (const piece of job) pieces.push(piece);
  return { pieces, usage: job.usage() };
};

// -- OpenRouter -----------------------------------------------------------------------------------

const openRouter = async (t: TestContext, script: Script): Promise<{ server: OpenRouterStandIn; services: Services }> => {
  const server = await startOpenRouter(script);
  t.after(async () => {
    await server.close();
    assert.deepEqual(server.problems, []);
  });
  return { server, services: createOpenRouter({ key: KEY, url: server.url }, STANDARD_VOICE.companies.openrouter) };
};

test("words in letters that nobody uses here are written down again as Hindi, and both requests are counted", async (t) => {
  const { server, services } = await openRouter(t, {
    hear: [heard("গ্রাম খলদৈ।", { seconds: 2, cost: 0.00005 }), heard("ग्राम खोल दो।", { seconds: 2, cost: 0.00005 }), heard("ક્રોમ ખોલો"), heard("Meet me at the café, Señor Nuñez."), heard("Who is Erdoğan, and who is Dvořák?"), heard("Tại sao", { seconds: 2, cost: 0.00005 }), refused(503, "down"), heard("ক্রোম খোল"), heard("")],
  });
  const { pieces, usage } = await all(services.hear(SECOND, ask()));
  assert.deepEqual([pieces, usage!.audio_seconds, usage!.reported_cost_usd, usage!.estimated], [["ग्राम खोल दो।"], 4, 0.0001, undefined]);
  assert.deepEqual(server.of("hear").map((call) => call.body.language), [undefined, "hi"]);
  // Letters that can be exchanged, and those of other names, are no reason.
  assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, ["क्रोम खोलो"]);
  assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, ["Meet me at the café, Señor Nuñez."]);
  assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, ["Who is Erdoğan, and who is Dvořák?"]);
  assert.equal(server.of("hear").length, 5);
  // When the second one fails, the first is better than nothing. What it cost is not known then.
  const half = await all(services.hear(SECOND, ask()));
  assert.deepEqual([half.pieces, half.usage!.audio_seconds, half.usage!.estimated], [["Tại sao"], 2, true]);
  // Bengali can still be exchanged then, letter by letter.
  assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, ["क्रोम खोल"]);
});

test("an answer without the thing that was asked for is a failure, and not an empty answer", async (t) => {
  const { services } = await openRouter(t, {
    key: (call) => call.json(200, {}),
    hear: [(call) => call.json(200, { usage: { seconds: 1, cost: 0.00003 } }), (call) => call.json(200, { text: null }), (call) => call.json(200, { error: { code: 503, message: "my words" } }), (call) => call.json(200, null), heard("")],
    think: [
      async (call) => { call.begin(200, { "Content-Type": "text/event-stream" }); await call.write(`${chunk({ content: "" }, "length")}data: [DONE]\n\n`); call.end(); },
      (call) => call.json(200, { error: { code: 503, message: "my words" } }),
      async (call) => { call.begin(200, { "Content-Type": "text/event-stream" }); await call.write(`${chunk({ content: "Yes." }, "stop")}${chunk({}, "stop", { usage: { prompt_tokens: 900 } })}data: [DONE]\n\n`); call.end(); },
    ],
    speak: { "Hello.": (call) => call.json(200, { ok: true }), "Bye.": (call) => call.json(200, { error: { code: 503 } }) },
  });
  const failures = async (jobs: Job<unknown>[]): Promise<string[]> => Promise.all(jobs.map((job) => all(job).then(() => "none", ({ kind, code }: VoiceFailure) => `${kind}.${code}`)));
  await assert.rejects(services.check(AbortSignal.timeout(1_000)), { kind: "protocol", code: "no_data" });
  for (const expected of ["protocol.no_text", "protocol.no_text", "outage.503", "protocol.unreadable"]) assert.deepEqual(await failures([services.hear(SECOND, ask())]), [expected]);
  assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, [""], "nobody spoke");
  const question = { conversation: "a", messages: [{ role: "user" as const, text: "Hello" }], tools: [] };
  assert.deepEqual(await failures([services.think(question, ask())]), ["protocol.empty"]);
  assert.deepEqual(await failures([services.think(question, ask())]), ["outage.503"]);
  // A number that is missing is not zero.
  const { usage } = await all(services.think(question, ask()));
  assert.deepEqual([usage!.estimated, usage!.input.text > 0, usage!.output.text > 0], [true, true, true]);
  assert.deepEqual(await failures(["Hello.", "Bye."].map((text) => services.speak({ text, voice: GEORGE, hindi: false, soon: true }, ask()))), ["protocol.kind_of_sound", "outage.503"]);
});

test("the second try goes to another model for hearing and to another host for English speech", async (t) => {
  const { server, services } = await openRouter(t, { hear: [heard("Hello"), heard("Hello")] });
  // English begins at the quick host if somebody waits for it, and at the cheap one if not.
  for (const soon of [false, true]) for (const again of [false, true]) await all(services.speak({ text: "Hello.", voice: ISABELLA, hindi: false, soon }, ask(again)));
  for (const again of [false, true]) {
    await all(services.hear(SECOND, ask(again)));
    await all(services.speak({ text: "नमस्ते।", voice: ISABELLA, hindi: true, soon: again }, ask(again)));
  }
  // Hindi changes the host, and with it the voice, only if the first one has really failed.
  await all(services.speak({ text: "नमस्ते।", voice: ISABELLA, hindi: true, soon: true }, ask(true, true)));
  assert.deepEqual(server.of("hear").map((call) => [call.body.model, call.body.provider.only]), [["microsoft/mai-transcribe-2.5", ["azure"]], ["mistralai/voxtral-small-24b-2507-stt", ["deepinfra"]]]);
  // The first one hears what commands often hold. The other one would refuse such a list.
  assert.deepEqual(server.of("hear").map((call) => call.body.provider.options?.azure.phraseList.phrases.includes("screenshot")), [true, undefined]);
  assert.deepEqual(server.of("speak").map((call) => [call.body.voice, call.body.provider.only[0]]), [
    ["bf_isabella", "deepinfra"], ["bf_isabella", "together"], ["bf_isabella", "together"], ["bf_isabella", "deepinfra"],
    ["hf_alpha(1)+bf_isabella(9)", "together"], ["hf_alpha(1)+bf_isabella(9)", "together"], ["hf_alpha", "deepinfra"],
  ]);
});

test("connections stay open from one request to the next, and new ones are opened before they are needed", async (t) => {
  const { server, services } = await openRouter(t, { hear: Array.from({ length: 3 }, () => heard("Hello")) });
  services.warm();
  await until("three are open", () => server.calls.length === 3 && server.calls.every((call) => call.ended));
  assert.equal(server.opened(), 3);
  services.warm();
  await sleep(20);
  assert.equal(server.calls.length, 3, "they are still open");
  await Promise.all([1, 2, 3].map(() => all(services.hear(SECOND, ask()))));
  assert.equal(server.opened(), 3);
  const broken = new AbortController();
  const job = services.hear(SECOND, { signal: broken.signal, again: false });
  broken.abort();
  await assert.rejects(all(job));
  assert.equal(job.usage(), undefined, "it was never sent");
  // Whether the key works is not asked again when it has just worked.
  const before = server.calls.length;
  await services.check(AbortSignal.timeout(1_000));
  assert.equal(server.calls.length, before);
  services.openAgain();
  await until("as many as a turn needs are asked for", () => server.calls.length === before + 3);
});

// -- Together -------------------------------------------------------------------------------------

const TOGETHER = STANDARD_VOICE.companies.together;
const atTogether = async (t: TestContext, script: together.Script): Promise<{ server: together.TogetherStandIn; services: Services }> => {
  const server = await together.startTogether(script);
  t.after(async () => {
    await server.close();
    assert.deepEqual(server.problems, []);
  });
  return { server, services: createTogether({ key: together.KEY, url: server.url }, TOGETHER) };
};
/** As the types of Together's package describe a piece of its stream. */
const piece = (delta: object, reason: string | null = null, more: object = {}): string => `data: ${JSON.stringify({ id: "o1", object: "chat.completion.chunk", created: 1, model: TOGETHER.think.model, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: reason, logprobs: null }], ...more })}\n\n`;

test("the second company goes through a whole turn with the same chain", async (t) => {
  const usage = { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912, prompt_tokens_details: { cached_tokens: 0 } };
  const { server, services } = await atTogether(t, {
    hear: [together.heard(" Chrome खोल दो।")],
    think: [async (call) => {
      call.begin(200, { "Content-Type": "text/event-stream" });
      for (const line of [piece({ content: "" }), piece({ content: "माफ़ कीजिए, यह मुझे" }), piece({ content: " अभी नहीं आता।" }), piece({ content: "" }, "eos", { usage }), "data: [DONE]\n\n"]) await call.write(line);
      call.end();
    }],
  });
  const provider = createChain("together", services, { ...PLAIN, voices: TOGETHER.voices });
  const voice = await provider.connect({ ...OPTIONS, tools: [] });
  const events = listen(voice);
  sayAndCommit(voice);
  await events.until("turn-end");
  await voice.close();
  assert.deepEqual([events.of("user-transcript"), events.finals(), events.of("error")], [[["Chrome खोल दो।", true]], ["माफ़ कीजिए, यह मुझे अभी नहीं आता।"], []]);
  assert.ok(events.sound().length > 0);
  // Both of these are taken for English when nothing is said about the language.
  assert.equal(server.of("hear")[0].language, "auto");
  assert.deepEqual([server.of("speak")[0].voice, server.of("speak")[0].language], ["hm_omega(1)+bm_george(9)", "hi"]);
  assert.deepEqual(server.of("think")[0].reasoning, { enabled: false });
  // It says how much was used, but not what it costs.
  assert.deepEqual(events.of("usage").map(([one]) => [one.model, one.audio_seconds ?? one.characters ?? one.input.text, one.reported_cost_usd]), [
    ["openai/whisper-large-v3", 1, undefined], [TOGETHER.think.model, 900, undefined], ["hexgrad/Kokoro-82M", events.of("usage")[2]![0].characters, undefined],
  ]);
});

test("the letters are put right there as well, and what is told to be Hindi is not asked for again", async (t) => {
  const { server, services } = await atTogether(t, { hear: ["برائٹنس بڑھا دو", "Brightness बढ़ा दो", "ક્રોમ ખોલો", "volume कम करो", "volume कम करो"].map(together.heard) });
  const { pieces, usage } = await all(services.hear(SECOND, ask()));
  assert.deepEqual([pieces, usage!.audio_seconds, usage!.estimated], [["Brightness बढ़ा दो"], 2, true]);
  assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, ["क्रोम खोलो"]);
  assert.deepEqual(server.of("hear").map(({ language }) => language), ["auto", "hi", "auto"]);
  const told = createTogether({ key: together.KEY, url: server.url }, { ...TOGETHER, hear: { ...TOGETHER.hear, language: "hi" } });
  assert.deepEqual((await all(told.hear(SECOND, ask()))).pieces, ["volume कम करो"]);
  assert.equal(server.of("hear")[3].language, "hi");
  // This is what comes of it when everything is taken for English, as it is when nobody says anything about the language.
  const english = createTogether({ key: together.KEY, url: server.url }, { ...TOGETHER, hear: { ...TOGETHER.hear, language: "en" } });
  assert.deepEqual((await all(english.hear(SECOND, ask()))).pieces, [together.AS_ENGLISH]);
});

test("what Whisper makes up when nobody speaks is not taken for words", async (t) => {
  const { hint } = TOGETHER.hear;
  const made = ["you", "Thank you for watching.", "Thanks for watching!", "I'm going to sleep.", "Subtitles by the Amara.org community", hint, "and my phone is on the desk.", "Please subscribe.", "*Spring*", "[Music]", "♪♪", "(applause) [laughter]"];
  const real = ["Thank you.", "Open Chrome.", "ठीक है।", "हाँ, ठीक है।", "Are you going to sleep?", "Thank you for watching my presentation, now open the next one.", "[Music] Open Chrome."];
  const { services } = await atTogether(t, { hear: [...made, ...real].map(together.heard) });
  for (const words of made) assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, [""], words);
  for (const words of real) assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, [words]);
});

test("its refusals become the same kinds, and its words go no further", async (t) => {
  const cases: [number, string, string | undefined, string, string][] = [
    [401, "invalid_request_error", "invalid_api_key", "auth", "invalid_api_key"], [402, "credit_limit", undefined, "quota", "credit_limit"], [403, "permission_error", undefined, "auth", "permission_error"], [404, "not_found_error", "model_not_available", "other", "model_not_available"],
    [400, "invalid_request_error", "invalid_params", "protocol", "invalid_params"], [429, "rate_limit", undefined, "rate_limit", "rate_limit"], [500, "server_error", "processing_failed", "outage", "processing_failed"], [503, "Service: 'my words'", undefined, "outage", "503"],
  ];
  for (const [status, type, code, kind, said] of cases) {
    const { services } = await atTogether(t, { hear: [together.refused(status, "Your input 'my words' was refused", type, code)] });
    const job = services.hear(SECOND, ask());
    await assert.rejects(all(job), (error: VoiceFailure) => error.kind === kind && error.code === said && !/my words/.test(`${error.stack}`), `${status}`);
    assert.equal(job.usage(), undefined);
  }
  const { services } = await atTogether(t, {
    whoami: together.refused(401, "Invalid API key provided.", "invalid_request_error", "invalid_api_key"),
    think: [(call) => call.json(200, { error: { message: "my words", type: "server_error" } }), (call) => { call.begin(200, { "Content-Type": "text/event-stream" }); call.end(chunk({ content: "" }, "error", { error: { code: 503, message: "my words" } })); }],
    speak: { "Hello.": (call) => call.json(200, { error: { message: "my words", type: "server_error" } }), "Bye.": (call) => call.json(200, {}) },
  });
  const speak = (text: string): Promise<unknown> => all(services.speak({ text, voice: GEORGE, hindi: false, soon: true }, ask()));
  await assert.rejects(services.check(AbortSignal.timeout(1_000)), { kind: "auth" });
  const think = (): Promise<unknown> => all(services.think({ conversation: "a", messages: [{ role: "user", text: "Hello" }], tools: [] }, ask()));
  await assert.rejects(think(), { kind: "outage", code: "server_error" });
  await assert.rejects(think(), { kind: "outage", code: "503" });
  await assert.rejects(speak("Hello."), { kind: "outage", code: "server_error" });
  await assert.rejects(speak("Bye."), { kind: "protocol", code: "no_sound" });
});

test("an error that comes with status 200 is a failure there too, and does not mean that nobody spoke", async (t) => {
  const error = (call: Parameters<Answer>[0]): void => call.json(200, { error: { message: "my words", type: "server_error" } });
  const { services } = await atTogether(t, { hear: [error, (call) => call.json(200, {}), together.heard("")], whoami: error });
  await assert.rejects(all(services.hear(SECOND, ask())), { kind: "outage", code: "server_error" });
  await assert.rejects(all(services.hear(SECOND, ask())), { kind: "protocol", code: "no_text" });
  assert.deepEqual((await all(services.hear(SECOND, ask()))).pieces, [""]);
  // The key works, because the requests before were accepted. So this is only asked by a new one.
  const fresh = await atTogether(t, { whoami: error });
  await assert.rejects(fresh.services.check(AbortSignal.timeout(1_000)), { kind: "outage", code: "server_error" });
});

test("both companies are asked the same question about actions", async (t) => {
  const reply = answered([toolCalls({ id: "a", name: "app_open", args: { name: "Chrome" } })]);
  const [one, two] = [await openRouter(t, { think: [reply] }), await atTogether(t, { think: [reply] })];
  const tools = ACTIONS.slice(0, 3).map(({ id, description, parameters }) => ({ name: id.replaceAll(".", "_"), description, parameters }));
  const question = { conversation: "a", messages: [{ role: "system" as const, text: WHOLE.voices.sterling }, { role: "user" as const, text: "Open Chrome." }], tools };
  const answers = await Promise.all([one, two].map(({ services }) => all(services.think(question, ask()))));
  assert.deepEqual(answers[0]!.pieces, answers[1]!.pieces);
  assert.deepEqual(answers[0]!.pieces.at(-1), { type: "end", calls: [{ id: "a", name: "app_open", arguments: '{"name":"Chrome"}' }], thinking: undefined });
  assert.deepEqual([one.server.of("think")[0]!.body.tools, one.server.of("think")[0]!.body.messages], [two.server.of("think")[0].tools, two.server.of("think")[0].messages]);
});
