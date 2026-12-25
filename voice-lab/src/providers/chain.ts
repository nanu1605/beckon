/**
 * Candidate C, the backup chain through OpenRouter: speech to text, a text model with tools, then
 * text to speech (spec 8.6, last line). OpenRouter transcribes only a finished recording, so nothing
 * can start before the user has stopped. From then on everything overlaps as far as it can:
 *
 *   hear ─► think ─► sentence 1 ─► speech ─► sound
 *                 ─► sentence 2 ─► speech ─► sound, held back until sentence 1 is out
 *                 ─► tool calls ─► results ─► think again
 *
 * The API is described at https://openrouter.ai/docs (read on 25 December 2026).
 */
import { randomUUID } from "node:crypto";
import { toSamples } from "../audio/pcm.ts";
import type { Env } from "../config.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../contract.ts";
import type {
  Candidate, Character, ProviderUsage, ToolCall, ToolResult, VoiceProvider, VoiceSession, VoiceSessionEvents, VoiceSessionOptions,
} from "../contract.ts";
import { secondsOf, unmeasured, writeDown, type Hear } from "./chain/hear.ts";
import { PauseFinder } from "./chain/pause.ts";
import { ChainError, explain, OpenRouter, PATIENCE, PRIVATE, refusal, UNSETTLED, type Patience } from "./chain/openrouter.ts";
import { readReply, type Call, type ChatUsage, type Thinking } from "./chain/reply.ts";
import { cutSentences, forSpeech, hasWords } from "./chain/sentences.ts";
import { soundReader, withoutLead } from "./chain/sound.ts";
import { noUsage, SessionEmitter } from "./emitter.ts";

/** `options` of this candidate in candidates.json. */
interface Options {
  hear: Hear;
  /** Begins to write down after a pause this long, in case the user has finished. */
  hear_after_ms: number;
  hear_choices: Hear[];
  think: Think;
  /** By the part of a voice id before the colon. */
  speak: Record<string, Engine>;
}
interface Think {
  model: string;
  reasoning_effort?: string;
  /** Asked in this order, and no others. They differ in price more than in speed. */
  hosts?: string[];
}
interface Engine {
  model: string;
  /** The only host to ask: at another, the same voice sounds a little different and costs more. */
  host?: string;
  /** The host that can blend two voices into one. Its price is listed under `model@host`. */
  blend_host?: string;
  /** Without it, a model is paid by the letter. */
  tokens_per_second?: number;
  /** No host of this model promises to keep nothing. */
  may_keep?: boolean;
  instructions?: Partial<Record<Character, string>>;
}
/** How a sentence is asked for. */
interface Way {
  voice: string;
  provider: object;
  /** The name of its price in prices.json. */
  price: string;
}
interface Setup {
  hear: Hear;
  hearAfterMs: number;
  think: Think;
  speak: {
    model: string;
    english: Way;
    hindi: Way;
    devanagari: boolean;
    style: string | undefined;
    tokensPerSecond: number | undefined;
  };
}

interface Reply {
  role: "assistant";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  reasoning_details?: Thinking[];
}
type Message = { role: "system" | "user"; content: string } | Reply | { role: "tool"; tool_call_id: string; content: string };

/** A recording that is being written down before the end of the turn is known. */
interface Early {
  recording: Int16Array;
  stop: AbortController;
  written: ReturnType<typeof writeDown>;
  /** A low balance has made it wait. */
  held: boolean;
  turn: Turn | null;
}

/** One sentence on its way to the user. */
interface Sentence {
  reply: Reply;
  text: string;
  /** Milliseconds of its sound that have been handed on. */
  ms: number;
  complete: boolean;
  /** Settles when its request is over. It never fails. */
  received: Promise<void>;
  /** Settles when all of its sound has been handed on. It never fails: a failure stops the turn. */
  out: Promise<void>;
}

interface Turn {
  over: boolean;
  /** Stops every request of the turn. A `ChainError` as the reason also ends the turn with it. */
  stop: AbortController;
  /** The recording, until it has been written down. */
  audio: Uint8Array[];
  early: Early | null;
  /** The user spoke Hindi, or the answer is in Hindi. */
  hindi: boolean;
  replies: Reply[];
  sentences: Sentence[];
  /** Requests that are running and have not been counted yet: what each is thought to cost. */
  open: Set<() => ProviderUsage>;
  /** Tool calls whose results are still to come. `results` settles when all are in, or the turn is stopped. */
  waiting: Set<string>;
  results: Promise<void>;
  goOn: () => void;
  firstSoundAt: number | null;
  /** A low balance has made this turn wait. */
  held: boolean;
  silence?: ReturnType<typeof setTimeout>;
  done: Promise<void>;
}

