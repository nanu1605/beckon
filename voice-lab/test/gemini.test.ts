import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { loadCandidates, loadPrices } from "../src/config.ts";
import { loadCatalogue } from "../src/content/load.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../src/contract.ts";
import type { Candidate, ProviderError, ProviderUsage, ToolCall, ToolResult, TurnDetection, VoiceProvider, VoiceSession } from "../src/contract.ts";
import { costUsd } from "../src/cost.ts";
import { createGeminiProvider } from "../src/providers/gemini.ts";
import { toolDefinitions } from "../src/tools.ts";
import { CUT_SHORT, RECORDED, startGemini, type Behaviour, type GeminiLine, type GeminiStandIn } from "./standins/gemini-server.ts";

const KEY = "not-a-real-key";
const TOOLS = toolDefinitions(loadCatalogue());
const REPLY = ["assistant: Hello to", "audio 1", "assistant: Hello to you.", "assistant said: Hello to you.", "usage", "turn-end"];
const DONE: ToolResult = { ok: true, code: "done", summary: "Chrome is open.", data: {}, undo_id: null };

const candidate = (options: Record<string, unknown>): Candidate => ({ ...loadCandidates().find((c) => c.id === "gemini-live")!, options });

/** A connected session, and a readable log of everything it said. */
class Lab {
  readonly google: GeminiStandIn;
  readonly session: VoiceSession;
  /** Pieces of sound in a row are one entry, with the number of the question they answer. */
  readonly log: string[] = [];
  readonly soundMs: Record<number, number> = {};
  readonly usage: ProviderUsage[] = [];
  readonly calls: ToolCall[] = [];
  readonly errors: ProviderError[] = [];

  constructor(google: GeminiStandIn, session: VoiceSession) {
    this.google = google;
    this.session = session;
    session.on("audio", (frame) => {
      const reply = new DataView(frame.buffer, frame.byteOffset).getInt16(0, true);
      if (this.log.at(-1) !== `audio ${reply}`) this.log.push(`audio ${reply}`);
      this.soundMs[reply] = (this.soundMs[reply] ?? 0) + frame.length / 48;
    });
    session.on("user-transcript", (text, final) => this.log.push(`user${final ? " said" : ""}: ${text}`));
    session.on("assistant-transcript", (text, final) => this.log.push(`assistant${final ? " said" : ""}: ${text}`));
    session.on("tool-call", (call) => (this.calls.push(call), this.log.push(`call ${call.name}`)));
    session.on("usage", (usage) => (this.usage.push(usage), this.log.push(usage.estimated ? "usage (estimated)" : "usage")));
    session.on("error", (error) => (this.errors.push(error), this.log.push(`error ${error.kind}${error.fatal ? " (fatal)" : ""}`)));
    session.on("interrupted", () => this.log.push("interrupted"));
    session.on("turn-end", () => this.log.push("turn-end"));
    session.on("closed", (reason) => this.log.push(`closed: ${reason}`));
  }

  get line(): GeminiLine {
    return this.google.lines[0]!;
  }

  /** Frames as the page sends them, except that nobody waits for the clock. */
  speak(ms: number, loudness = 8000): void {
    const frame = new Uint8Array(new Int16Array(320).fill(loudness).buffer);
    for (let i = 0; i < ms / 20; i++) this.session.sendAudio(frame);
  }

  ask(ms = 300): void {
    this.speak(ms);
    this.session.commitUserTurn();
  }

  /** Waits until the log holds this many entries that start with the text. */
  async until(entry: string, times = 1): Promise<void> {
    await until(() => this.log.filter((e) => e.startsWith(entry)).length >= times, () => `"${entry}" (${times}) did not come. Log: ${JSON.stringify(this.log)}. Faults: ${JSON.stringify(this.google.faults)}`);
  }

  async arrived(...expected: string[]): Promise<void> {
    await until(() => this.line.got.length >= expected.length, () => `Google only got ${JSON.stringify(this.line.got)}`);
    assert.deepEqual(this.line.got, expected);
  }
}

async function until(done: () => boolean, complaint: () => string): Promise<void> {
  const limit = performance.now() + 3000;
  while (!done()) {
    if (performance.now() > limit) assert.fail(complaint());
    await sleep(2);
  }
}

interface Setting extends Behaviour {
  turns?: TurnDetection;
  options?: Record<string, unknown>;
}

const connect = (standIn: GeminiStandIn, turns: TurnDetection = "client", options: Record<string, unknown> = {}): Promise<VoiceSession> =>
  createGeminiProvider(candidate({ address: standIn.address, ...options }), { GEMINI_API_KEY: KEY }).connect({
    instructions: "You are Sterling.", voice: "Charon", tools: TOOLS, inputFormat: INPUT_FORMAT, outputFormat: OUTPUT_FORMAT, turnDetection: turns,
    ...(turns === "provider" ? { silenceMs: 600 } : {}),
  });

