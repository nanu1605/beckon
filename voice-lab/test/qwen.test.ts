import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import WebSocket from "ws";
import { fromBase64, toBytes } from "../src/audio/pcm.ts";
import { loadCandidates, loadPrices, type Env } from "../src/config.ts";
import type { ActionResult } from "../src/content/types.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../src/contract.ts";
import type { Candidate, ProviderUsage, ToolCall, VoiceSession, VoiceSessionEvents, VoiceSessionOptions } from "../src/contract.ts";
import { costUsd } from "../src/cost.ts";
import { createQwenProvider } from "../src/providers/qwen.ts";
import { KEY as OPENROUTER_KEY } from "./standins/openrouter-server.ts";
import { KEY, MODEL, QwenServer } from "./standins/qwen-server.ts";

const candidate = loadCandidates().find((c) => c.id === "qwen-direct")!;
const settings: VoiceSessionOptions = {
  instructions: "You are Sterling.",
  voice: "Andre",
  tools: [{ name: "app_open", description: "Opens an app.", parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } }],
  inputFormat: INPUT_FORMAT,
  outputFormat: OUTPUT_FORMAT,
  turnDetection: "client",
};
const opened: ActionResult = { ok: true, code: "done", summary: "Chrome is open.", data: {}, undo_id: null };

const frame = (loud = true): Uint8Array => toBytes(new Int16Array(320).fill(loud ? 8_000 : 0));
/** Sound in frames of 20 ms. The stand-in counts its length, so it need not come at speaking speed. */
const speak = (session: VoiceSession, ms: number, loud = true): void => {
  for (let i = 0; i < ms / 20; i++) session.sendAudio(frame(loud));
};
const breath = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** Long enough for messages to go back and forth a few times. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await breath();
};

type Name = keyof VoiceSessionEvents;
const NAMES: Name[] = ["audio", "user-transcript", "assistant-transcript", "tool-call", "turn-end", "usage", "error", "interrupted", "closed"];

/** Writes down everything a session says. */
class Ear {
  readonly events: { name: Name; args: unknown[] }[] = [];
  #waiting: { name: Name; count: number; tell: () => void }[] = [];

  constructor(session: VoiceSession) {
    for (const name of NAMES) {
      session.on(name, (...args: unknown[]) => {
        this.events.push({ name, args });
        for (const w of this.#waiting) if (w.name === name && this.all(name).length >= w.count) w.tell();
      });
    }
  }
  all<E extends Name>(name: E): VoiceSessionEvents[E][] {
    return this.events.filter((e) => e.name === name).map((e) => e.args as VoiceSessionEvents[E]);
  }
  /** The names in order, with repeats taken together. */
  get course(): Name[] {
    return this.events.map((e) => e.name).filter((name, i, all) => name !== all[i - 1]);
  }
  get finals(): string[] {
    return [...this.all("user-transcript"), ...this.all("assistant-transcript")].filter(([, final]) => final).map(([text]) => text);
  }
  until(name: Name, count = 1): Promise<void> {
    if (this.all(name).length >= count) return Promise.resolve();
    return new Promise((tell) => this.#waiting.push({ name, count, tell }));
  }
}

async function stage(t: TestContext): Promise<{ server: QwenServer; env: Env }> {
  const server = await QwenServer.start();
  t.after(() => server.close());
  return { server, env: { DASHSCOPE_API_KEY: KEY, DASHSCOPE_REALTIME_URL: server.url } };
}

async function talk(t: TestContext, options: Partial<VoiceSessionOptions> = {}, own: Record<string, unknown> = {}): Promise<{ server: QwenServer; session: VoiceSession; ear: Ear }> {
  const { server, env } = await stage(t);
  const lab: Candidate = { ...candidate, options: { ...candidate.options, ...own } };
  const session = await createQwenProvider(lab, env).connect({ ...settings, ...options });
  // Whatever a test looks at, no message may have broken the documentation.
  t.after(async () => {
    await session.close();
    server.check();
  });
  return { server, session, ear: new Ear(session) };
}

/** The user finishes, and Alibaba does not want it. Like many of its errors, this one names no message. */
async function refuse(server: QwenServer, session: VoiceSession, more: object = { code: null, param: null, event_id: null }): Promise<void> {
  server.silent = true;
  speak(session, 400);
  session.commitUserTurn();
  await settle();
  server.silent = false;
  server.say("error", { error: { type: "invalid_request_error", message: "secret words", ...more } });
}

const limit = { timeout: 10_000 };

// ---------------------------------------------------------------------------------------------

test("a spoken turn goes out frame by frame, and comes back as speech, text, usage and one end", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.words.push("Open the pod bay doors.");
  server.replies.push({ say: "I am afraid not, sir.", ms: 300 });

  session.sendAudio(frame());
  await server.until(() => server.got.length === 2);
  assert.deepEqual(fromBase64(server.got[1]!.audio!), new Uint8Array(frame()), "one frame is passed on without waiting for a second");

  speak(session, 380);
  session.commitUserTurn();
  session.commitUserTurn();
  await ear.until("turn-end");
  assert.deepEqual(server.asked, ["session.update", "input_audio_buffer.commit", "response.create"], "a second end changes nothing");
  assert.deepEqual(server.turns, [400 * 32]);
  assert.deepEqual(ear.course, ["user-transcript", "assistant-transcript", "audio", "assistant-transcript", "usage", "turn-end"]);
  assert.deepEqual(ear.all("user-transcript"), [["Open", false], ["Open the pod bay doors.", false], ["Open the pod bay doors.", true]]);
  assert.deepEqual(ear.all("assistant-transcript").slice(0, 3), [["I ", false], ["I am ", false], ["I am afraid ", false]], "the whole text so far");
  assert.deepEqual(ear.all("assistant-transcript").at(-1), ["I am afraid not, sir.", true]);
  assert.equal(ear.all("audio").reduce((sum, [bytes]) => sum + bytes.length, 0), 300 * 48);

  const [usage] = ear.all("usage")[0]!;
  assert.deepEqual(usage, {
    model: MODEL, input: { text: 228, audio: 108, image: 0, cached_text: 0, cached_audio: 0 }, output: { text: 9, audio: 32 },
  });
  assert.ok(costUsd(usage, loadPrices()) > 0);

  // The next frame simply starts the next turn.
  speak(session, 200);
  session.commitUserTurn();
  await ear.until("turn-end", 2);
  assert.equal(ear.all("usage").length, 2);
  assert.deepEqual(ear.all("error"), []);
});

test("the session is set up as the documentation asks", limit, async (t) => {
  const client = await talk(t);
  assert.deepEqual(client.server.got[0]!.session, {
    modalities: ["text", "audio"],
    instructions: "You are Sterling.",
    audio: { input: { format: { type: "pcm", sample_rate: 16_000 } }, output: { voice: "Andre", format: { type: "pcm", sample_rate: 24_000 } } },
    input_audio_transcription: { model: "qwen3-asr-flash-realtime" },
    turn_detection: null,
    tools: [{ type: "function", function: settings.tools[0] }],
  });
  const { server: told } = await talk(t, { context: "It is 16:00." });
  assert.equal(told.got[0]!.session!["instructions"], "You are Sterling.\n\nIt is 16:00.");
  for (const [asked, sent] of [[600, 600], [50, 200], [9_000, 6_000]] as const) {
    const { server } = await talk(t, { turnDetection: "provider", silenceMs: asked });
    assert.deepEqual(server.got[0]!.session!["turn_detection"], { type: "server_vad", silence_duration_ms: sent });
  }
});

test("a tool call is passed on before the reply ends, and its result goes back after", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  const ending = Promise.withResolvers<void>();
  server.replies.push({ calls: [["app_open", ' {"name": "Chrome"}']], until: ending.promise }, { say: "Chrome is open." });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("tool-call");
  assert.ok(!server.sent.includes("response.done"));
  const [call] = ear.all("tool-call")[0]!;
  assert.deepEqual([call.name, call.arguments, call.invalidArguments], ["app_open", { name: "Chrome" }, undefined]);

  session.sendToolResult(call.callId, opened);
  session.sendToolResult("call_nobody_made", opened);
  await settle();
  assert.ok(!server.asked.includes("conversation.item.create"), "the reply has not ended yet");
  ending.resolve();
  await ear.until("turn-end");
  assert.deepEqual(server.asked.slice(1), ["input_audio_buffer.commit", "response.create", "conversation.item.create", "response.create"]);
  assert.deepEqual(server.got.at(-2)!.item, { type: "function_call_output", call_id: call.callId, output: JSON.stringify(opened) });
  assert.deepEqual(ear.course, ["user-transcript", "tool-call", "usage", "assistant-transcript", "audio", "assistant-transcript", "usage", "turn-end"]);
  assert.deepEqual(ear.all("usage").map(([u]) => [u.input.text, u.input.audio, u.output.text, u.output.audio]), [[1_066, 0, 48, 0], [228, 108, 9, 32]]);
});