/** The shared prompt is for models that speak. This one writes, and another reads it out word for word. */
const SPOKEN =
  "YOUR VOICE\nA speech engine reads aloud exactly what you write. Write plain spoken sentences with normal " +
  "punctuation and nothing else: no markdown, lists, symbols or emoji.\n" +
  "After the user's words, the app notes their language in brackets. Speak that language, also when the sentence before was in " +
  "another one. The note changes nothing else, and it was not spoken: never say, type or save it.";
/**
 * After a few Hindi sentences the model stays in Hindi, even when the user has gone back to English. This prevents it.
 * In front of the words it did not help. A note that asked for an answer led to more talk and fewer actions.
 */
const languageNote = (hindi: boolean): string => `(Language: ${hindi ? "Hindi or Hinglish" : "English"})`;
/** The shared rules ask for the same. This adds what stays in English letters. */
const DEVANAGARI = "Write every Hindi word in Devanagari, never in Roman letters. Names of apps and files and other English words stay in English letters.";
const inHindi = (text: string): boolean => /\p{Script=Devanagari}/u.test(text);
/** English words are written down in Latin letters, and Hindi words in their own. */
const saidInHindi = (words: string): boolean => /[^\P{L}\p{Script=Latin}]/u.test(words);
/**
 * Room for two short documents in the tool calls of one reply; a spoken reply needs about 60.
 * OpenRouter holds back credit for the whole allowance of every request, so it stays low.
 */
const MAX_TOKENS = 1500;
const BYTES_PER_MS = (OUTPUT_FORMAT.sampleRate * 2) / 1000;
/** Both on the low side, so that an estimated cost is too high rather than too low. */
const LETTERS_PER_SECOND = 13;
const LETTERS_PER_TOKEN = 3;
/** The words end a little before the sound does. */
const TAIL_MS = 150;
const NO_RESULT = JSON.stringify({ ok: false, code: "cancelled", summary: "No result yet: the user interrupted." });

export function createChainProvider(
  candidate: Candidate,
  env: Env,
  // Connecting may take 15 seconds, and the reason for a failure has to arrive within them.
  limits: { connectMs: number; silentMs: number } & Patience = { connectMs: 14_000, silentMs: 20_000, ...PATIENCE },
): VoiceProvider {
  return {
    id: candidate.id,
    async connect(options) {
      try {
        if (options.turnDetection !== "client") {
          throw new ChainError("other", "turn_detection", "The backup chain cannot decide when you have finished, because its speech-to-text only takes finished recordings. Let the page decide that, not the voice model.");
        }
        const setup = readSetup(candidate, env, options.voice);
        const api = new OpenRouter(env, limits);
        // There is no session to open. This proves the key, and leaves connections open for the first turn.
        api.warm();
        await api.checkKey(limits.connectMs);
        return new ChainSession(api, setup, options, limits.silentMs);
      } catch (error) {
        const reason = explain(error);
        reason.fatal = true;
        throw reason;
      }
    },
    async health() {
      try {
        return { ok: true, detail: await new OpenRouter(env).checkKey(limits.connectMs) };
      } catch (error) {
        return { ok: false, detail: explain(error).message };
      }
    },
  };
}

function readSetup(candidate: Candidate, env: Env, voiceId: string): Setup {
  const options = candidate.options as unknown as Options;
  const pick = env.LAB_HEAR?.trim();
  const hear = pick ? options.hear_choices[Number(pick) - 1] : options.hear;
  if (!hear) throw new ChainError("other", "lab_hear", `LAB_HEAR on the server must be a number from 1 to ${options.hear_choices.length}, or be left out.`);

  const [engine = "", voices = ""] = voiceId.split(":");
  const speak = options.speak[engine];
  // `george~omega` is George, who speaks Hindi by the rules of Omega.
  const [voice, other] = voices.split("~");
  if (!speak || !voice) throw new ChainError("other", "voice", "The backup chain does not have this voice. Choose one from its list.");
  const { suits, hindi_script } = candidate.voices.find((v) => v.id === voiceId) ?? {};
  const style = suits && suits !== "either" ? speak.instructions?.[suits] : undefined;
  const provider = {
    ...(speak.may_keep ? { data_collection: PRIVATE.data_collection } : PRIVATE),
    ...(speak.host ? { only: [speak.host] } : {}),
  };
  const english: Way = { voice, provider, price: speak.model };
  // In a blend, the first voice decides the language. A tenth of it is not heard.
  const hindi: Way = other
    ? { voice: `${other}(1)+${voice}(9)`, provider: { ...PRIVATE, only: [speak.blend_host] }, price: `${speak.model}@${speak.blend_host}` }
    : english;
  return {
    hear,
    hearAfterMs: options.hear_after_ms,
    think: options.think,
    speak: { model: speak.model, english, hindi, devanagari: hindi_script === "Devanagari", style, tokensPerSecond: speak.tokens_per_second },
  };
}