/** The stand-in, which has nothing to complain about when the test is over. */
async function google(t: TestContext, behaviour: Behaviour = {}): Promise<GeminiStandIn> {
  const standIn = await startGemini({ key: KEY, ...behaviour });
  t.after(async () => {
    await standIn.close();
    assert.deepEqual(standIn.faults, []);
  });
  return standIn;
}

async function lab(t: TestContext, { turns, options, ...behaviour }: Setting = {}): Promise<Lab> {
  const standIn = await google(t, behaviour);
  const l = new Lab(standIn, await connect(standIn, turns, options));
  t.after(() => l.session.close());
  return l;
}

const tokens = (input: Partial<ProviderUsage["input"]>, output: Partial<ProviderUsage["output"]>): ProviderUsage => ({
  model: "gemini-live-1",
  input: { text: 0, audio: 0, image: 0, cached_text: 0, cached_audio: 0, ...input },
  output: { text: 0, audio: 0, ...output },
});

test("the stand-in is as strict as the reference: wrong fields, wrong places and a wrong order are noticed", async (t) => {
  const setup = { model: "models/gemini-live-1", generationConfig: {}, realtimeInputConfig: { automaticActivityDetection: { disabled: true } } };
  const start = { realtimeInput: { activityStart: {} } };
  const sound = (ms: number, mimeType = "audio/pcm;rate=16000"): object => ({ realtimeInput: { audio: { data: Buffer.alloc(ms * 32).toString("base64"), mimeType } } });
  const tool = (declaration: object): object => ({ setup: { ...setup, tools: [{ functionDeclarations: [{ name: "app_open", description: "", ...declaration }] }] } });
  const wrong: [messages: object[], RegExp][] = [
    [[start], /realtimeInput came before the setup/],
    [[{ setup }, { setup }], /setup came a second time/],
    [[{ setup: { ...setup, model: "gemini-live-1" } }], /setup\.model is not one of/],
    [[{ setup: { ...setup, speechConfig: {} } }], /setup\.speechConfig does not exist/],
    [[{ setup: { ...setup, contextWindowCompression: { slidingWindow: { targetTokens: 8000 } } } }], /targetTokens is not a whole number written as text/],
    [[{ setup: { ...setup, realtimeInputConfig: { automaticActivityDetection: { disabled: true, silenceDurationMs: 600 } } } }], /off and tuned at the same time/],
    [[tool({ parameters: { type: "object" } })], /parameters\.type is not one of/],
    [[tool({ parametres: {} })], /parametres does not exist/],
    [[{ setup }, sound(20)], /outside an activity/],
    [[{ setup }, start, start], /twice without an end/],
    [[{ setup }, start, sound(20, "audio/pcm")], /mimeType is not one of/],
    [[{ setup }, start, sound(1000)], /pieces of 1000 ms/],
    [[{ setup }, { realtimeInput: { activityEnd: {} } }], /without a start/],
    [[{ setup }, { realtimeInput: { audioStreamEnd: true } }], /only allowed when automatic detection is on/],
    [[{ setup }, { ...start, clientContent: {} }], /exactly one thing/],
    [[{ setup }, { clientContent: { turns: [{ role: "model", parts: [{ text: "Paris" }] }] } }], /role is not one of user/],
    [[{ setup }, { toolResponse: { functionResponses: [{ id: "fc_1", name: "app_open", response: {} }] } }], /this call is not open/],
  ];
  const standIn = await startGemini();
  t.after(() => standIn.close());
  for (const [messages, complaint] of wrong) {
    const socket = new WebSocket(`${standIn.address}//ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`);
    const next = (event: "open" | "message"): Promise<unknown> => new Promise((resolve) => socket.once(event, resolve));
    await next("open");
    for (const message of messages) {
      socket.send(JSON.stringify(message));
      if (message !== messages.at(-1)) await Promise.race([next("message"), sleep(20)]);
    }
    await until(() => standIn.faults.length > 0, () => `nobody noticed ${JSON.stringify(messages).slice(0, 200)}`);
    assert.match(standIn.faults.splice(0).join("; "), complaint);
    socket.terminate();
  }
});

// -- Plain turns --------------------------------------------------------------------------------------