test("two calls in one reply get one continuation, whatever order the results come in", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ calls: [["app_open", '{"name":"Chrome"}'], ["volume_set", '{"level":']] }, { say: "Both done." });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("usage");
  const calls = ear.all("tool-call").map(([call]) => call) as [ToolCall, ToolCall];
  assert.deepEqual(calls.map((c) => [c.name, c.arguments, c.invalidArguments]), [["app_open", { name: "Chrome" }, undefined], ["volume_set", {}, '{"level":']]);

  session.sendToolResult(calls[1].callId, opened);
  await settle();
  assert.deepEqual(ear.all("turn-end"), [], "a result is still missing");
  session.sendToolResult(calls[0].callId, opened);
  await ear.until("turn-end");
  assert.deepEqual(server.asked.slice(3), ["conversation.item.create", "conversation.item.create", "response.create"]);
  assert.deepEqual(ear.all("turn-end").length, 1);
});

test("talking over a reply silences it at once, and the next turn is not disturbed", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ say: "It was a dark and stormy night.", endless: true }, { say: "Very well." });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  session.cancelReply(40);
  const heard = ear.all("audio").length;
  // The user goes on speaking, and may have finished before the old reply has ended.
  speak(session, 300);
  session.commitUserTurn();
  await ear.until("turn-end");
  assert.equal(ear.all("audio").length, heard, "the piece that still arrives is dropped");
  assert.deepEqual(ear.course.slice(-4), ["assistant-transcript", "usage", "interrupted", "turn-end"]);
  assert.equal(ear.all("assistant-transcript").filter(([, final]) => final).length, 1);

  // Alibaba gives no numbers here. All that it generated is counted, also what nobody heard.
  const [usage] = ear.all("usage")[0]!;
  const pieces = server.sent.filter((type) => type === "response.audio.delta").length;
  assert.equal(usage.estimated, true);
  assert.deepEqual(usage.output, { text: 8, audio: Math.ceil(pieces * 1.25) });
  assert.ok(usage.input.text > 900 && usage.input.audio === 3, JSON.stringify(usage.input));

  await ear.until("turn-end", 2);
  assert.deepEqual(server.turns, [400 * 32, 300 * 32]);
  assert.deepEqual(ear.all("assistant-transcript").at(-1), ["Very well.", true]);
  assert.equal(ear.all("interrupted").length, 1);
  assert.deepEqual(ear.all("error"), []);
});

test("a reply that has not begun yet is cancelled as soon as it does", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ endless: true });
  speak(session, 400);
  session.commitUserTurn();
  await server.until(() => server.asked.includes("response.create"));
  session.cancelReply(0);
  assert.ok(!server.asked.includes("response.cancel"));
  await ear.until("turn-end");
  assert.equal(server.asked.at(-1), "response.cancel");
  assert.deepEqual(ear.course, ["user-transcript", "usage", "interrupted", "turn-end"]);
});

test("speaking on right after the end of a turn ends it without a reply, and keeps its words apart", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.words.push("Open Chrome.", "No, wait.");
  speak(session, 400);
  session.commitUserTurn();
  session.cancelReply(0);
  assert.deepEqual(ear.course, ["interrupted", "turn-end"]);
  speak(session, 400);
  await settle();
  assert.ok(!server.asked.includes("response.create"));
  session.commitUserTurn();
  await ear.until("turn-end", 2);
  assert.deepEqual(ear.all("user-transcript").at(-1), ["No, wait.", true]);
});