class ChainSession extends SessionEmitter implements VoiceSession {
  readonly #api: OpenRouter;
  readonly #setup: Setup;
  readonly #silentMs: number;
  readonly #tools: object[];
  /** Tells OpenRouter which requests are one conversation. Which host gets them is settled by the order of `hosts`. */
  readonly #id = randomUUID();
  readonly #system: { role: "system"; content: string };
  /**
   * What changes from one conversation to the next. The model reads the actions right after the first message,
   * and its host remembers everything up to the first word that is new. So this comes after both.
   */
  readonly #context: { role: "system"; content: string };
  readonly #callIds = new Set<string>();
  #messages: Message[];
  /** What has been said since the last turn was committed. */
  #audio: Uint8Array[] = [];
  #pauses: PauseFinder;
  #early: Early | null = null;
  /** Requests that were begun in a pause for nothing and still run to their end. */
  readonly #forNothing = new Set<AbortController>();
  /** What was begun in a pause for nothing. It is charged with the next turn. */
  #wasted: ProviderUsage[] = [];
  /** The last turn, also when it is over: its sound can still be playing. */
  #turn: Turn | null = null;
  #closed = false;
  /** The balance is too low for two sentences at once, so each waits until the one before has arrived. */
  #oneByOne = false;
  /** Learned from the provider's own count. */
  #lettersPerToken = LETTERS_PER_TOKEN;

  constructor(api: OpenRouter, setup: Setup, options: VoiceSessionOptions, silentMs: number) {
    super();
    this.#api = api;
    this.#setup = setup;
    this.#silentMs = silentMs;
    this.#tools = options.tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } }));
    this.#system = { role: "system", content: `${options.instructions}\n\n${SPOKEN}${setup.speak.devanagari ? ` ${DEVANAGARI}` : ""}` };
    this.#context = { role: "system", content: options.context ?? "" };
    this.#messages = this.#context.content ? [this.#system, this.#context] : [this.#system];
    this.#pauses = this.#newPauses();
  }