test("the setup is what Google's pages ask for", async (t) => {
  const setup = (await lab(t)).line.setup!;
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Charon");
  assert.equal(setup.generationConfig.thinkingConfig, undefined);
  assert.match(setup.systemInstruction.parts[0]!.text, /^You are Sterling\.\n\n.*British accent.*Hindi/);
  assert.deepEqual(setup.realtimeInputConfig, { automaticActivityDetection: { disabled: true } });
  assert.deepEqual([setup.inputAudioTranscription, setup.outputAudioTranscription], [{}, {}]);
  assert.deepEqual(setup.contextWindowCompression, { slidingWindow: {} }, "without this a session ends after 15 minutes");
  const tools = setup.tools!.flatMap((t) => t.functionDeclarations);
  assert.equal(tools.length, TOOLS.length);
  assert.ok(tools.every((t) => t.behavior === "BLOCKING"), "the model must wait for the result");
  assert.equal(tools.find((t) => t.name === "app_open")!.parameters!.type, "OBJECT");
  assert.equal(tools.find((t) => t.name === "system_lock")!.parameters, undefined);
});

test("a spoken turn, from the first frame to the bill", async (t) => {
  const l = await lab(t, {
    answer: async (say) => {
      await say.send({ serverContent: { interimInputTranscription: { text: "Say hell" } } });
      await say.send({ serverContent: { inputTranscription: { text: " Say hello." } } });
      await say.words("Hello to ");
      await say.sound(1160);
      await say.words("you.");
      await say.end(RECORDED.plain);
    },
  });
  l.speak(20);
  await l.arrived("activityStart", "audio"); // one frame alone is not held back
  l.ask();
  await l.until("turn-end");
  await l.arrived("activityStart", "audio", "activityEnd");
  assert.deepEqual(l.log, [
    "user: Say hell", "user: Say hello.", "assistant: Hello to", "audio 1", "assistant: Hello to you.",
    "assistant said: Hello to you.", "usage", "user said: Say hello.", "turn-end",
  ]);
  assert.equal(l.soundMs[1], 1160, "the empty bytes at the start are not sound");
  assert.deepEqual(l.usage, [tokens({ text: 71 }, { text: 32, audio: 29 })]);
  assert.equal(costUsd(l.usage[0]!, loadPrices()).toFixed(8), ((71 * 0.75 + 32 * 4.5 + 29 * 12) / 1e6).toFixed(8));

  // The first frame after a finished turn starts the next one by itself.
  l.ask();
  await l.until("turn-end", 2);
  assert.deepEqual(l.line.got.slice(3), ["activityStart", "audio", "activityEnd"]);
});

test("usage is split by kind and by what was cached, and what Google leaves unexplained costs more, not less", async (t) => {
  const reports = [
    {
      promptTokenCount: 2000, cachedContentTokenCount: 1050, responseTokenCount: 120, thoughtsTokenCount: 40,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 1900 }, { modality: "AUDIO", tokenCount: 100 }],
      cacheTokensDetails: [{ modality: "TEXT", tokenCount: 1000 }, { modality: "AUDIO", tokenCount: 50 }],
      responseTokensDetails: [{ modality: "AUDIO", tokenCount: 120 }],
    },
    { promptTokenCount: 500, promptTokensDetails: [{ modality: "TEXT", tokenCount: 400 }], cachedContentTokenCount: 300, responseTokenCount: 10 },
  ];
  const l = await lab(t, { answer: async (say, { number }) => say.end(reports[number - 1]) });
  l.ask();
  await l.until("turn-end");
  l.ask();
  await l.until("turn-end", 2);
  assert.deepEqual(l.usage, [
    tokens({ text: 900, audio: 50, cached_text: 1000, cached_audio: 50 }, { text: 40, audio: 120 }),
    tokens({ text: 100, audio: 100, cached_text: 300 }, { audio: 10 }),
  ]);
});

test("what the user said may come in pieces and at any time, but not after the turn", async (t) => {
  const heard = (text: string): object => ({ serverContent: { inputTranscription: { text } } });
  const l = await lab(t, {
    answer: async (say, { number }) => {
      if (number === 2) return say.end();
      await say.sound(440);
      await say.send(heard("Chrome kholo"));
      await say.send(heard(" aur volume kam karo."));
      await say.words("<no speech>");
      await say.end();
      await say.send(heard(" Thanks."));
    },
  });
  l.ask();
  await l.until("turn-end");
  await sleep(20);
  l.ask();
  await l.until("turn-end", 2);
  assert.deepEqual(l.log, [
    "audio 1", "user: Chrome kholo", "user: Chrome kholo aur volume kam karo.", "usage", "user said: Chrome kholo aur volume kam karo.", "turn-end",
    "usage", "turn-end",
  ]);
});

test("typed words get an answer, also when they cut into a reply", async (t) => {
  const typed: string[][] = [];
  const l = await lab(t, {
    answer: async (say, question) => {
      typed.push(question.typed);
      await say.sound(question.number === 1 ? 60_000 : 440);
      await say.end();
    },
  });
  l.session.sendText("Open Chrome.");
  await l.until("audio 1");
  l.session.sendText("No, Firefox.");
  await l.until("turn-end", 2);
  assert.deepEqual(typed, [["Open Chrome."], ["No, Firefox."]]);
  await l.arrived("question", "question");
  assert.deepEqual(l.log, ["audio 1", "interrupted", "turn-end", "usage", "audio 2", "usage", "turn-end"]);
});