test("a reply that begins only after its turn was given up is stopped, and the next one waits for that", limit, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { server, session, ear } = await talk(t);
  const [beginning, ending] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  server.replies.push({ after: beginning.promise, endless: true, until: ending.promise }, { say: "Here I am." });
  speak(session, 400);
  session.commitUserTurn();
  await server.until(() => server.asked.includes("response.create"));
  session.cancelReply(0);
  await settle();
  t.mock.timers.tick(1_000);
  assert.equal(ear.course.at(-1), "turn-end");
  assert.deepEqual(ear.all("interrupted"), [], "a stop that nobody confirmed has no time");

  beginning.resolve();
  await server.until(() => server.asked.at(-1) === "response.cancel");
  speak(session, 400);
  session.commitUserTurn();
  await settle();
  assert.equal(server.asked.at(-1), "input_audio_buffer.commit", "the old reply has not ended yet");
  assert.deepEqual(ear.all("audio"), []);
  ending.resolve();
  await ear.until("turn-end", 2);
  assert.equal(ear.finals.at(-1), "Here I am.");
});

test("what stopped replies cost is worked out from all that the model had to read", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ endless: true }, { endless: true });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  // The next turn is under way before the first reply has been counted.
  speak(session, 300);
  session.commitUserTurn();
  const heard = ear.all("audio").length;
  await ear.until("audio", heard + 1);
  session.cancelReply(0);
  await ear.until("turn-end", 2);
  const [first, second] = ear.all("usage").map(([u]) => u) as [ProviderUsage, ProviderUsage];
  assert.deepEqual([first.input.audio, second.input.audio], [3, 6], "7 tokens a second, and the first turn is read again");
  assert.equal(second.input.text, first.input.text + first.output.text);
});

test("typing right after speaking waits until the end of the spoken turn is confirmed", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  speak(session, 400);
  session.commitUserTurn();
  session.sendText("In capitals, please.");
  await ear.until("turn-end", 2);
  assert.deepEqual(server.asked.slice(1), ["input_audio_buffer.commit", "conversation.item.create", "response.create"]);
});

test("turns that begin while an old reply is still ending go out at once, and each of them ends once", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ endless: true }, { say: "Both of them." }, { endless: true }, { endless: true }, { say: "All of it." });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  session.cancelReply(0);
  speak(session, 300);
  session.commitUserTurn();
  session.commitUserTurn();
  session.sendText("And close it again.");
  await ear.until("turn-end", 3);
  await settle();
  assert.deepEqual(server.asked.slice(3), ["response.cancel", "input_audio_buffer.commit", "conversation.item.create", "response.create"]);
  assert.deepEqual([ear.all("interrupted").length, ear.all("turn-end").length], [1, 3]);
  assert.equal(ear.finals.at(-1), "Both of them.");

  // Whoever is told that a turn has ended may start one at once, although another is already in line.
  let told = false;
  session.on("turn-end", () => {
    if (!told) session.sendText("One more thing.");
    told = true;
  });
  session.sendText("Start.");
  await server.until(() => server.asked.length === 9);
  await settle();
  session.sendText("Go on.");
  await ear.until("turn-end", 6);
  assert.equal(ear.finals.at(-1), "All of it.");
});

test("a cancellation that comes too late is no error, and does not touch the turns after it", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({}, { endless: true }, { say: "As you wish." });
  speak(session, 400);
  session.commitUserTurn();
  await server.until(() => server.sent.includes("response.done"));
  session.sendText("Never mind.");
  await ear.until("turn-end");
  // The complaint about the cancellation arrives while this turn waits for the one before to begin and stop.
  session.sendText("Or do.");
  await ear.until("turn-end", 3);
  assert.equal(server.sent.filter((type) => type === "error").length, 1, "the stand-in had nothing to cancel, and said so without an id");
  assert.deepEqual(ear.all("error"), []);
  assert.deepEqual(ear.all("usage").map(([u]) => u.estimated), [undefined, true, undefined]);
  assert.equal(ear.finals.at(-1), "As you wish.");

  // With nothing to stop, there is nothing to report.
  session.cancelReply(0);
  assert.deepEqual([ear.all("interrupted").length, ear.all("turn-end").length], [2, 3]);
});

for (const turnDetection of ["client", "provider"] as const) {
  test(`talking over a tool that is still working ends the turn, but the model still learns the result (${turnDetection})`, limit, async (t) => {
    const { server, session, ear } = await talk(t, { turnDetection });
    server.replies.push({ calls: [["app_open", '{"name":"Chrome"}'], ["volume_set", '{"level":20}']] });
    speak(session, 400);
    if (turnDetection === "client") session.commitUserTurn();
    else speak(session, 800, false);
    await ear.until("usage");
    const [open, volume] = ear.all("tool-call").map(([call]) => call.callId) as [string, string];
    session.sendToolResult(open, opened);
    if (turnDetection === "client") session.cancelReply(0);
    else speak(session, 400);
    await ear.until("turn-end");
    assert.deepEqual(ear.course.slice(-3), ["usage", "interrupted", "turn-end"]);
    session.sendToolResult(volume, opened);
    session.sendToolResult(volume, opened);
    await settle();
    assert.deepEqual(server.got.filter((m) => m.item).map((m) => m.item!.call_id), [open, volume]);
    assert.notEqual(server.asked.at(-1), "response.create");

    if (turnDetection === "client") session.sendText("And the weather?");
    else speak(session, 800, false);
    await ear.until("turn-end", 2);
    assert.deepEqual(ear.all("error"), []);
  });
}

test("a stop that is never confirmed is taken for granted after a second", limit, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { server, session, ear } = await talk(t);
  server.stopsUnconfirmed = true;
  server.replies.push({ endless: true });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  await settle();
  session.cancelReply(0);
  await settle();
  t.mock.timers.tick(999);
  assert.deepEqual(ear.all("turn-end"), []);
  t.mock.timers.tick(1);
  assert.deepEqual(ear.course.slice(-2), ["usage", "turn-end"]);
  assert.deepEqual(ear.all("interrupted"), [], "a stop that nobody confirmed has no time");

  // The cancellation that was never answered does not hide a real refusal later on.
  const id = server.replyId;
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("turn-end", 2);
  await refuse(server, session);
  await ear.until("error");
  assert.equal(ear.all("error")[0]![0].code, "invalid_request_error");
  assert.equal(ear.all("turn-end").length, 3);

  // Whatever still comes of the old reply is neither heard nor counted twice.
  const before = ear.events.length;
  server.say("response.audio.delta", { response_id: id, delta: "AAAA" });
  server.say("response.done", { response: { id, status: "cancelled", usage: { input_tokens: 336, output_tokens: 41 } } });
  await settle();
  assert.equal(ear.events.length, before);
});

