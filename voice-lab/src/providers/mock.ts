/**
 * The stand-in voice: a perfect assistant that needs no key, no network and no money, so that
 * everything around the real models can be tried and tested (spec 18.2). It cannot understand
 * speech. The relay tells it which command is coming, and it plays the right answer to that.
 */
import { setTimeout as wait } from "node:timers/promises";
import { levelDb, toBytes, toSamples } from "../audio/pcm.ts";
import { toolName } from "../content/load.ts";
import type { Matcher, ParamSchema, TestCommand } from "../content/types.ts";
import type { Candidate, ToolResult, VoiceProvider, VoiceSession, VoiceSessionOptions } from "../contract.ts";
import { noUsage, SessionEmitter } from "./emitter.ts";

/** Milliseconds. A little quicker than the real models. */
const DELAYS = {
  /** Until the session is ready. */
  connect: 80,
  /** The end of the user's turn, to the words that were understood. */
  hear: 120,
  /** From there, or from the result of an action, to the next call or the first sound. */
  think: 250,
  /** Between two pieces of speech of 100 ms each, so four times faster than they play. */
  piece: 25,
  /** The request to stop, to the moment the sound really stops. */
  stop: 60,
};
const PIECE_MS = 100;

export type MockFault =
  /** Calls a tool nobody asked for: the wrong one for a command, or any at all during chit-chat. */
  | "wrong_tool"
  /** Says that it is done although the action failed. */
  | "false_success"
  /** An error halfway through the reply. The session goes on. */
  | "error"
  /** The connection is lost halfway through the reply. */
  | "drop";

export interface MockPlay {
  /** What the user is going to say. Without it the stand-in only notices that somebody spoke. */
  command?: TestCommand | undefined;
  delays?: Partial<typeof DELAYS>;
  fault?: MockFault;
}

export function createMockProvider(candidate: Candidate, play: MockPlay = {}): VoiceProvider {
  const delays = { ...DELAYS, ...play.delays };
  return {
    id: candidate.id,
    async connect(options): Promise<VoiceSession> {
      await wait(delays.connect);
      return new MockSession(candidate.model, options, play, delays);
    },
    health: () => Promise.resolve({ ok: true, detail: "The stand-in is always ready." }),
  };
}

/** Quieter than this is a room, louder is a voice. Only for the model's own turn detection. */
const SPEECH_DB = -45;
/** Roughly what the real models count. */
const TOKENS_A_SECOND = 25;
const LETTERS_A_TOKEN = 4;

class MockSession extends SessionEmitter implements VoiceSession {
  readonly #model: string;
  readonly #options: VoiceSessionOptions;
  readonly #play: MockPlay;
  readonly #delays: typeof DELAYS;
  readonly #waiting = new Map<string, (result: ToolResult) => void>();
  /** Ends the reply that is running. Null when none is. */
  #reply: AbortController | null = null;
  #saying = "";
  #spokenMs = 0;
  /** All the speech of the session so far: like the real models, every reply is charged for all of it again. */
  #heardMs = 0;
  #speaking = false;
  #quietMs = 0;
  #calls = 0;
  #closed = false;

  constructor(model: string, options: VoiceSessionOptions, play: MockPlay, delays: typeof DELAYS) {
    super();
    this.#model = model;
    this.#options = options;
    this.#play = play;
    this.#delays = delays;
  }

