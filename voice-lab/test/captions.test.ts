import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { decodeWav, fromBase64, toBytes } from "../src/audio/pcm.ts";
import type { VoiceSession, VoiceSessionEvents, VoiceSessionOptions, TurnDetection } from "../src/contract.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../src/contract.ts";
import { captioned } from "../src/providers/captions.ts";
import { noUsage, SessionEmitter } from "../src/providers/emitter.ts";
import { loadCandidates } from "../src/config.ts";
import { heard, KEY, refused, silent, startOpenRouter, type Answer, type OpenRouterStandIn } from "./standins/openrouter-server.ts";

const candidate = loadCandidates().find((c) => c.id === "qwen-realtime")!;
const model = "microsoft/mai-transcribe-2.5";
type Name = keyof VoiceSessionEvents;

/** A voice model that does what the test says, and writes down what it was asked. */
class Voice extends SessionEmitter implements VoiceSession {
  readonly asked: string[] = [];
  frames = 0;
  sendAudio(): void {
    this.frames++;
  }
  commitUserTurn = (): void => this.#note("commit");
  sendText = (text: string): void => this.#note(`text ${text}`);
  sendToolResult = (id: string): void => this.#note(`result ${id}`);
  cancelReply = (heardMs: number): void => this.#note(`cancel ${heardMs}`);
  updateContext = (text: string): void => this.#note(`context ${text}`);
  close = async (): Promise<void> => this.#note("close");
  fire<E extends Name>(event: E, ...args: VoiceSessionEvents[E]): void {
    this.emit(event, ...args);
  }
  #note(what: string): void {
    this.asked.push(what);
  }
}

interface Stage {
  router: OpenRouterStandIn;
  voice: Voice;
  session: VoiceSession;
  /** Everything the session has said, in order. */
  said: [Name, ...unknown[]][];
  names(): Name[];
}

async function stage(t: TestContext, hear: Answer[], turnDetection: TurnDetection = "client"): Promise<Stage> {
  const router = await startOpenRouter({ hear });
  const voice = new Voice();
  const options: VoiceSessionOptions = { instructions: "", voice: "Andre", tools: [], inputFormat: INPUT_FORMAT, outputFormat: OUTPUT_FORMAT, turnDetection };
  const session = captioned(voice, options, candidate, { OPENROUTER_API_KEY: KEY, OPENROUTER_BASE_URL: router.url }, 5_000);
  const said: [Name, ...unknown[]][] = [];
  for (const name of ["audio", "user-transcript", "assistant-transcript", "tool-call", "turn-end", "usage", "error", "interrupted", "closed"] as Name[]) {
    session.on(name, (...args: unknown[]) => said.push([name, ...args]));
  }
  t.after(async () => {
    await session.close();
    await router.close();
    assert.deepEqual(router.problems, []);
  });
  return { router, voice, session, said, names: () => said.map(([name]) => name) };
}

const speak = (session: VoiceSession, ms: number, level = 8_000): void => {
  for (let i = 0; i < ms / 20; i++) session.sendAudio(toBytes(new Int16Array(320).fill(level)));
};
const until = async (yes: () => boolean): Promise<void> => {
  for (let i = 0; i < 2_000 && !yes(); i++) await sleep(1);
  assert.ok(yes(), "it never happened");
};
/** Answers only when the test says so. */
function later(answer: Answer): { answer: Answer; now: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { answer: async (call) => (await promise, answer(call)), now: resolve };
}
const usage = { ...noUsage(model), audio_seconds: 1.6, reported_cost_usd: 0.0000444 };
const sound = new Uint8Array(960);

test("the words come from a second model, beside the conversation", async (t) => {
  const { router, voice, session, said } = await stage(t, [heard("Open Chrome.")]);
  speak(session, 400);
  session.commitUserTurn();
  assert.deepEqual([voice.frames, voice.asked], [20, ["commit"]], "the voice model hears it at once, and does not wait");
  await until(() => said.length === 2);
  assert.deepEqual(said, [["user-transcript", "Open Chrome.", true], ["usage", usage]]);

  const { body } = await router.arrived("hear", 1);
  assert.equal(body.model, model);
  assert.equal(decodeWav(fromBase64(body.input_audio.data)).samples.length, 6_400, "all of the speech");
  voice.fire("tool-call", { callId: "c1", name: "app_open", arguments: {} });
  session.sendToolResult("c1", { ok: true, code: "done", summary: "Open.", data: {}, undo_id: null });
  voice.fire("assistant-transcript", "Done.", true);
  voice.fire("audio", sound);
  session.cancelReply(300);
  voice.fire("interrupted");
  voice.fire("turn-end");
  session.updateContext("It rains.");
  assert.deepEqual(said.slice(2).map(([name]) => name), ["tool-call", "assistant-transcript", "audio", "interrupted", "turn-end"], "the rest is passed on");
  assert.deepEqual(voice.asked, ["commit", "result c1", "cancel 300", "context It rains."]);
});