test("a silent provider ends the turn after 20 seconds, but a slow tool does not", limit, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { server, session, ear } = await talk(t);
  server.replies.push({ calls: [["app_open", "{}"]] }, { endless: true });
  speak(session, 800);
  t.mock.timers.tick(60_000);
  session.commitUserTurn();
  await ear.until("usage");
  t.mock.timers.tick(60_000);
  assert.deepEqual(ear.all("error"), [], "the user may talk, and a tool may work, for as long as it takes");

  session.sendToolResult(ear.all("tool-call")[0]![0].callId, opened);
  await ear.until("audio", 2);
  await settle();
  t.mock.timers.tick(19_999);
  assert.deepEqual(ear.all("error"), []);
  t.mock.timers.tick(1);
  assert.deepEqual(ear.course.slice(-3), ["usage", "error", "turn-end"]);
  assert.deepEqual(ear.all("error").map(([e]) => [e.kind, e.code, e.fatal]), [["timeout", "no_answer", false]]);
  assert.equal(ear.all("usage").at(-1)![0].estimated, true);

  // Not a word after the user has finished.
  await settle();
  server.silent = true;
  speak(session, 400);
  session.commitUserTurn();
  t.mock.timers.tick(20_000);
  assert.deepEqual(ear.course.slice(-2), ["error", "turn-end"]);
  assert.equal(ear.all("turn-end").length, 2);

  await settle();
  server.silent = false;
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("turn-end", 3);
  assert.equal(ear.all("error").length, 2, "and then it is back");
});

// -- Alibaba decides when the user has finished -------------------------------------------------

test("with Alibaba's own detection, only sound is sent", limit, async (t) => {
  const { server, session, ear } = await talk(t, { turnDetection: "provider", silenceMs: 600 });
  speak(session, 400);
  speak(session, 580, false);
  session.commitUserTurn();
  await settle();
  assert.deepEqual(ear.all("audio"), []);
  speak(session, 200, false);
  await ear.until("turn-end");
  assert.deepEqual(server.asked, ["session.update"]);
  assert.deepEqual(ear.course, ["user-transcript", "assistant-transcript", "audio", "assistant-transcript", "usage", "turn-end"]);
});

for (const endsBeforeSpeech of [false, true]) {
  test(`Alibaba hears the user over the reply, and says so ${endsBeforeSpeech ? "after" : "before"} the reply has ended`, limit, async (t) => {
    const { server, session, ear } = await talk(t, { turnDetection: "provider", silenceMs: 600 });
    server.endsBeforeSpeech = endsBeforeSpeech;
    server.words.push("Tell me a story.", "Stop, please.");
    server.replies.push({ say: "Once upon a time.", endless: true }, { say: "Of course." });
    speak(session, 400);
    speak(session, 600, false);
    await ear.until("audio");
    speak(session, 400);
    speak(session, 600, false);
    await ear.until("turn-end", 2);
    assert.deepEqual(server.asked, ["session.update"], "the server stops its reply by itself");
    assert.equal(ear.all("interrupted").length, 1);
    assert.equal(ear.course.indexOf("interrupted") + 1, ear.course.indexOf("turn-end"));
    assert.deepEqual(ear.finals, ["Tell me a story.", "Stop, please.", "Once upon a time.", "Of course."]);
    assert.deepEqual(ear.all("usage").map(([u]) => u.estimated), [true, undefined]);
    assert.deepEqual(ear.all("error"), []);
  });
}

test("a pause in the middle of a sentence does not end the turn", limit, async (t) => {
  const { server, session, ear } = await talk(t, { turnDetection: "provider", silenceMs: 600 });
  server.words.push("Open Chrome", "and play", "some music.");
  // The first reply never begins. The second one does, but the user speaks again before a word of it.
  server.replies.push({ dropped: true }, { say: "", ms: 0, endless: true }, { say: "At once.", ms: 0 });
  for (let part = 1; part <= 3; part++) {
    speak(session, 400);
    speak(session, 600, false);
    await server.until(() => server.turns.length === part && (part !== 2 || server.sent.includes("response.created")));
    await settle();
  }
  await ear.until("turn-end");
  assert.deepEqual(ear.all("user-transcript").at(-1), ["Open Chrome and play some music.", true]);
  assert.equal(ear.all("interrupted").length, 0);
  assert.equal(ear.all("turn-end").length, 1);
  const [little, estimate] = ear.all("usage").map(([u]) => u);
  assert.equal(little!.input.text, 20, "the reply that never began was charged a little");
  assert.ok(estimate!.estimated && estimate!.input.text > 900, "and says nothing about how long the conversation is");
});

test("words of a reply are an answer too: a user who goes on speaking after them has a new turn", limit, async (t) => {
  const { server, session, ear } = await talk(t, { turnDetection: "provider", silenceMs: 600 });
  server.words.push("Open Chrome", "and play some music.");
  server.replies.push({ say: "Certainly", ms: 0, endless: true }, { say: "At once.", ms: 0 });
  speak(session, 400);
  speak(session, 600, false);
  await ear.until("assistant-transcript");
  speak(session, 400);
  speak(session, 600, false);
  await ear.until("turn-end", 2);
  assert.equal(ear.all("interrupted").length, 1, "the page has shown those words and waits for the end of the turn");
  assert.deepEqual(ear.all("error"), []);
});

test("sound that Alibaba does not react to ends in an error, but a few stray frames do not", limit, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { session, ear } = await talk(t, { turnDetection: "provider" });
  speak(session, 200, false);
  t.mock.timers.tick(20_000);
  assert.deepEqual(ear.events, []);
  speak(session, 600, false);
  t.mock.timers.tick(20_000);
  assert.deepEqual(ear.course, ["error", "turn-end"]);
});

test("a new reply means that the old one is over, even when that was never confirmed", limit, async (t) => {
  const { server, session, ear } = await talk(t, { turnDetection: "provider", silenceMs: 600 });
  server.replies.push({ endless: true });
  speak(session, 400);
  speak(session, 600, false);
  await ear.until("audio");
  server.say("input_audio_buffer.speech_started", { audio_start_ms: 0, item_id: "item_2" });
  server.say("input_audio_buffer.committed", { item_id: "item_2" });
  // Not even the new reply has to say who it is.
  server.say("response.created", { response: { status: "in_progress" } });
  server.say("response.audio.delta", { response_id: "resp_2", delta: "AAAA" });
  server.say("response.done", { response: { id: "resp_2", status: "completed", usage: { input_tokens: 336, output_tokens: 41, input_tokens_details: null } } });
  await ear.until("turn-end", 2);
  assert.deepEqual(ear.course.slice(-7), ["assistant-transcript", "usage", "interrupted", "turn-end", "audio", "usage", "turn-end"]);
});