test("notes wait until nobody is speaking, because they would stop the reply", async (t) => {
  const typed: string[][] = [];
  const l = await lab(t, {
    answer: async (say, question) => {
      typed.push(question.typed);
      await say.sound(440);
      await say.end();
    },
  });
  l.session.updateContext("The PC is online.");
  l.speak(100);
  l.session.updateContext("Chrome is in front.");
  l.session.commitUserTurn();
  await l.until("audio 1");
  l.session.updateContext("The volume is at 30.");
  await l.until("turn-end");
  l.ask();
  await l.until("turn-end", 2);
  await l.arrived("note", "activityStart", "audio", "activityEnd", "note", "activityStart", "audio", "activityEnd");
  assert.deepEqual(typed, [["The PC is online."], ["Chrome is in front.", "The volume is at 30."]]);
  assert.equal(l.log.filter((e) => e === "interrupted").length, 0);
});

// -- Tools --------------------------------------------------------------------------------------------

test("one tool call: the model waits, gets the result, and the turn ends once", async (t) => {
  const l = await lab(t, {
    answer: async (say) => {
      await say.words("On it, sir.");
      await say.sound(440);
      await say.call({ name: "app_open", args: { name: "Chrome" } });
      await say.words("Chrome is ");
      await say.sound(880);
      await say.words("open.");
      await say.end(RECORDED.tool);
    },
  });
  l.ask();
  await l.until("call app_open");
  await sleep(20);
  assert.equal(l.log.at(-1), "call app_open", "nothing is over while the result is missing");
  assert.deepEqual(l.calls[0]!.arguments, { name: "Chrome" });
  l.session.sendToolResult(l.calls[0]!.callId, DONE);
  await l.until("turn-end");
  assert.deepEqual(l.line.toolAnswers, [[{ id: l.calls[0]!.callId, name: "app_open", response: DONE }]]);
  assert.deepEqual(l.log, [
    "assistant: On it, sir.", "audio 1", "assistant said: On it, sir.", "call app_open",
    "assistant: Chrome is", "audio 1", "assistant: Chrome is open.", "assistant said: Chrome is open.", "usage", "turn-end",
  ]);
  assert.deepEqual(l.usage, [tokens({ text: 316 }, { text: 12 + 258, audio: 64 })]);
});

test("two calls in one reply are answered together, whichever result comes first", async (t) => {
  const l = await lab(t, {
    answer: async (say) => {
      await say.call({ name: "app_open", args: { name: "Chrome" } }, { name: "system_lock" });
      await say.sound(440);
      await say.end();
    },
  });
  l.ask();
  await l.until("call system_lock");
  assert.deepEqual(l.calls.map((c) => c.arguments), [{ name: "Chrome" }, {}]);
  l.session.sendToolResult(l.calls[1]!.callId, { ...DONE, summary: "Locked." });
  await sleep(20);
  assert.ok(!l.line.got.includes("toolResponse"));
  l.session.sendToolResult(l.calls[0]!.callId, DONE);
  await l.until("turn-end");
  assert.deepEqual(l.line.toolAnswers.map((a) => a.map((r) => r.response["summary"])), [["Chrome is open.", "Locked."]]);
  assert.deepEqual(l.log, ["call app_open", "call system_lock", "audio 1", "usage", "turn-end"]);
});

test("two calls are answered together, too, when the result of the first is there at once or the second comes later", async (t) => {
  const l = await lab(t, {
    answer: async (say, { number }) => {
      if (number === 2) void say.call({ name: "app_open", args: { name: "Chrome" } });
      await say.call(...(number === 1 ? [{ name: "app_open", args: { name: "Chrome" } }] : []), { name: "system_lock" });
      await say.end();
    },
  });
  let wait = false;
  l.session.on("tool-call", async (call) => {
    if (wait) await sleep(30);
    l.session.sendToolResult(call.callId, DONE);
  });
  l.ask();
  await l.until("turn-end");
  wait = true;
  l.ask();
  await l.until("turn-end", 2);
  assert.deepEqual(l.line.toolAnswers.map((a) => a.map((r) => r.name)), [["app_open", "system_lock"], ["app_open", "system_lock"]]);
});

test("a call the user talks over is dropped, and so is its result", async (t) => {
  const l = await lab(t, {
    answer: async (say, { number }) => {
      if (number === 1) await say.call({ name: "app_open", args: { name: "Chrome" } });
      await say.end();
    },
  });
  l.ask();
  await l.until("call app_open");
  l.session.cancelReply(0);
  l.session.sendToolResult(l.calls[0]!.callId, DONE); // before Google has taken the call back
  await l.until("turn-end");
  l.session.sendToolResult(l.calls[0]!.callId, DONE); // and after
  l.ask();
  await l.until("turn-end", 2);
  await l.arrived("activityStart", "audio", "activityEnd", "activityStart", "audio", "activityEnd");
});