test("a turn does not wait for its words, and they may come after its end", async (t) => {
  const words = later(heard("Open Chrome."));
  const { voice, session, names } = await stage(t, [words.answer]);
  speak(session, 400);
  session.commitUserTurn();
  voice.fire("audio", sound);
  voice.fire("turn-end");
  assert.deepEqual(names(), ["audio", "turn-end"]);
  words.now();
  await until(() => names().length === 4);
  assert.deepEqual(names(), ["audio", "turn-end", "user-transcript", "usage"]);
});

test("words that come when the next turn has begun are dropped, but paid for", async (t) => {
  for (const next of ["speech", "typed words"]) {
    const words = later(heard("Old words."));
    const { voice, session, said, names } = await stage(t, [words.answer, heard("New words.")]);
    speak(session, 400);
    session.commitUserTurn();
    voice.fire("turn-end");
    if (next === "speech") speak(session, 20);
    else session.sendText("Hello");
    words.now();
    await until(() => names().includes("usage"));
    assert.deepEqual(names(), ["turn-end", "usage"], next);
    speak(session, 380);
    session.commitUserTurn();
    await until(() => names().length === 4);
    assert.deepEqual(said[2], ["user-transcript", "New words.", true]);
  }
});

test("a tap on the key and a second end ask for nothing", async (t) => {
  const { router, voice, session, names } = await stage(t, [heard("Open Chrome.")]);
  speak(session, 60);
  session.commitUserTurn();
  voice.fire("turn-end");
  speak(session, 400);
  session.commitUserTurn();
  session.commitUserTurn();
  await until(() => names().includes("usage"));
  assert.deepEqual(names(), ["turn-end", "user-transcript", "usage"]);
  assert.deepEqual([router.of("hear").length, voice.asked], [1, ["commit", "commit", "commit"]]);
});

test("when the model decides about turns, its answer shows that the user has finished", async (t) => {
  const { router, voice, session, names } = await stage(t, [heard("Open Chrome."), heard("Close it.")], "provider");
  speak(session, 600);
  assert.equal(router.calls.length, 0);
  voice.fire("assistant-transcript", "On", false);
  // Whoever sends the sound learns a moment later that the model has answered.
  speak(session, 100);
  voice.fire("audio", sound);
  await until(() => names().includes("usage"));
  voice.fire("turn-end");
  assert.deepEqual(names(), ["assistant-transcript", "audio", "user-transcript", "usage", "turn-end"]);
  speak(session, 300);
  voice.fire("tool-call", { callId: "c1", name: "app_close", arguments: {} });
  const { body } = await router.arrived("hear", 2);
  assert.equal(decodeWav(fromBase64(body.input_audio.data)).samples.length, 6_400, "only what came since");
  await until(() => names().filter((n) => n === "usage").length === 2);
});

test("a failure is reported in plain words, and the reply is not touched", async (t) => {
  const { voice, session, said, names } = await stage(t, [refused(502, "secret words"), (call) => (call.begin(200, {}), call.drop())]);
  speak(session, 400);
  session.commitUserTurn();
  await until(() => names().includes("error"));
  voice.fire("turn-end");
  assert.deepEqual(names(), ["error", "turn-end"], "a request that was turned down costs nothing");
  assert.deepEqual(said[0]![1], { kind: "other", code: "502", message: "What you said could not be written down. The reply is not affected.", fatal: false });
  speak(session, 400);
  session.commitUserTurn();
  await until(() => names().length === 4);
  assert.deepEqual(names().slice(2), ["error", "usage"]);
  assert.deepEqual(said[3]![1], { ...noUsage(model), audio_seconds: 0.4, estimated: true }, "one that broke off may have cost money");
});

test("nothing is said after the end of the session", async (t) => {
  const { router, voice, session, names } = await stage(t, [silent]);
  speak(session, 400);
  session.commitUserTurn();
  const call = await router.arrived("hear", 1);
  voice.fire("closed", "The line is gone.");
  assert.deepEqual(names(), ["closed"]);
  await session.close();
  await until(() => call.dropped);
  voice.fire("usage", usage);
  await sleep(5);
  assert.deepEqual(names(), ["closed"]);
  assert.equal(voice.asked.at(-1), "close");
});