// -- What comes without an id, or with another one ----------------------------------------------

test("an ending without an id belongs to the running reply, but a cancellation without one does not", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ until: new Promise(() => {}) });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio", 2);
  await settle();
  server.say("response.done", { response: { status: "cancelled", status_details: { type: "cancelled", reason: "turn_detected" }, usage: { input_tokens: 20, output_tokens: 0 } } });
  server.say("response.audio.delta", { delta: "AAAA" });
  await ear.until("audio", 3);
  assert.deepEqual(ear.course.slice(-2), ["usage", "audio"], "it was counted, and the reply goes on");
  server.say("response.done", { response: { status: "completed", usage: { input_tokens: 336, output_tokens: 41 } } });
  await ear.until("turn-end");
  assert.deepEqual(ear.all("usage").map(([u]) => [u.input.text, u.estimated]), [[20, undefined], [336, undefined]]);
  assert.deepEqual([ear.all("interrupted").length, ear.all("turn-end").length], [0, 1]);
});

test("a reply that goes on under a new id is still the same turn", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ until: new Promise(() => {}) });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio", 2);
  const first = server.replyId;
  server.say("response.created", { response: { id: "resp_2", status: "in_progress" } });
  server.say("response.audio.delta", { response_id: "resp_2", delta: "AAAA" });
  server.say("response.done", { response: { id: first, status: "completed", usage: { input_tokens: 336, output_tokens: 41 } } });
  server.say("response.done", { response: { id: "resp_2", status: "completed", usage: { input_tokens: 377, output_tokens: 5 } } });
  await ear.until("turn-end");
  assert.equal(ear.all("audio").length, 3);
  assert.deepEqual(ear.all("usage").map(([u]) => u.input.text), [336, 377]);
  await settle();
  assert.equal(ear.all("turn-end").length, 1);
});

// -- Typing, context and special cases ----------------------------------------------------------

test("typed words are answered, and new context keeps the character prompt", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  session.updateContext("The PC is offline.");
  session.updateContext("It is raining.");
  session.sendText("What can you do?");
  await ear.until("turn-end");
  assert.deepEqual(server.got[1]!.session, { instructions: "You are Sterling.\n\nThe PC is offline." });
  assert.deepEqual(server.got[2]!.session, { instructions: "You are Sterling.\n\nThe PC is offline.\n\nIt is raining." });
  assert.deepEqual(server.got[3]!.item, { type: "message", role: "user", content: [{ type: "input_text", text: "What can you do?" }] });
  assert.equal(server.got[4]!.type, "response.create");
});

test("a turn that is too short is filled up with silence", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  session.commitUserTurn();
  await ear.until("turn-end");
  session.sendAudio(frame());
  session.commitUserTurn();
  await ear.until("turn-end", 2);
  assert.deepEqual(server.turns, [3_200, 3_200]);
});

test("through OpenRouter, the reply is asked for without waiting", limit, async (t) => {
  const { server, session, ear } = await talkThrough(t);
  speak(session, 400);
  session.commitUserTurn();
  await server.until(() => server.asked.includes("response.create"));
  assert.ok(!server.sent.includes("input_audio_buffer.committed"));
  await ear.until("turn-end");
  assert.equal(server.asked.length, 3, "and it is asked for only once");
});

test("a request that is refused because an old reply is running is made again", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.busy = true;
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("turn-end");
  assert.deepEqual(server.asked.slice(1), ["input_audio_buffer.commit", "response.create", "response.create"]);
  assert.deepEqual(ear.all("error"), []);
});

test("a transcript that comes after the reply is kept, unless the next turn has begun", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.words.push("First.", "Second.", "Third.");
  for (const [text, next] of [["First.", false], ["Second.", true]] as const) {
    const late = Promise.withResolvers<void>();
    server.transcriptsAfter = late.promise;
    speak(session, 400);
    session.commitUserTurn();
    await ear.until("turn-end", ear.all("turn-end").length + 1);
    if (next) speak(session, 400);
    late.resolve();
    await settle();
    assert.equal(ear.finals.includes(text), !next);
  }
});

test("a transcript that fails does not disturb the reply", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  speak(session, 400);
  session.commitUserTurn();
  server.say("conversation.item.input_audio_transcription.failed", { item_id: "item_x", content_index: 0, error: { code: "InternalError", message: "Transcription unavailable" } });
  await ear.until("turn-end");
  assert.deepEqual(ear.all("error"), [], "it has nothing to do with the model");
  assert.ok(ear.all("user-transcript").some(([words]) => words.includes("(could not be written down)")));
  assert.equal(ear.all("audio").length, 2);
});

// -- What can go wrong --------------------------------------------------------------------------