test("a call that Google takes back does not keep the turn open", async (t) => {
  const l = await lab(t, {
    answer: async (say) => {
      void say.call({ name: "app_open", args: { name: "Chrome" } });
      await say.send({ toolCallCancellation: { ids: ["fc_1"] } });
      await say.end();
    },
  });
  l.ask();
  await l.until("turn-end");
  assert.equal(l.calls[0]!.callId, "fc_1");
  l.session.sendToolResult("fc_1", DONE);
  await sleep(20);
  await l.arrived("activityStart", "audio", "activityEnd");
});

test("above the lowest thinking level tools do not block, and a sentence in between is not the end", async (t) => {
  const l = await lab(t, {
    options: { thinking_level: "low" },
    answer: async (say) => {
      await say.words("Let me check.");
      await say.sound(440);
      await say.end(RECORDED.plain, { interactionStatus: "IN_PROGRESS" });
      await say.call({ name: "app_open", args: { name: "Chrome" } });
      await say.words("It is open.");
      await say.sound(440);
      await say.end(RECORDED.tool, { interactionStatus: "IDLE" });
    },
  });
  assert.equal(l.line.setup!.generationConfig.thinkingConfig!.thinkingLevel, "LOW");
  assert.ok(l.line.setup!.tools![0]!.functionDeclarations.every((t) => t.behavior === "NON_BLOCKING"));
  l.session.on("tool-call", (call) => void sleep(20).then(() => l.session.sendToolResult(call.callId, DONE)));
  l.ask();
  await l.until("turn-end");
  assert.deepEqual(l.log, [
    "assistant: Let me check.", "audio 1", "assistant said: Let me check.", "usage", "call app_open",
    "assistant: It is open.", "audio 1", "assistant said: It is open.", "usage", "turn-end",
  ]);

  const wrong = createGeminiProvider(candidate({ thinking_level: "highest" }), { GEMINI_API_KEY: KEY });
  await assert.rejects(wrong.connect({} as never), /thinking_level in candidates.json must be minimal, low, medium or high/);
});

// -- Interruptions --------------------------------------------------------------------------------------

/** The first reply goes on until somebody stops it. */
const endless: Behaviour["answer"] = async (say, { number }) => {
  await say.words(`Reply ${number}.`);
  await say.sound(number === 1 ? 60_000 : 440);
  await say.end();
};

test("the user talks over a reply: silence at once, then the numbers, then a new turn", async (t) => {
  const l = await lab(t, { answer: endless });
  l.ask();
  await l.until("audio 1");
  l.session.cancelReply(300);
  const heard = l.soundMs[1];
  l.speak(200);
  await l.until("turn-end");
  l.ask();
  await l.until("turn-end", 2);
  assert.equal(l.soundMs[1], heard, "nothing of the stopped reply may follow");
  assert.deepEqual(l.log, [
    "assistant: Reply 1.", "audio 1", "interrupted", "usage", "assistant said: Reply 1.", "turn-end",
    "assistant: Reply 2.", "audio 2", "assistant said: Reply 2.", "usage", "turn-end",
  ]);
  assert.deepEqual(l.usage[0], tokens({ text: 120 }, { text: 209, audio: 50 }), "Google's own numbers for the part that was made");
  // The signal that stopped the reply is also the start of the new turn. It is not sent twice.
  await l.arrived("activityStart", "audio", "activityEnd", "activityStart", "audio", "activityEnd");
});

test("a new question before Google has confirmed the stop: the old turn ends first, and its leftovers are nobody's", async (t) => {
  const l = await lab(t, { answer: endless });
  l.ask();
  await l.until("audio 1");
  l.session.cancelReply(300);
  const heard = l.soundMs[1];
  l.ask(100);
  await l.until("turn-end", 2);
  assert.equal(l.soundMs[1], heard);
  assert.deepEqual(l.log.slice(2), [
    "interrupted", "assistant said: Reply 1.", "turn-end",
    // Google's numbers for the stopped reply come a moment later, and are worth more than a guess.
    "usage", "assistant: Reply 2.", "audio 2", "assistant said: Reply 2.", "usage", "turn-end",
  ]);
  assert.equal(l.usage[0]!.output.audio, CUT_SHORT.responseTokenCount);
});