  sendAudio(frame: Uint8Array): void {
    if (this.#closed) return;
    if (this.#audio.length === 0) this.#api.warm();
    const copy = new Uint8Array(frame);
    this.#audio.push(copy);
    const found = this.#pauses.hear(toSamples(copy));
    if (found === "speech") this.#dropEarly();
    else if (found === "pause") this.#beginEarly();
  }

  commitUserTurn(): void {
    // An end that is sent twice belongs to the reply that is running.
    if (this.#closed || (this.#audio.length === 0 && this.#turn?.over === false)) return;
    this.#stopRunning();
    const [audio, early] = [this.#audio, this.#early];
    [this.#audio, this.#early] = [[], null];
    this.#pauses = this.#newPauses();
    this.#start(audio, early);
  }

  sendText(text: string): void {
    if (this.#closed) return;
    this.#stopRunning();
    this.#start(text);
  }

  sendToolResult(callId: string, result: ToolResult): void {
    // Also when the turn was interrupted meanwhile: the action was still done, and the model should know.
    for (const m of this.#messages) if (m.role === "tool" && m.tool_call_id === callId) m.content = JSON.stringify(result);
    const turn = this.#turn;
    if (turn?.waiting.delete(callId) && turn.waiting.size === 0) turn.goOn();
  }

  cancelReply(heardMs: number): void {
    const turn = this.#turn;
    if (turn?.over === false) this.#end(turn, "interrupted", heardMs);
    // Speech is made faster than it is played, so it has often all been sent by now. Then there is
    // nothing to stop and nothing to report, but the user still has not heard the rest.
    else if (turn) this.#keepHeard(turn, heardMs);
  }

  updateContext(text: string): void {
    if (!this.#context.content) this.#messages.splice(1, 0, this.#context);
    this.#context.content += this.#context.content ? `\n\n${text}` : text;
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#dropEarly();
    for (const stop of this.#forNothing) stop.abort();
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.over) this.#end(turn, "interrupted", 0);
    await Promise.all([turn.done, ...turn.sentences.map((s) => s.out)]);
  }

  protected override emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    if (!this.#closed) super.emit(event, ...args);
  }

  // -- One turn -------------------------------------------------------------------------------

  /** The user went on without an interruption being reported, so what was heard is worked out from the clock. */
  #stopRunning(): void {
    const turn = this.#turn;
    if (turn?.over === false) this.#end(turn, "interrupted", turn.firstSoundAt === null ? 0 : performance.now() - turn.firstSoundAt);
  }

  #start(input: Uint8Array[] | string, early: Early | null = null): void {
    const turn: Turn = {
      over: false, stop: new AbortController(), audio: typeof input === "string" ? [] : input, early, hindi: false, replies: [], sentences: [],
      open: new Set(), waiting: new Set(), results: Promise.resolve(), goOn: () => {}, firstSoundAt: null, held: false,
      done: Promise.resolve(),
    };
    this.#turn = turn;
    turn.done = this.#run(turn, typeof input === "string" ? input : null);
  }

  async #run(turn: Turn, typed: string | null): Promise<void> {
    const { signal } = turn.stop;
    try {
      const words = typed ?? (await this.#hear(turn));
      signal.throwIfAborted();
      turn.hindi = saidInHindi(words);
      // Hinglish is often typed in Latin letters, so typed words do not show their language.
      this.#messages.push({ role: "user", content: typed === null ? `${words}\n\n${languageNote(turn.hindi)}` : words });
      while (await this.#think(turn));
      await turn.sentences.at(-1)?.out;
      signal.throwIfAborted();
      this.#end(turn, "done");
    } catch (error) {
      if (!turn.over) this.#end(turn, explain(error, signal));
    }
  }

  /** Ends the turn once, whatever the reason. Nothing of it is handed on afterwards. */
  #end(turn: Turn, why: "done" | "interrupted" | ChainError, heardMs = Infinity): void {
    turn.over = true;
    clearTimeout(turn.silence);
    turn.stop.abort();
    for (const estimate of turn.open) this.emit("usage", estimate());
    turn.open.clear();
    // The user went on speaking before the first part was written down. Both parts are one request.
    if (why === "interrupted" && turn.audio.length > 0) {
      this.#audio = [...turn.audio, ...this.#audio];
      this.#dropEarly();
    }
    this.#keepHeard(turn, heardMs);
    // Empty when nothing of what was written has been heard.
    if (turn.sentences.length > 0) this.emit("assistant-transcript", turn.replies.map((r) => r.content ?? "").join(" ").trim(), true);
    if (why instanceof ChainError) this.emit("error", { kind: why.kind, code: why.code, message: why.message, fatal: why.fatal });
    if (why === "interrupted") this.emit("interrupted");
    this.emit("turn-end");
  }

  /** Cuts the conversation back to what the user can have heard, so that the model does not build on the rest. */
  #keepHeard(turn: Turn, heardMs: number): void {
    for (const reply of turn.replies) reply.content = null;
    let left = heardMs;
    for (const sentence of turn.sentences) {
      const text = heardPart(sentence, left);
      left -= sentence.ms;
      if (text) sentence.reply.content = sentence.reply.content ? `${sentence.reply.content} ${text}` : text;
    }
    this.#messages = this.#messages.filter((m) => m.role !== "assistant" || m.content || m.tool_calls);
  }

  /** The provider has shown a sign of life. */
  #alive(turn: Turn): void {
    clearTimeout(turn.silence);
    if (turn.over) return;
    turn.silence = setTimeout(() => {
      // While a tool runs, the provider has nothing to say.
      if (turn.open.size === 0) return;
      turn.stop.abort(new ChainError("timeout", "silent", `OpenRouter sent nothing for ${Math.round(this.#silentMs / 1000)} seconds, so the turn was ended. Try again.`));
    }, this.#silentMs);
  }

  /** The turn goes on. But its delay now says nothing about the models, and a turn with an error is left out of the times. */
  #held(turn: Turn): void {
    if (turn.held || turn.over || turn.firstSoundAt !== null) return;
    turn.held = true;
    const message = "The OpenRouter balance is so low that this turn had to wait until earlier requests were paid for. Its delay does not count.";
    this.emit("error", { kind: "rate_limit", code: UNSETTLED, message, fatal: false });
  }

  /** Runs one billed request and counts it exactly once, with an estimate when it brings no numbers. */
  async #billed(turn: Turn, estimate: () => ProviderUsage, request: () => Promise<ProviderUsage | null>): Promise<void> {
    turn.stop.signal.throwIfAborted();
    turn.open.add(estimate);
    this.#alive(turn);
    let usage: ProviderUsage | null = null;
    try {
      usage = (await request()) ?? estimate();
    } catch (error) {
      if (!(error instanceof ChainError && error.unbilled)) usage = estimate();
      throw error;
    } finally {
      // The end of the turn has counted what was still open.
      if (turn.open.delete(estimate) && usage) this.emit("usage", usage);
    }
  }

  // -- Hear -----------------------------------------------------------------------------------

  #newPauses(): PauseFinder {
    return new PauseFinder(this.#setup.hearAfterMs, INPUT_FORMAT.sampleRate);
  }

  /** The app waits longer than this pause before it ends the turn. The words can be ready by then. */
  #beginEarly(): void {
    const recording = toSamples(Buffer.concat(this.#audio));
    const stop = new AbortController();
    const written = writeDown(this.#api, this.#setup.hear, recording, stop.signal, () => {
      early.held = true;
      if (early.turn) this.#held(early.turn);
    });
    const early: Early = { recording, stop, written, held: false, turn: null };
    // Nobody may be waiting for it when it fails.
    written.catch(() => {});
    this.#early = early;
  }

  /**
   * The user went on speaking, so there is more to write down than was sent. The request runs to its end all
   * the same: it is paid for, and breaking it off would close its connection just before the next one needs it.
   */
  #dropEarly(): void {
    const early = this.#early;
    if (!early) return;
    this.#early = null;
    this.#wasted.push(unmeasured(this.#setup.hear, early.recording));
    this.#forNothing.add(early.stop);
    void early.written.catch(() => {}).then(() => this.#forNothing.delete(early.stop));
  }

  async #hear(turn: Turn): Promise<string> {
    for (const usage of this.#wasted.splice(0)) this.emit("usage", usage);
    const recording = toSamples(Buffer.concat(turn.audio));
    const { hear } = this.#setup;
    let written: Awaited<Early["written"]> | null = null;
    const write = (audio: Int16Array, request: () => Early["written"]): Promise<void> =>
      this.#billed(turn, () => unmeasured(hear, audio), async () => {
        written = await request();
        return written.usage;
      });
    const { early } = turn;
    if (early) {
      early.turn = turn;
      if (early.held) this.#held(turn);
      turn.stop.signal.addEventListener("abort", () => early.stop.abort(), { once: true });
      // If it failed, the turn is as it would have been without it.
      await write(early.recording, () => early.written).catch(() => turn.stop.signal.throwIfAborted());
    }
    // Less than a tenth of a second is a key that was only tapped.
    if (!written && secondsOf(recording) >= 0.1) {
      await write(recording, () => writeDown(this.#api, hear, recording, turn.stop.signal, () => this.#held(turn)));
    }
    const words = (written as Awaited<Early["written"]> | null)?.words ?? "";
    turn.audio = [];
    if (!hasWords(words)) throw new ChainError("other", "nothing_heard", "No words were heard in that turn. Speak a little longer, or closer to the microphone.");
    this.emit("user-transcript", words, true);
    return words;
  }

  // -- Think ----------------------------------------------------------------------------------

  /** One answer of the text model. True when it called tools and all their results are in. */
  async #think(turn: Turn): Promise<boolean> {
    const { signal } = turn.stop;
    const { model, reasoning_effort: effort, hosts } = this.#setup.think;
    const request = {
      model,
      messages: this.#messages,
      ...(this.#tools.length > 0 ? { tools: this.#tools } : {}),
      stream: true,
      max_completion_tokens: MAX_TOKENS,
      ...(effort ? { reasoning: { effort } } : {}),
      session_id: this.#id,
      // Not `require_parameters`: hardly any host lists `max_completion_tokens`, so it could leave none.
      // The same host still has the beginning of the conversation in memory: quicker, and a fifth of the cost.
      provider: { ...PRIVATE, ...(hosts ? { order: hosts, allow_fallbacks: false } : { sort: "latency" }) },
    };
    const sent = JSON.stringify(request).length;
    let written = 0;
    const estimate = (): ProviderUsage => ({
      ...noUsage(model),
      input: { ...noUsage(model).input, text: Math.ceil(sent / this.#lettersPerToken) },
      output: { text: Math.ceil(written / LETTERS_PER_TOKEN), audio: 0 },
      estimated: true,
    });

    const reply: Reply = { role: "assistant", content: null };
    await this.#billed(turn, estimate, async () => {
      const response = await this.#api.send("/chat/completions", signal, request, { held: () => this.#held(turn) });
      this.#messages.push(reply);
      turn.replies.push(reply);
      let rest = "";
      let usage: ProviderUsage | null = null;
      const alive = (letters: number): void => {
        written += letters;
        this.#alive(turn);
      };
      for await (const part of readReply(response.body!, model, alive)) {
        signal.throwIfAborted();
        if (part.type === "text") rest = this.#say(turn, reply, rest + part.text, false);
        else if (part.type === "text-end") rest = this.#say(turn, reply, rest, true);
        else if (part.type === "usage") usage = this.#count(part.usage, sent);
        else {
          reply.content = turn.sentences.filter((s) => s.reply === reply).map((s) => s.text).join(" ") || null;
          if (part.calls.length > 0) this.#act(turn, reply, part.calls, part.thinking);
        }
      }
      return usage;
    });
    if (!reply.tool_calls) return false;
    await turn.results;
    signal.throwIfAborted();
    return true;
  }

  #count(usage: ChatUsage, sent: number): ProviderUsage {
    const { model } = this.#setup.think;
    const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
    if (usage.prompt_tokens > 0) this.#lettersPerToken = sent / usage.prompt_tokens;
    return {
      ...noUsage(model),
      input: { ...noUsage(model).input, text: usage.prompt_tokens - cached, cached_text: cached },
      output: { text: usage.completion_tokens, audio: 0 },
      ...(typeof usage.cost === "number" ? { reported_cost_usd: usage.cost } : {}),
    };
  }

  /** Hands the tool calls over. */
  #act(turn: Turn, reply: Reply, calls: Call[], thinking: Thinking[] | null): void {
    const made: ToolCall[] = [];
    reply.tool_calls = [];
    if (thinking) reply.reasoning_details = thinking;
    for (const call of calls) {
      // Hosts sometimes leave the id out or use it again, and a result must belong to one call only.
      const id = call.id && !this.#callIds.has(call.id) ? call.id : `call_${randomUUID()}`;
      this.#callIds.add(id);
      const args = readArguments(call.arguments);
      reply.tool_calls.push({ id, type: "function", function: { name: call.name, arguments: args && call.arguments.trim() ? call.arguments : "{}" } });
      // Every call needs an answer in the conversation, even when the real one never comes.
      this.#messages.push({ role: "tool", tool_call_id: id, content: NO_RESULT });
      made.push({ callId: id, name: call.name, arguments: args ?? {}, ...(args ? {} : { invalidArguments: call.arguments }) });
    }
    turn.waiting = new Set(made.map((call) => call.callId));
    turn.results = new Promise((resolve) => {
      turn.goOn = resolve;
      turn.stop.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    for (const call of made) if (!turn.over) this.emit("tool-call", call);
  }

  // -- Speak ----------------------------------------------------------------------------------

  /** Sends every finished sentence to speech and returns the unfinished rest. */
  #say(turn: Turn, reply: Reply, text: string, done: boolean): string {
    const { sentences, rest } = cutSentences(text, done);
    for (const words of sentences.map(forSpeech).filter(hasWords)) {
      if (turn.over) return "";
      const sentence: Sentence = { reply, text: words, ms: 0, complete: false, received: Promise.resolve(), out: Promise.resolve() };
      // Two at a time: this one waits until the one before last is out.
      sentence.out = this.#speak(turn, sentence, turn.sentences.at(-2)?.out, turn.sentences.at(-1));
      turn.sentences.push(sentence);
      this.emit("assistant-transcript", turn.sentences.map((s) => s.text).join(" "), false);
    }
    return rest;
  }

  async #speak(turn: Turn, sentence: Sentence, beforeLast: Promise<void> | undefined, before: Sentence | undefined): Promise<void> {
    const { signal } = turn.stop;
    const last = before?.out;
    const received = Promise.withResolvers<void>();
    sentence.received = received.promise;
    const { model, english, hindi, style, tokensPerSecond } = this.#setup.speak;
    // The voice stays the same to the end of the turn: a change in the middle would sound like a second person.
    turn.hindi ||= inHindi(sentence.text);
    const { voice, provider, price } = turn.hindi ? hindi : english;
    let bytes = 0;
    let audible = false;
    // OpenRouter reports no cost for speech, so it is worked out from the text and the sound.
    const estimate = (): ProviderUsage => {
      if (!tokensPerSecond) return { ...noUsage(price), characters: sentence.text.length, estimated: true };
      const received = bytes / BYTES_PER_MS / 1000;
      const seconds = sentence.complete ? received : Math.max(received, sentence.text.length / LETTERS_PER_SECOND);
      return {
        ...noUsage(price),
        input: { ...noUsage(price).input, text: Math.ceil((sentence.text.length + (style?.length ?? 0)) / LETTERS_PER_TOKEN) },
        output: { text: 0, audio: Math.ceil(seconds * tokensPerSecond) },
        estimated: true,
      };
    };
    try {
      await beforeLast;
      if (this.#oneByOne) await before?.received;
      await this.#billed(turn, estimate, async () => {
        const response = await this.#api.send("/audio/speech", signal, {
          model,
          input: sentence.text,
          voice,
          ...(style ? { instructions: style } : {}),
          response_format: "pcm",
          provider,
        }, {
          // A later sentence can wait while the one before it is heard.
          held: before ? () => (this.#oneByOne = true) : () => this.#held(turn),
          before: before?.received,
        });
        const type = response.headers.get("content-type");
        if (type?.includes("json")) {
          const { error } = (await response.json()) as { error?: { code?: number } };
          throw refusal(error?.code ?? 502, error, model);
        }
        const read = soundReader(type);
        const begin = withoutLead();
        const held: Uint8Array[] = [];
        let free = !last;
        last
          ?.then(() => {
            free = true;
            for (const sound of held) this.#hand(turn, sentence, sound);
          })
          .catch((error: unknown) => turn.stop.abort(explain(error)));
        const take = (made: Uint8Array): void => {
          // Silence is paid for as well.
          bytes += made.length;
          const sound = begin(made);
          if (sound.length === 0) return;
          audible = true;
          if (free) this.#hand(turn, sentence, sound);
          else held.push(sound);
        };
        for await (const piece of response.body!) {
          this.#alive(turn);
          take(read(piece));
        }
        take(read(null));
        received.resolve();
        if (!audible) throw new ChainError("protocol", "no_sound", "The voice model sent no sound for a sentence. Try again, or choose another voice.");
        await last;
        sentence.complete = true;
        return null;
      });
    } catch (error) {
      // What was said before this sentence is still heard to its end.
      await last;
      const reason = explain(error, signal);
      // This sentence may have been free. What it stops along with itself is charged.
      reason.unbilled = false;
      turn.stop.abort(reason);
    } finally {
      received.resolve();
    }
  }

  #hand(turn: Turn, sentence: Sentence, sound: Uint8Array): void {
    if (turn.over || turn.stop.signal.aborted) return;
    turn.firstSoundAt ??= performance.now();
    sentence.ms += sound.length / BYTES_PER_MS;
    this.emit("audio", sound);
  }
}

/** The words of a sentence that fit into the time the user listened to it. */
function heardPart(sentence: Sentence, ms: number): string {
  if (sentence.complete && ms + TAIL_MS >= sentence.ms) return sentence.text;
  const length = sentence.complete ? sentence.ms : Math.max(sentence.ms, (sentence.text.length / LETTERS_PER_SECOND) * 1000);
  const letters = (sentence.text.length * Math.min(ms, sentence.ms)) / length;
  let heard = "";
  for (const word of sentence.text.split(" ")) {
    const more = heard ? `${heard} ${word}` : word;
    if (more.length > letters) break;
    heard = more;
  }
  return heard && `${heard}—`;
}

/** The arguments of a call, or null when the model wrote something else. No text at all means none are needed. */
function readArguments(text: string): Record<string, unknown> | null {
  if (text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