test("a refused key, an empty account and too many requests are told apart", limit, async (t) => {
  const { server, env } = await stage(t);
  const provider = createQwenProvider(candidate, env);
  const denied = "Access denied, please make sure your account is in good standing.";
  const tooFast = "Requests rate limit exceeded, please try again later.";
  const cases: [status: number, body: unknown, kind: string, code: string][] = [
    [401, { code: "InvalidApiKey", message: `API-key ${KEY} is blocked.` }, "auth", "InvalidApiKey"],
    [403, { error: { code: "Endpoint.AccessDenied", message: "Workspace endpoint access denied." } }, "auth", "Endpoint.AccessDenied"],
    [400, { code: "Arrearage", message: denied }, "quota", "Arrearage"],
    [403, { code: "AllocationQuota.FreeTierOnly", message: "The free tier of the model has been exhausted." }, "quota", "AllocationQuota.FreeTierOnly"],
    [429, { code: "BudgetLimitExceeded", message: "The budget configured in Budget Management has been exhausted." }, "quota", "BudgetLimitExceeded"],
    [429, { code: "Throttling.RateQuota", message: tooFast }, "rate_limit", "Throttling.RateQuota"],
    // The page explains this one as tokens per minute, although it sounds like a bill.
    [429, { code: "Throttling.AllocationQuota", message: "Allocated quota exceeded, please increase your quota limit." }, "rate_limit", "Throttling.AllocationQuota"],
    [404, { code: "ModelNotFound", message: "Model can not be found." }, "refused", "ModelNotFound"],
    [503, "Server is shutting down", "other", "http_503"],
  ];
  for (const [status, body, kind, code] of cases) {
    server.refusal = { status, body };
    await assert.rejects(provider.connect(settings), (error: Error & { kind?: string; code?: string; fatal?: boolean }) => {
      assert.deepEqual([error.kind, error.code, error.fatal], [kind, code, true]);
      assert.doesNotMatch(error.message, /sk-|undefined|\[object/);
      return true;
    });
  }
  // The documented way to refuse a connection that was made too soon. The second reason is the one from
  // above, which comes without its code here.
  server.refusal = null;
  for (const reason of [tooFast, "Allocated quota exceeded, please increase your quota limit."]) {
    server.goodbye = [1007, reason];
    await assert.rejects(provider.connect(settings), { kind: "rate_limit", code: "close_1007" });
  }
  assert.equal(server.got.length, 0);
  await server.until(() => server.open === 0);
});

test("settings that are refused, and a provider that never gets ready, end the wait", limit, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { server, env } = await stage(t);
  const provider = createQwenProvider(candidate, env);
  server.silent = true;
  let opening = provider.connect(settings);
  await server.until(() => server.connections === 1);
  server.silent = false;
  server.say("error", { error: { type: "invalid_request_error", message: "Voice 'Andre' is not supported" } });
  await assert.rejects(opening, { kind: "refused", message: "Alibaba does not know this voice. Choose another one." });

  server.silent = true;
  opening = provider.connect(settings);
  await server.until(() => server.connections === 2);
  await settle();
  t.mock.timers.tick(14_000);
  await assert.rejects(opening, { kind: "timeout", code: "not_ready" });
  // No connection is left behind.
  await server.until(() => server.open === 0);
});

test("a reply that fails ends the turn with a reason, and the session goes on when it can", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push(
    { fault: { code: "Throttling.AllocationQuota", message: "Allocated quota exceeded, please increase your quota limit." } },
    {},
    { fault: { code: "Arrearage", message: "Access denied, please make sure your account is in good standing." } },
  );
  for (let turn = 1; turn <= 3; turn++) {
    speak(session, 400);
    session.commitUserTurn();
    await ear.until("turn-end", turn);
  }
  assert.deepEqual(ear.all("error").map(([e]) => [e.kind, e.fatal]), [["rate_limit", false], ["quota", true]]);
  assert.deepEqual(ear.course.slice(-3), ["error", "turn-end", "closed"]);
  assert.equal(ear.all("usage").length, 1, "a reply that never began is not charged");
});

test("a request that is refused without an id ends the turn, and any other kind of fault ends the session", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  // A cancellation came just before. It was confirmed, so the refusal cannot be about that.
  server.replies.push({ endless: true });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  session.cancelReply(0);
  await ear.until("turn-end");

  await refuse(server, session, { code: "invalid_value", param: "session.tools" });
  await ear.until("turn-end", 2);
  const [refused] = ear.all("error")[0]!;
  assert.deepEqual([refused.kind, refused.code, refused.fatal], ["protocol", "invalid_value", false]);
  assert.match(refused.message, /session\.tools/);
  assert.doesNotMatch(refused.message, /secret/);
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("turn-end", 3);
  assert.equal(ear.all("error").length, 1, "the next turn is as good as any");

  // Recorded word for word. The service closed the session after it.
  server.say("error", { error: { code: "InternalError", message: "Internal service error: previous item id does not exist: item_ZZ1uMp72iB3IHnyWw2bOn" } });
  await ear.until("closed");
  assert.deepEqual(ear.course.slice(-2), ["error", "closed"]);
  assert.deepEqual([ear.all("error")[1]![0].kind, ear.all("error")[1]![0].fatal], ["other", true]);
});

test("a connection that breaks in the middle of a turn ends the turn and the session", limit, async (t) => {
  const { server, session, ear } = await talk(t);
  server.replies.push({ endless: true });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  server.drop();
  await ear.until("closed");
  assert.deepEqual(ear.course.slice(-4), ["usage", "error", "turn-end", "closed"]);
  assert.deepEqual(ear.all("error").map(([e]) => [e.kind, e.code, e.fatal]), [["network", "close_1006", true]]);
  assert.equal(ear.all("usage")[0]![0].estimated, true, "what was generated is charged, and nobody sends the numbers");
  const before = ear.events.length;
  session.sendAudio(frame());
  session.commitUserTurn();
  session.cancelReply(0);
  await settle();
  assert.equal(ear.events.length, before);
});

test("a session that Alibaba ends between two turns is closed with the reason", limit, async (t) => {
  const { server, ear } = await talk(t);
  server.end(1007, "Access denied, please make sure your account is in good standing.");
  await ear.until("closed");
  assert.deepEqual(ear.course, ["error", "closed"]);
  const [error] = ear.all("error")[0]!;
  assert.deepEqual([error.kind, error.code, error.fatal], ["quota", "close_1007", true]);
  assert.deepEqual(ear.all("closed"), [[error.message]]);
});

test("closing in the middle of a reply is final, and leaves nothing open", limit, async (t) => {
  const { server, env } = await stage(t);
  const inUse = (): string[] => process.getActiveResourcesInfo().filter((name) => name === "Timeout" || name === "TCPSocketWrap");
  // The test before this one may still be hanging up.
  while (inUse().length > 0) await breath();
  const session = await createQwenProvider(candidate, env).connect(settings);
  const ear = new Ear(session);
  server.replies.push({ endless: true });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  const heard = ear.events.length;
  await Promise.all([session.close(), session.close()]);
  await settle();
  assert.equal(ear.events.length, heard);
  assert.equal(server.open, 0);
  assert.deepEqual(inUse(), []);
  server.check();
});

test("the health check connects, asks for nothing, and hangs up", limit, async (t) => {
  const { server, env } = await stage(t);
  assert.deepEqual(await createQwenProvider(candidate, env).health(), { ok: true, detail: `The key works, and Alibaba offers ${MODEL}.` });
  assert.deepEqual([server.connections, server.got.length, server.open], [1, 0, 0]);

  const wrong = await createQwenProvider(candidate, { ...env, DASHSCOPE_API_KEY: "sk-wrong" }).health();
  assert.equal(wrong.ok, false);
  assert.match(wrong.detail, /refused the key/);
  assert.doesNotMatch(wrong.detail, /sk-wrong/);
  const away = await createQwenProvider(candidate, { ...env, DASHSCOPE_REALTIME_URL: "ws://127.0.0.1:1/" }).health();
  assert.match(away.detail, /could not reach Alibaba \(ECONNREFUSED\)/);
  assert.deepEqual(await createQwenProvider(candidate, {}).health(), { ok: false, detail: "DASHSCOPE_WORKSPACE_ID is not set on the server." });
});