test("a stop without new words is not a question, and the next turn works whether spoken or typed", async (t) => {
  const l = await lab(t, { answer: endless });
  l.ask();
  await l.until("audio 1");
  l.session.cancelReply(300);
  await l.until("turn-end");
  l.session.cancelReply(300); // nothing is left to stop
  l.session.commitUserTurn(); // the user pressed the key and said nothing
  await sleep(30);
  await l.arrived("activityStart", "audio", "activityEnd", "activityStart");
  assert.equal(l.log.filter((e) => e === "turn-end").length, 2);
  l.session.sendText("Go on.");
  await l.until("audio 2");
  await l.until("turn-end", 3);
  await l.arrived("activityStart", "audio", "activityEnd", "activityStart", "activityEnd", "question");
});

test("a stop that Google never confirms is over after a second, and late numbers are not counted twice", async (t) => {
  const l = await lab(t, { answer: endless, stops: "never" });
  l.ask(400);
  await l.until("audio 1");
  const stoppedAt = performance.now();
  l.session.cancelReply(300);
  await l.until("turn-end");
  const waited = performance.now() - stoppedAt;
  assert.ok(waited > 990 && waited < 1600, `${waited} ms`);
  assert.deepEqual(l.log.slice(2), ["usage (estimated)", "interrupted", "assistant said: Reply 1.", "turn-end"]);
  const { input, output } = l.usage[0]!;
  assert.ok(input.text > 5000, "the prompt and the whole tool list");
  assert.deepEqual([input.audio, output.audio], [10, Math.ceil((l.soundMs[1]! / 1000) * 25)]);

  // The network was stuck: all of it arrives after the end, or when the next question is already out.
  l.line.send({ serverContent: { inputTranscription: { text: "Tell me a story." } } });
  await sleep(20);
  l.ask();
  l.line.send({ serverContent: { interrupted: true } });
  l.line.send({ serverContent: { turnComplete: true }, usageMetadata: CUT_SHORT });
  await l.until("turn-end", 2);
  assert.deepEqual(l.log.slice(6), ["assistant: Reply 2.", "audio 2", "assistant said: Reply 2.", "usage", "turn-end"]);
});

test("a user who goes on speaking before the answer starts a new turn", async (t) => {
  const l = await lab(t, {
    answer: async (say, { number }) => {
      if (number === 1) await new Promise(() => {}); // still thinking
      await say.sound(440);
      await say.end();
    },
  });
  l.ask();
  await l.arrived("activityStart", "audio", "activityEnd");
  l.ask();
  await l.until("turn-end", 2);
  assert.deepEqual(l.log, ["interrupted", "turn-end", "usage", "audio 2", "usage", "turn-end"]);
});

test("a reply that Google stops by itself is over, and a stop that concerns an older reply changes nothing", async (t) => {
  const l = await lab(t, {
    answer: async (say, { number }) => {
      if (number === 2) await say.send({ serverContent: { interrupted: true } });
      await say.sound(440);
      if (number === 1) await say.send({ serverContent: { interrupted: true } });
      await say.send({ serverContent: { turnComplete: true }, usageMetadata: RECORDED.plain });
    },
  });
  l.ask();
  await l.until("turn-end");
  l.ask();
  await l.until("turn-end", 2);
  assert.deepEqual(l.log, ["audio 1", "interrupted", "usage", "turn-end", "audio 2", "usage", "turn-end"]);
});

for (const stops of ["apart", "together"] as const) {
  test(`Google's own turn detection, with the end of a stopped reply sent ${stops}`, async (t) => {
    const l = await lab(t, { turns: "provider", stops, answer: endless });
    assert.deepEqual(l.line.setup!.realtimeInputConfig, { automaticActivityDetection: { silenceDurationMs: 600 } });
    l.speak(400);
    l.speak(700, 0);
    await l.until("audio 1");
    l.speak(300); // Google hears this by itself
    await l.until("interrupted");
    const heard = l.soundMs[1];
    l.speak(700, 0);
    await l.until("turn-end", 2);
    assert.equal(l.soundMs[1], heard);
    assert.deepEqual(l.log.filter((e) => e.startsWith("audio") || e === "interrupted" || e === "turn-end"), ["audio 1", "interrupted", "turn-end", "audio 2", "turn-end"]);
    assert.equal(l.usage.length, 2);
    await l.arrived("audio");
  });
}

test("Google's own turn detection: a stop is silent here even while Google goes on talking", async (t) => {
  const l = await lab(t, {
    turns: "provider",
    answer: async (say, { number }) => {
      await say.sound(number === 1 ? 2200 : 440);
      await sleep(number === 1 ? 1100 : 0);
      await say.sound(440);
      await say.end();
    },
  });
  l.speak(400);
  l.speak(700, 0);
  await l.until("audio 1");
  l.session.cancelReply(100);
  const heard = l.soundMs[1];
  await l.until("turn-end");
  await sleep(200);
  assert.equal(l.soundMs[1], heard);
  assert.deepEqual(l.log, ["audio 1", "usage (estimated)", "turn-end"], "Google has not said that it stopped");
  l.speak(400);
  l.speak(700, 0);
  await l.until("turn-end", 2);
  assert.deepEqual(l.log.slice(3), ["audio 2", "usage", "turn-end"]);
});