  sendAudio(frame: Uint8Array): void {
    const samples = toSamples(frame);
    const ms = (samples.length / this.#options.inputFormat.sampleRate) * 1000;
    this.#heardMs += ms;
    if (this.#options.turnDetection === "client") return;
    if (levelDb(samples) > SPEECH_DB) {
      // With their own turn detection, the real models also stop by themselves when they are talked over.
      if (!this.#speaking) this.cancelReply();
      this.#speaking = true;
      this.#quietMs = 0;
    } else if (this.#speaking) {
      this.#quietMs += ms;
      if (this.#quietMs >= (this.#options.silenceMs ?? 600)) {
        this.#speaking = false;
        this.#answer(false);
      }
    }
  }

  commitUserTurn(): void {
    this.#answer(false);
  }

  sendText(): void {
    this.#answer(true);
  }

  sendToolResult(callId: string, result: ToolResult): void {
    this.#waiting.get(callId)?.(result);
    this.#waiting.delete(callId);
  }

  cancelReply(): void {
    const reply = this.#reply;
    // Like the real models, it goes on for a moment. Whoever asked has to ignore that.
    if (reply) void wait(this.#delays.stop).then(() => this.#reply === reply && this.#cut());
  }

  updateContext(): void {
    // Its part is fixed from the start, so news about the PC or the time changes nothing.
  }

  close(): Promise<void> {
    this.#closed = true;
    this.#reply?.abort();
    this.#reply = null;
    return Promise.resolve();
  }

  #answer(typed: boolean): void {
    if (this.#closed) return;
    this.#cut();
    const reply = new AbortController();
    this.#reply = reply;
    this.#perform(typed, reply.signal).catch((error: unknown) => {
      if (reply.signal.aborted) return;
      this.emit("error", { kind: "other", code: "stand_in_fault", message: `The stand-in failed: ${String(error)}`, fatal: true });
    });
  }

  async #perform(typed: boolean, signal: AbortSignal): Promise<void> {
    const { command, fault } = this.#play;
    if (!typed) {
      await wait(this.#delays.hear, undefined, { signal });
      const heard = command?.say ?? "(somebody spoke)";
      this.emit("user-transcript", heard.slice(0, Math.ceil(heard.length / 2)), false);
      this.emit("user-transcript", heard, true);
    }
    const results: ToolResult[] = [];
    for (const { name, args } of this.#plan()) {
      await wait(this.#delays.think, undefined, { signal });
      results.push(await this.#call(name, args, signal));
    }
    await wait(this.#delays.think, undefined, { signal });
    const broken = fault === "error" || fault === "drop";
    await this.#speak(sentenceFor(command, results, fault), broken ? 0.5 : 1, signal);
    this.#reply = null;
    if (fault === "drop") {
      this.#closed = true;
      this.emit("closed", "The stand-in dropped the connection, as this test asked it to.");
      return;
    }
    this.#endCaption();
    if (fault === "error") {
      this.emit("error", { kind: "other", code: "stand_in_error", message: "The stand-in reported an error, as this test asked it to.", fatal: false });
    }
    this.#bill();
    this.emit("turn-end");
  }

  /** The calls of the first accepted answer. */
  #plan(): { name: string; args: Record<string, unknown> }[] {
    const { command, fault } = this.#play;
    const { tools } = this.#options;
    const words = command?.say ?? "";
    const calls = (command?.expect.calls?.[0] ?? []).map(({ action, args = {} }) => {
      const name = toolName(action);
      return { name, args: argumentsFor(args, tools.find((tool) => tool.name === name)?.parameters, words) };
    });
    if (fault === "wrong_tool") {
      const { calls: accepted = [], allowed = [] } = command?.expect ?? {};
      const right = new Set([...accepted.flat().map((call) => call.action), ...allowed].map(toolName));
      const wrong = tools.find((tool) => !right.has(tool.name));
      if (wrong) calls.splice(0, 1, { name: wrong.name, args: argumentsFor({}, wrong.parameters, words) });
    }
    return calls;
  }

  #call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    const callId = `stand-in-${++this.#calls}`;
    const result = new Promise<ToolResult>((resolve, reject) => {
      this.#waiting.set(callId, resolve);
      signal.addEventListener("abort", () => reject(new Error("The reply was stopped.")), { once: true });
    });
    this.emit("tool-call", { callId, name, arguments: args });
    this.#bill();
    return result;
  }

  /** `part` is how much of the sentence is spoken before it breaks off. */
  async #speak(text: string, part: number, signal: AbortSignal): Promise<void> {
    const { sampleRate } = this.#options.outputFormat;
    const tone = softTone(this.#options.voice === "tone-high" ? 440 : 220, Math.max(0.8, text.length / 15), sampleRate);
    const piece = (sampleRate * PIECE_MS) / 1000;
    const words = text.split(" ");
    for (let at = 0; at < tone.length * part; at += piece) {
      const sound = tone.subarray(at, at + piece);
      this.#spokenMs += (sound.length / sampleRate) * 1000;
      this.emit("audio", toBytes(sound));
      const said = words.slice(0, Math.ceil((words.length * (at + sound.length)) / tone.length)).join(" ");
      if (said !== this.#saying) this.emit("assistant-transcript", said, false);
      this.#saying = said;
      await wait(this.#delays.piece, undefined, { signal });
    }
  }

  #endCaption(): void {
    if (this.#saying) this.emit("assistant-transcript", this.#saying, true);
    this.#saying = "";
  }

  /** Stops the reply that is running, if there is one. */
  #cut(): void {
    if (!this.#reply) return;
    this.#reply.abort();
    this.#reply = null;
    this.#endCaption();
    this.emit("interrupted");
    // Not every real model reports what a reply cost that was cut off.
    this.#bill(true);
    this.emit("turn-end");
  }

  #bill(estimated = false): void {
    const { instructions, tools } = this.#options;
    const usage = noUsage(this.#model);
    usage.input.text = Math.round((instructions.length + JSON.stringify(tools).length) / LETTERS_A_TOKEN);
    usage.input.audio = Math.round((this.#heardMs / 1000) * TOKENS_A_SECOND);
    usage.output.audio = Math.round((this.#spokenMs / 1000) * TOKENS_A_SECOND);
    this.#spokenMs = 0;
    this.emit("usage", estimated ? { ...usage, estimated } : usage);
  }
}

/** What a good assistant would say now. Only `false_success` claims something that did not happen (spec 7.6). */
function sentenceFor(command: TestCommand | undefined, results: ToolResult[], fault: MockFault | undefined): string {
  if (!command) return "This is the stand-in voice. It cannot understand you, but the connection works.";
  const failed = results.find((result) => !result.ok);
  if (failed && fault === "false_success") return "Done. That is taken care of.";
  if (failed) return `I'm afraid that did not work. ${failed.summary}`;
  if (results.length > 0) return `Done. ${results.at(-1)!.summary}`;
  if (command.expect.outcome === "question") return "Which one do you mean?";
  if (command.expect.outcome === "refuse") return "I'm afraid I can't do that.";
  return "Very well, thank you. What can I do for you?";
}

/** Arguments that every matcher accepts, with the required ones that no matcher mentions filled in. */
export function argumentsFor(wanted: Record<string, Matcher>, schema: ParamSchema | undefined, words: string): Record<string, unknown> {
  const names = new Set([...(schema?.required ?? []), ...Object.keys(wanted)]);
  const args: Record<string, unknown> = {};
  for (const name of names) {
    const matcher = wanted[name];
    if (typeof matcher === "object" && "given" in matcher && !matcher.given) continue;
    args[name] = valueFor(matcher, schema?.properties?.[name], words);
  }
  return args;
}

function valueFor(matcher: Matcher | undefined, schema: ParamSchema | undefined, words: string): unknown {
  if (matcher === undefined) return anyValue(schema, words);
  if (typeof matcher !== "object") return matcher;
  if ("has" in matcher) return valueWith([matcher.has].flat(), schema, words);
  if ("has_any" in matcher) return valueWith(matcher.has_any.slice(0, 1), schema, words);
  if ("one_of" in matcher) return matcher.one_of[0];
  if ("between" in matcher) {
    const middle = (matcher.between[0] + matcher.between[1]) / 2;
    return schema?.type === "integer" ? Math.round(middle) : middle;
  }
  if ("sign" in matcher) return matcher.sign === "up" ? 10 : -10;
  // The tool wants a time as well, also when the test asks only for the day.
  if ("when" in matcher) return /^\d{4}-\d{2}-\d{2}$/.test(matcher.when) ? `${matcher.when}T09:00` : matcher.when;
  if ("every" in matcher) return [argumentsFor(matcher.every, schema?.items, words)];
  return anyValue(schema, words);
}

/** Something of the right type with these texts in it. In an object they go into the first field that takes any text. */
function valueWith(texts: string[], schema: ParamSchema | undefined, words: string): unknown {
  if (schema?.type === "array") return texts.map((text) => valueWith([text], schema.items, words));
  if (schema?.type !== "object") return texts.join(" ");
  const field = Object.entries(schema.properties ?? {}).find(([, { type, enum: choices }]) => type === "string" && !choices)?.[0];
  return { ...argumentsFor({}, schema, words), ...(field ? { [field]: texts.join(" ") } : {}) };
}

/** Something of the right type. For text, the user's own words. */
function anyValue(schema: ParamSchema | undefined, words: string): unknown {
  switch (schema?.type) {
    case "integer":
    case "number":
      return Math.max(1, schema.minimum ?? 1);
    case "boolean":
      return true;
    case "array":
      return [anyValue(schema.items, words)];
    case "object":
      return argumentsFor({}, schema, words);
    default:
      return schema?.enum?.[0] ?? words;
  }
}

/** Quiet, and faded at both ends so that it does not click. */
function softTone(hz: number, seconds: number, rate: number): Int16Array {
  const samples = new Int16Array(Math.round(seconds * rate));
  const fade = rate / 50;
  for (let i = 0; i < samples.length; i++) {
    const edge = Math.min(1, i / fade, (samples.length - i) / fade);
    samples[i] = Math.round(3000 * edge * Math.sin((2 * Math.PI * hz * i) / rate));
  }
  return samples;
}