test("the address is made from the workspace, which cannot lead the key astray", limit, async (t) => {
  const { server } = await stage(t);
  const address = server.url.replace("/realtime", "/{workspace}");
  const lab: Candidate = { ...candidate, options: { ...candidate.options, address } };
  const connect = (workspace: string): Promise<VoiceSession> =>
    createQwenProvider(lab, { DASHSCOPE_API_KEY: KEY, DASHSCOPE_WORKSPACE_ID: workspace }).connect(settings);
  const session = await connect("realtime");
  await session.close();
  server.check();
  await assert.rejects(connect("elsewhere.example/"), /only hold letters, digits and hyphens/);
  assert.equal(server.connections, 1);
});

// -- The stand-in itself ------------------------------------------------------------------------

test("the stand-in notices messages that break the documentation", limit, async (t) => {
  const { server } = await stage(t);
  const socket = new WebSocket(`${server.url}?model=${MODEL}`, { headers: { Authorization: `Bearer ${KEY}` } });
  await new Promise((resolve) => socket.once("message", resolve));
  const update = (session: object): object => ({ type: "session.update", session });
  const flat = { type: "function", name: "app_open", parameters: { type: "object" } };
  const audio = Buffer.alloc(640).toString("base64");
  const cases: [message: object, problem: RegExp][] = [
    [{ type: "input_audio_buffer.append", audio }, /came before session\.updated/],
    [update({ voice: "Andre" }), /session\.voice is not documented/],
    [update({ tools: [flat] }), /tools\[0\]\.function is missing/],
    [update({ tool_choice: "auto" }), /tool_choice is not documented/],
    [update({ enable_search: true }), /enable_search is true/],
    [update({ audio: { output: { format: { type: "pcm", sample_rate: 16_000 } } } }), /sample_rate is 16000/],
    [update({ turn_detection: { type: "server_vad", silence_duration_ms: 100 } }), /not between 200 and 6000/],
    [update({ turn_detection: { type: "server_vad", create_response: true } }), /create_response is not documented/],
    [{ type: "conversation.item.truncate", item_id: "x" }, /truncate is not documented/],
    [update({ turn_detection: null }), /^$/],
    [{ type: "response.create" }, /without anything to answer/],
    [{ type: "input_audio_buffer.append", audio: "%%" }, /not 16-bit sound/],
    [{ type: "input_audio_buffer.append", audio }, /^$/],
    [{ type: "input_audio_buffer.commit" }, /a commit of 640 bytes/],
    [update({ input_audio_transcription: null }), /cannot change once sound was sent/],
    [{ type: "conversation.item.create", item: { type: "function_call_output", call_id: "call_1", output: "{}" } }, /not waiting for one/],
    [{ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "text", text: "Hi" }] } }, /content\[0\]\.type is "text"/],
    [{ type: "response.create", response: { modalities: ["text"] } }, /response\.create\.response is not documented/],
  ];
  for (const [message, problem] of cases) {
    const count = server.got.length + 1;
    server.problems.length = 0;
    socket.send(JSON.stringify(message));
    await server.until(() => server.got.length === count);
    assert.match(server.problems.join("; "), problem, JSON.stringify(message));
  }
  socket.terminate();
});

// ---------------------------------------------------------------------------------------------
// The same model through OpenRouter
// ---------------------------------------------------------------------------------------------

const passedOn = loadCandidates().find((c) => c.id === "qwen-realtime")!;

/** Candidate A as it is really used: OpenRouter passes the model on. */
async function talkThrough(t: TestContext, options: Partial<VoiceSessionOptions> = {}): Promise<{ server: QwenServer; session: VoiceSession; ear: Ear }> {
  const server = await QwenServer.start("OpenRouter");
  server.words.push("Open Chrome.", "And Paint.");
  const lab: Candidate = { ...passedOn, options: { ...passedOn.options, address: server.url } };
  const session = await createQwenProvider(lab, { OPENROUTER_API_KEY: OPENROUTER_KEY }).connect({ ...settings, ...options });
  t.after(async () => {
    await session.close();
    server.close();
    server.check();
  });
  return { server, session, ear: new Ear(session) };
}

test("through OpenRouter, the settings have the names that it asks for", limit, async (t) => {
  const { server, session } = await talkThrough(t);
  assert.deepEqual(server.got[0]!.session, {
    type: "realtime",
    instructions: "You are Sterling.",
    output_modalities: ["audio"],
    audio: {
      input: { format: { type: "audio/pcm", rate: 16_000 }, turn_detection: null },
      output: { format: { type: "audio/pcm", rate: 24_000 }, voice: "Andre" },
    },
    tools: [{ type: "function", ...settings.tools[0] }],
    tool_choice: "auto",
  });
  session.updateContext("The user has 5 minutes left.");
  await server.until(() => server.got.length === 2);
  assert.deepEqual(server.got[1]!.session, { type: "realtime", instructions: "You are Sterling.\n\nThe user has 5 minutes left." });

  const other = await talkThrough(t, { turnDetection: "provider", silenceMs: 600 });
  const { input } = other.server.got[0]!.session!["audio"] as { input: object };
  assert.deepEqual(input, { format: { type: "audio/pcm", rate: 16_000 }, turn_detection: { type: "server_vad", silence_duration_ms: 600 } });
});

test("through OpenRouter, a turn with a tool runs as it does at Alibaba", limit, async (t) => {
  const { server, session, ear } = await talkThrough(t);
  server.replies.push({ calls: [["app_open", '{"name":"Chrome"}']] }, { say: "Chrome is open.", ms: 300 });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("tool-call");
  session.sendToolResult(ear.all("tool-call")[0]![0].callId, opened);
  await ear.until("turn-end");
  assert.deepEqual(server.asked, ["session.update", "input_audio_buffer.commit", "response.create", "conversation.item.create", "response.create"]);
  assert.ok(server.sent.includes("response.output_audio.delta") && !server.sent.includes("response.audio.delta"));
  assert.equal(ear.all("audio").reduce((sum, [bytes]) => sum + bytes.length, 0), 300 * 48);
  assert.deepEqual(ear.finals, ["Open Chrome.", "Chrome is open."]);
  assert.deepEqual(ear.all("usage").map(([u]) => u.model), [passedOn.model, passedOn.model]);
  for (const [usage] of ear.all("usage")) assert.ok(costUsd(usage, loadPrices()) > 0);
  assert.equal(ear.all("turn-end").length, 1);
  assert.deepEqual(ear.all("error"), []);
});