// -- Faults ---------------------------------------------------------------------------------------------

const refusals: [Behaviour, ProviderError["kind"], RegExp][] = [
  [{ key: "another-key" }, "auth", /Check GEMINI_API_KEY/],
  [{ refuse: { code: 1008, reason: "Your project has been denied access. Please contact support." } }, "auth", /Check GEMINI_API_KEY/],
  [{ status: 403 }, "auth", /Check GEMINI_API_KEY/],
  [{ refuse: { code: 1011, reason: "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: ht" } }, "rate_limit", /Wait a minute/],
  [{ status: 429 }, "rate_limit", /Wait a minute/],
  [{ refuse: { code: 1011, reason: "Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing." } }, "quota", /no credit left/],
  [{ refuse: { code: 1011, reason: "Your project has exceeded its monthly spending cap. Please go to AI Studio to manage it." } }, "quota", /spending cap/],
  [{ status: 402 }, "quota", /no credit left/],
  [{ refuse: { code: 1011, reason: "The service is currently unavailable." } }, "other", /Try again in a few minutes/],
  [{ refuse: { code: 1008, reason: "models/gemini-live-1 is not found for API version v1beta, or is not supported for bidiGenerateContent." } }, "protocol", /It said: models\/gemini-live-1 is not found/],
  [{ refuse: { code: 1007, reason: "Invalid value at 'setup.system_instruction.parts[0]' (TYPE_STRING), \"You are Sterling. The user is" } }, "protocol", /at 'setup\.system_instruction\.parts\[0\]' \(TYPE_STRING\), \(…\)$/],
];

test("a refusal says what is wrong and what to do, and never repeats the key or the prompt", async (t) => {
  for (const [behaviour, kind, words] of refusals) {
    await assert.rejects(connect(await google(t, behaviour)), (error: Error & ProviderError) => {
      assert.ok(error instanceof Error);
      assert.equal(error.kind, kind, error.message);
      assert.match(error.message, words);
      assert.doesNotMatch(error.message + error.code, /not-a-real-key|another-key|Sterling/);
      return error.fatal;
    });
  }
});

test("without a key, and without a network, the owner is told so", async (t) => {
  const gone = await google(t);
  await gone.close();
  await assert.rejects(connect(gone), { kind: "network", code: "ECONNREFUSED", message: /could not reach Google/ });
  const keyless = createGeminiProvider(candidate({ address: gone.address }), {});
  await assert.rejects(keyless.connect({} as never), /GEMINI_API_KEY is not set on the server/);
  assert.deepEqual(await keyless.health(), { ok: false, detail: "GEMINI_API_KEY is not set on the server." });
});

test("a limit that is reached in the middle of a turn ends the turn and the session", async (t) => {
  const l = await lab(t, { answer: (say) => say.sound(440) });
  l.ask();
  await l.until("audio 1");
  l.line.close(1011, "Resource has been exhausted (e.g. check quota).");
  await l.until("closed");
  assert.deepEqual(l.log.slice(1, 4), ["usage (estimated)", "error rate_limit (fatal)", "turn-end"]);
  assert.match(l.log.at(-1)!, /^closed: This key has reached one of Google's limits/);
});

test("a connection lost in the middle of a turn", async (t) => {
  const l = await lab(t, { answer: (say) => say.sound(440) });
  l.ask();
  await l.until("audio 1");
  l.line.cut();
  await l.until("closed");
  assert.deepEqual(l.log, [
    "audio 1", "usage (estimated)", "error network (fatal)", "turn-end",
    "closed: The connection to Google was lost. Check the server's internet connection and try again.",
  ]);
  l.ask();
  l.session.sendText("Anyone there?");
  await sleep(20);
  assert.equal(l.log.length, 5, "a session that is over stays silent");
});

test("Google ends a session that was forgotten: a reason, but no error", async (t) => {
  const l = await lab(t);
  l.line.close(1008, "Session closed due to client inactivity.");
  await l.until("closed");
  assert.deepEqual(l.log, ["closed: Google closed the session because nothing was said for two minutes. Start a new one to go on."]);
});

test("a warning that the connection will end lets the turn finish first", async (t) => {
  const l = await lab(t);
  l.ask();
  await l.until("audio 1");
  l.line.send({ goAway: { timeLeft: "50s" } });
  await l.until("closed");
  assert.deepEqual(l.log.slice(0, -1), REPLY);
  assert.match(l.log.at(-1)!, /once an hour/);
  assert.equal(await l.line.closed, 1000);

  const idle = await lab(t);
  idle.line.send({ goAway: { timeLeft: "50s" } });
  await idle.until("closed");
  assert.equal(idle.log.length, 1);
});

test("a reply that Google holds back is an error, and the session goes on", async (t) => {
  const l = await lab(t, { answer: (say, { number }) => say.end(RECORDED.plain, number === 1 ? { turnCompleteReason: "RESPONSE_REJECTED" } : {}) });
  l.ask();
  await l.until("turn-end");
  assert.deepEqual(l.log, ["usage", "error refused", "turn-end"]);
  assert.equal(l.errors[0]!.code, "RESPONSE_REJECTED");
  l.ask();
  await l.until("turn-end", 2);
  assert.equal(l.errors.length, 1);
});

test("a silent Google: the turn is given up after 20 seconds, and the next one works", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const l = await lab(t, { answer: async (say, { number }) => (number === 2 ? say.end() : undefined) });
  l.speak(200);
  t.mock.timers.tick(60_000);
  assert.deepEqual(l.log, [], "a user may speak for as long as he likes");
  l.session.commitUserTurn();
  await l.arrived("activityStart", "audio", "activityEnd");
  t.mock.timers.tick(19_900);
  assert.deepEqual(l.log, []);
  t.mock.timers.tick(200);
  assert.deepEqual(l.log, ["usage (estimated)", "error timeout", "turn-end"]);
  l.ask();
  await l.until("turn-end", 2);
  assert.deepEqual(l.log.slice(3), ["usage", "turn-end"]);
});