test("through OpenRouter, talking over a reply stops it, and the next turn has its own words", limit, async (t) => {
  const { server, session, ear } = await talkThrough(t);
  server.replies.push({ say: "It was a dark and stormy night.", endless: true }, { say: "Very well." });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("audio");
  session.cancelReply(40);
  const played = ear.all("audio").length;
  await ear.until("turn-end");
  assert.equal(server.asked.at(-1), "response.cancel");
  assert.deepEqual([ear.all("audio").length, ear.all("interrupted").length], [played, 1]);
  speak(session, 300);
  session.commitUserTurn();
  await ear.until("turn-end", 2);
  assert.deepEqual(ear.all("user-transcript").at(-1), ["And Paint.", true]);
  assert.deepEqual(ear.all("error"), []);
});

test("OpenRouter's reasons for refusing a connection are given in plain words", limit, async (t) => {
  const server = await QwenServer.start("OpenRouter");
  t.after(() => server.close());
  const provider = createQwenProvider({ ...passedOn, options: { ...passedOn.options, address: server.url } }, { OPENROUTER_API_KEY: OPENROUTER_KEY });
  const body = (code: number, realtime_error_code?: string): object =>
    ({ error: { code, message: "secret words", ...(realtime_error_code ? { metadata: { realtime_error_code } } : {}) } });
  const cases: [status: number, body: unknown, kind: string, words: RegExp][] = [
    [401, body(401), "auth", /refused the key/],
    [402, body(402), "quota", /balance is too low/],
    [403, body(403), "refused", /does not let this key/],
    [404, body(404), "refused", /does not offer this voice model/],
    [429, body(429, "session_limit_reached"), "rate_limit", /are taken/],
    [429, body(429, "rate_limited"), "rate_limit", /held back|holding this account back/],
    [429, body(429), "rate_limit", /20 new voice conversations a minute/],
    // Codes of its own that its page does not name. The status still tells what is wrong.
    [401, body(401, "invalid_api_key"), "auth", /refused the key/],
    [402, body(402, "insufficient_credits"), "quota", /balance is too low/],
    [404, body(404, "model_not_found"), "refused", /does not offer this voice model/],
    [503, body(503, "provider_unavailable"), "other", /no free place/],
    [500, "<html>secret words</html>", "other", /OpenRouter's service had a fault of its own/],
    [418, "<html>secret words</html>", "other", /OpenRouter refused the connection \(HTTP 418\)/],
  ];
  for (const [status, answer, kind, words] of cases) {
    server.refusal = { status, body: answer };
    const why = await provider.connect(settings).then(() => null, (error: Error & { kind: string; fatal: boolean }) => error);
    assert.ok(why, `${status} was let in`);
    assert.deepEqual([why.kind, why.fatal], [kind, true], why.message);
    assert.match(why.message, words);
    assert.doesNotMatch(why.message, /secret|sk-or/);
  }
  server.refusal = null;
  assert.deepEqual(await provider.health(), { ok: true, detail: `The key works, and OpenRouter offers ${passedOn.model}.` });
  assert.deepEqual(await createQwenProvider(passedOn, {}).health(), { ok: false, detail: "OPENROUTER_API_KEY is not set on the server." });
});

test("OpenRouter's reasons for ending a session are given in plain words", limit, async (t) => {
  const cases: [code: number, reason: string, kind: string, words: RegExp][] = [
    [1000, "idle_timeout", "timeout", /nobody had spoken/],
    [1000, "max_session_duration", "timeout", /after 30 minutes/],
    [1008, "budget_exhausted", "quota", /balance is too low/],
    [1008, "access_revoked", "refused", /rules for this key/],
    [1011, "relay_error", "other", /fault of its own/],
    [1012, "server_restart", "other", /restarted its service/],
    [1006, "", "network", /connection to OpenRouter ended/],
  ];
  for (const [code, reason, kind, words] of cases) {
    const { server, ear } = await talkThrough(t);
    if (code === 1006) server.drop();
    else server.end(code, reason);
    await ear.until("closed");
    const [why] = ear.all("error")[0]!;
    assert.deepEqual([why.kind, why.fatal, ear.all("error").length], [kind, true, 1], reason);
    assert.match(why.message, words);
  }
});

test("in the middle of a conversation, a number for a code is understood, and an unreadable message ends only this conversation", limit, async (t) => {
  const broke = await talkThrough(t);
  broke.server.say("error", { error: { code: 402, message: "secret words" } });
  await broke.ear.until("closed");
  assert.deepEqual(broke.ear.all("error").map(([e]) => [e.kind, e.code, e.fatal]), [["quota", "402", true]]);
  assert.match(broke.ear.all("error")[0]![0].message, /balance is too low/);

  const odd = await talkThrough(t);
  odd.server.replies.push({ say: "It was a dark and stormy night.", endless: true });
  speak(odd.session, 400);
  odd.session.commitUserTurn();
  await odd.ear.until("audio");
  odd.server.say("response.audio.delta", { response_id: odd.server.replyId, delta: 5 });
  await odd.ear.until("closed");
  assert.deepEqual(odd.ear.all("error").map(([e]) => [e.kind, e.code, e.fatal]), [["protocol", "unreadable", true]]);
});

test("a setting that OpenRouter leaves out changes nothing, and one that it turns down is the lab's own fault", limit, async (t) => {
  const { server, session, ear } = await talkThrough(t);
  server.say("error", { error: { type: "invalid_request_error", code: "session_option_ignored", param: "session.audio.input.turn_detection.threshold", message: "secret words" } });
  speak(session, 400);
  session.commitUserTurn();
  await ear.until("turn-end");
  assert.deepEqual(ear.all("error"), []);
  server.say("error", { error: { type: "invalid_request_error", code: "unsupported_option", param: "session.speed", message: "secret words" } });
  await ear.until("error");
  assert.deepEqual(ear.all("error")[0], [{
    kind: "protocol", code: "unsupported_option", message: "OpenRouter did not accept something the lab sent (session.speed). This is a fault in the lab. Please report it.", fatal: false,
  }]);
});