test("a long reply is not given up while it is still being heard, nor while a tool is at work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const l = await lab(t, {
    answer: async (say) => {
      await say.call({ name: "app_open", args: { name: "Chrome" } });
      await say.sound(30_000);
    },
  });
  l.ask();
  await l.until("call app_open");
  t.mock.timers.tick(60_000);
  assert.deepEqual(l.log, ["call app_open"]);
  l.session.sendToolResult(l.calls[0]!.callId, DONE);
  await until(() => l.soundMs[1] === 30_000, () => "the sound did not arrive");
  t.mock.timers.tick(45_000);
  assert.deepEqual(l.log, ["call app_open", "audio 1"]);
  t.mock.timers.tick(5_000);
  assert.deepEqual(l.log.slice(2), ["usage (estimated)", "error timeout", "turn-end"]);
  assert.ok(l.usage[0]!.input.text > 2 * 5000, "the model read everything twice");
});

test("a setup that is never answered is given up in time, and leaves no connection behind", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deaf = await google(t, { deaf: true });
  const connecting = assert.rejects(connect(deaf), { kind: "timeout", message: /not ready within 14 seconds/ });
  await until(() => Boolean(deaf.lines[0]?.setup), () => "the setup did not arrive");
  t.mock.timers.tick(14_000);
  await connecting;
  await deaf.lines[0]!.closed;
});

test("closing ends everything: no event, no timer, no connection", async (t) => {
  const timers = (): number => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
  const before = timers();
  const l = await lab(t, { answer: endless });
  l.ask();
  await l.until("audio 1");
  const closing = l.session.close();
  const log = [...l.log];
  await Promise.all([closing, l.session.close()]);
  assert.equal(await l.line.closed, 1000);
  l.ask();
  l.session.cancelReply(0);
  l.session.updateContext("Nobody hears this.");
  await sleep(100);
  assert.deepEqual(l.log, log);
  assert.equal(timers(), before);

  // Also for whoever closes the session on hearing of an error.
  const nervous = await lab(t, { answer: (say) => say.end(RECORDED.plain, { turnCompleteReason: "RESPONSE_REJECTED" }) });
  nervous.session.on("error", () => void nervous.session.close());
  nervous.ask();
  await nervous.until("error");
  await nervous.line.closed;
  assert.deepEqual(nervous.log, ["usage", "error refused"]);

  // Also when Google does not say goodbye.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const mute = await lab(t);
  mute.line.freeze();
  const hangingUp = mute.session.close();
  t.mock.timers.tick(1000);
  await hangingUp;
});

test("the health check asks for the model's description and opens no session", async (t) => {
  const standIn = await google(t);
  const provider = (key: string): VoiceProvider => createGeminiProvider(candidate({ address: standIn.address }), { GEMINI_API_KEY: key });
  assert.deepEqual(await provider(KEY).health(), { ok: true, detail: "The key works and Google offers gemini-live-1." });
  const refused = await provider("another-key").health();
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /Google refused the key/);
  assert.equal(standIn.lines.length, 0);
  await standIn.close();
  assert.match((await provider(KEY).health()).detail, /could not reach Google/);

  const deaf = await google(t, { deaf: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting = createGeminiProvider(candidate({ address: deaf.address }), { GEMINI_API_KEY: KEY }).health();
  await sleep(30);
  t.mock.timers.tick(14_000);
  assert.match((await waiting).detail, /not ready within 14 seconds/);
});
