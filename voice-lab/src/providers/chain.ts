/**
 * Candidate C, the backup chain through OpenRouter: speech to text, a text model with tools, then
 * text to speech (spec 8.6, last line). OpenRouter transcribes only a finished recording, so nothing
 * can start before the user has stopped. From then on everything overlaps as far as it can:
 *
 *   hear ─► ready-made first words ─► sound
 *        ─► think ─► sentence 1 ─► speech ─► sound, held back until the first words are out
 *                 ─► sentence 2 ─► speech ─► sound, held back until sentence 1 is out
 *                 ─► tool calls ─► results ─► the sentence that came with the call, or think again
 *
 * The API is described at https://openrouter.ai/docs (read on 25 December 2026).
 */
import { randomUUID } from "node:crypto";
import { toSamples } from "../audio/pcm.ts";
import type { Env } from "../config.ts";
import { toolName } from "../content/load.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../contract.ts";
import type {
  Candidate, Character, ProviderUsage, ToolResult, VoiceProvider, VoiceSession, VoiceSessionEvents, VoiceSessionOptions,
} from "../contract.ts";
import { addressed, asksToAct, kindOf, together, withoutAddress, withoutAnnouncements, withoutRepeat, type FirstWords, type Phrase } from "./chain/first-words.ts";
import { secondsOf, unmeasured, writeDown, type Hear } from "./chain/hear.ts";
import { PauseFinder } from "./chain/pause.ts";
import { ChainError, explain, OpenRouter, PATIENCE, PRIVATE, refusal, UNSETTLED, type Patience } from "./chain/openrouter.ts";
import { readReply, type Call, type ChatUsage, type Thinking } from "./chain/reply.ts";
import { cutSentences, forSpeech, hasWords } from "./chain/sentences.ts";
import { soundReader, withoutLead, withoutTail } from "./chain/sound.ts";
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
  /** Spoken once beforehand, and played while the answer is being made. */
  first_words?: FirstWords;
  // An action with several uses names those that count: "reminders:create,cancel".
  /** Actions with nothing to report but that they have worked. The model writes that sentence at once, together with the call. */
  say_when_done?: string[];
  /** Actions that find something out, which takes a moment. The user hears so at once. */
  looks_up?: string[];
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
  /** This host is told the language of every sentence. By itself it takes Hindi for a language it cannot speak now and then, and refuses. */
  tell_language?: string;
  instructions?: Partial<Record<Character, string>>;
}
/** Names of tools, and which of their uses count. Null for all. */
type Uses = Map<string, string[] | null>;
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
  firstWords: FirstWords | null;
  sayWhenDone: Uses;
  looksUp: Uses;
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
  /** Which of the phrases it is that were spoken beforehand. No request belongs to it. */
  ready?: Phrase;
  /** What the model is told about it, when it waited for an action. */
  note?: { content: string };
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
  /** The user wants something done, as far as a rule can tell. */
  order: boolean;
  replies: Reply[];
  sentences: Sentence[];
  /** Requests that are running and have not been counted yet: what each is thought to cost. */
  open: Set<() => ProviderUsage>;
  /** Tool calls whose results are still to come. `goOn` is called when the last one is in. */
  waiting: Set<string>;
  goOn: () => void;
  /** What the earlier replies have called. The model has seen their results. */
  called: "nothing" | "look-ups" | "actions";
  /** An action of the last reply that called any has not worked. */
  failed: boolean;
  /** How often the model wanted to say that something is done, without an action that has worked. */
  empty: number;
  /** The form of address has been used. */
  addressed: boolean;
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
/** The shared rules ask for an acknowledgement before a slow action. The first words are one. */
const firstWordsRule = (example: string): string =>
  `The note can also hold a word or two that the app has already said for you, such as "${example}" They only bridge the wait. They do not ` +
  "change what you do: where a tool fits, call it at once and write nothing beside it. Where you answer in words, go straight on from " +
  "there, and use neither those words nor the form of address again. When the user only tells you something and asks for nothing, " +
  "call no tool: answer, and offer your help.";
/** Not an action: the chain takes this call itself, and nobody else sees it. */
const DONE = "say_when_done";
const DONE_RULE =
  `When the user wants something done, first call every tool that takes, and in the same reply also ${DONE}, with the sentence you want ` +
  "to say once they have all worked. It is spoken only then, so it is the one way to say that something is done. " +
  `For "open Chrome" these are two calls: app_open with the name, and ${DONE} with "Chrome is open." ` +
  "If the user also asks something that you know, the same sentence answers it.";
/** Added to the description of every action that has nothing else to report. */
const WITH_DONE = ` Always together with ${DONE}, unless you need its result or still have something to do after it.`;
const DONE_TOOL = {
  name: DONE,
  description:
    "Say one short sentence as soon as every action of this reply has worked. Call it after them, in the same reply, and never alone. " +
    "It may claim only what these actions do. Not together with a tool that looks something up, because you have to see its result first, " +
    "and not when you still have something to do afterwards.",
  parameters: {
    type: "object",
    properties: { text: { type: "string", description: "The sentence in the user's language, such as 'The volume is at thirty.' One for all the actions." } },
    required: ["text"],
  },
};
/** What the model is told about a sentence that was not spoken. */
const UNSAID = {
  failed: "Not said, because an action has not worked. Tell the user what happened.",
  results: "Not said, because there is a result to answer from.",
  empty: "Not said, because nothing was done. Call the action first. If there is none to call, answer in plain words.",
  missing: "Not said, because the sentence was missing.",
  answered: "Not said, because you have already answered in words.",
  unheard: "The user has not heard it to its end.",
};
const SAID = JSON.stringify({ ok: true, summary: "It was said." });
const unsaid = (why: keyof typeof UNSAID): string => JSON.stringify({ ok: false, summary: UNSAID[why] });
/**
 * After a few Hindi sentences the model stays in Hindi, even when the user has gone back to English. This prevents it.
 * In front of the words it did not help. A note that asked for an answer led to more talk and fewer actions.
 */
const languageNote = (hindi: boolean, said: string | null): string =>
  `(Language: ${hindi ? "Hindi or Hinglish" : "English"}${said ? `. Already said: "${said}"` : ""})`;
/** The shared rules ask for the same. This adds what stays in English letters. */
const DEVANAGARI =
  "Write every Hindi word in Devanagari, never in Roman letters. Names of apps and files and other English words stay in English letters.\n" +
  "When the note says Hindi or Hinglish, everything you say is in it, also when you refuse, ask back or report a problem: " +
  "\"माफ़ कीजिए, यह मुझसे नहीं होगा।\" and not \"I'm afraid I can't do that.\"";
const inHindi = (text: string): boolean => /\p{Script=Devanagari}/u.test(text);
/** English words are written down in Latin letters, and Hindi words in their own. */
const saidInHindi = (words: string): boolean => /[^\P{L}\p{Script=Latin}]/u.test(words);
/**
 * Room for two short documents in the tool calls of one reply; a spoken reply needs about 60.
 * OpenRouter holds back credit for the whole allowance of every request, so it stays low.
 */
const MAX_TOKENS = 1500;
/** Sentences that a model writes before it calls an action. Once there are more, it is an answer. */
const MOST_BEFORE_A_CALL = 2;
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
  ready: ReadySounds = READY,
): VoiceProvider {
  return {
    id: candidate.id,
    async connect(options) {
      try {
        if (options.turnDetection !== "client") {
          throw new ChainError("other", "turn_detection", "The backup chain cannot decide when you have finished, because its speech-to-text only takes finished recordings. Let the page decide that, not the voice model.");
        }
        const setup = readSetup(candidate, env, options);
        const api = new OpenRouter(env, limits);
        // There is no session to open. This proves the key, and leaves connections open for the first turn.
        api.warm();
        await api.checkKey(limits.connectMs);
        return new ChainSession(api, setup, options, limits.silentMs, ready);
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

function readSetup(candidate: Candidate, env: Env, { voice: voiceId, address }: VoiceSessionOptions): Setup {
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
  const told = (language: string): object => (speak.tell_language ? { ...provider, options: { [speak.tell_language]: { language } } } : provider);
  const english: Way = { voice, provider: told("en"), price: speak.model };
  // In a blend, the first voice decides the language. A tenth of it is not heard.
  const hindi: Way = other
    ? { voice: `${other}(1)+${voice}(9)`, provider: { ...PRIVATE, only: [speak.blend_host] }, price: `${speak.model}@${speak.blend_host}` }
    : { ...english, provider: told("hi") };
  const uses = (list: string[] = []): Uses => new Map(list.map((entry) => {
    const [id = "", some] = entry.split(":");
    return [toolName(id), some?.split(",") ?? null];
  }));
  return {
    hear,
    hearAfterMs: options.hear_after_ms,
    think: options.think,
    firstWords: options.first_words ? addressed(options.first_words, address ?? "") : null,
    sayWhenDone: uses(options.say_when_done),
    looksUp: uses(options.looks_up),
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
  readonly #ready: ReadyWords | null;
  readonly #address: string;
  #messages: Message[];
  /** What has been said since the last turn was committed. */
  #audio: Uint8Array[] = [];
  #pauses: PauseFinder;
  #early: Early | null = null;
  /** What was begun in a pause for nothing. It is charged with the next turn. */
  #wasted: ProviderUsage[] = [];
  /** The last turn, also when it is over: its sound can still be playing. */
  #turn: Turn | null = null;
  #closed = false;
  /** The balance is too low for two sentences at once, so each waits until the one before has arrived. */
  #oneByOne = false;
  /** Learned from the provider's own count. */
  #lettersPerToken = LETTERS_PER_TOKEN;

  constructor(api: OpenRouter, setup: Setup, options: VoiceSessionOptions, silentMs: number, ready: ReadySounds) {
    super();
    this.#api = api;
    this.#setup = setup;
    this.#silentMs = silentMs;
    const tools = [
      ...options.tools.map((tool) => (setup.sayWhenDone.has(tool.name) ? { ...tool, description: tool.description + WITH_DONE } : tool)),
      ...(setup.sayWhenDone.size > 0 && options.tools.length > 0 ? [DONE_TOOL] : []),
    ];
    this.#tools = tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } }));
    const rules = [
      SPOKEN, setup.firstWords ? firstWordsRule(setup.firstWords.english.request[0] ?? "") : "", setup.sayWhenDone.size > 0 ? DONE_RULE : "",
      setup.speak.devanagari ? DEVANAGARI : "",
    ];
    this.#system = { role: "system", content: `${options.instructions}\n\n${rules.filter(Boolean).join("\n")}` };
    this.#address = options.address ?? "";
    this.#ready = setup.firstWords && new ReadyWords(api, setup.speak, setup.firstWords, ready);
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
    if (!turn?.waiting.delete(callId)) return;
    if (!result.ok) turn.failed = true;
    if (turn.waiting.size === 0) turn.goOn();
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
      over: false, stop: new AbortController(), audio: typeof input === "string" ? [] : input, early, hindi: false, order: false, replies: [], sentences: [],
      open: new Set(), waiting: new Set(), goOn: () => {}, called: "nothing", failed: false, empty: 0, addressed: false, firstSoundAt: null,
      held: false, done: Promise.resolve(),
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
      turn.order = asksToAct(words);
      // Hinglish is often typed in Latin letters, so typed words do not show their language.
      const content = typed === null ? `${words}\n\n${languageNote(turn.hindi, this.#begin(turn, words))}` : words;
      this.#messages.push({ role: "user", content });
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
    if (turn.sentences.length > 0) this.emit("assistant-transcript", turn.replies.map((r) => r.content).filter(Boolean).join(" "), true);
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
      if (sentence.note) sentence.note.content = text === sentence.text ? SAID : unsaid("unheard");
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
    if (turn.held || turn.over || turn.sentences.some((s) => !s.ready && s.ms > 0)) return;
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

  /** Plays the ready-made first words that fit, and returns them. The model is told of them and does not write them. */
  #begin(turn: Turn, words: string): string | null {
    const kind = kindOf(words);
    return kind && this.#playReady(turn, kind);
  }

  #playReady(turn: Turn, kind: Phrase): string | null {
    const found = this.#ready?.pick(kind, turn.hindi);
    if (!found) return null;
    const { text, sound } = found;
    turn.addressed ||= withoutAddress(text, this.#address) !== text;
    const reply: Reply = { role: "assistant", content: text };
    turn.replies.push(reply);
    const sentence: Sentence = { reply, text, ready: kind, ms: 0, complete: true, received: Promise.resolve(), out: Promise.resolve() };
    turn.sentences.push(sentence);
    this.emit("assistant-transcript", turn.sentences.map((s) => s.text).join(" "), false);
    this.emit("first-words", sound.length / BYTES_PER_MS);
    this.#hand(turn, sentence, sound);
    return text;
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
   * The user went on speaking, so there is more to write down than was sent. Letting the request run on would
   * save its connection, but with a low balance the next one would then have to wait until it is paid for.
   */
  #dropEarly(): void {
    if (!this.#early) return;
    this.#early.stop.abort();
    this.#wasted.push(unmeasured(this.#setup.hear, this.#early.recording));
    this.#early = null;
    // The user still speaks, so there is time for it.
    if (!this.#closed) this.#api.openAgain();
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
      // It keeps saying that something is done without doing it. Now it has to answer in words.
      ...(turn.empty > 1 ? { tool_choice: "none" } : {}),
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
    const made: Made = { count: 0, silent: true, lookUps: true, beside: "", lines: [], unusable: 0 };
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
      const begun = turn.sentences[0]?.ready;
      // Asked to do something, it now and then says what it has found, and only then looks. That is never more than two sentences.
      let held = turn.called === "nothing" && begun !== undefined && (turn.order || begun === "go_on");
      for await (const part of readReply(response.body!, model, alive)) {
        signal.throwIfAborted();
        if (part.type === "text") {
          rest += part.text;
          if (held) held = cutSentences(rest, true).sentences.length <= MOST_BEFORE_A_CALL;
          if (!held) rest = this.#say(turn, reply, rest, false);
        } else if (part.type === "text-end") {
          // Beside a call. After the first words nobody needs an announcement, and an answer goes with the sentence that waits.
          const beside = part.calls && begun && !turn.sentences.some((s) => s.reply === reply);
          if (beside && hasWords(rest)) made.beside = withoutAnnouncements(rest);
          rest = beside ? "" : this.#say(turn, reply, rest, true);
        } else if (part.type === "usage") usage = this.#count(part.usage, sent);
        else if (part.type === "call") this.#act(turn, reply, part.call, made);
        else {
          reply.content = turn.sentences.filter((s) => s.reply === reply).map((s) => s.text).join(" ") || null;
          if (part.thinking && part.calls.length > 0) reply.reasoning_details = part.thinking;
          for (const call of part.calls.slice(reply.tool_calls?.length ?? 0)) this.#act(turn, reply, call, made);
        }
      }
      return usage;
    });
    if (!reply.tool_calls) return false;
    if (turn.waiting.size > 0) {
      await new Promise<void>((resolve) => {
        turn.goOn = resolve;
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    signal.throwIfAborted();
    return !this.#finishLines(turn, reply, made);
  }

  /** Lets the sentence that came with the actions be heard if they have all worked. True when the turn is complete with it. */
  #finishLines(turn: Turn, reply: Reply, { count, silent, lookUps, beside, lines, unusable }: Made): boolean {
    let why = count === 0 ? this.#alone(turn, reply, lines) : !silent ? "results" : turn.failed ? "failed" : null;
    if (count === 0 && turn.called !== "nothing" && beside && (why === "empty" || lines.length === 0)) {
      // The results are in, and it calls nothing more. So what it wrote is the answer.
      this.#say(turn, reply, beside, true);
      why = "answered";
    }
    if (count > 0 && turn.called !== "actions") turn.called = lookUps ? "look-ups" : "actions";
    if (count === 0 && (why ? why !== "answered" : unusable > 0)) turn.empty++;
    for (const { sentence, note, decide } of lines) {
      note.content = why ? unsaid(why) : SAID;
      if (!why && sentence) {
        sentence.note = note;
        this.#messages.push(sentence.reply);
        turn.replies.push(sentence.reply);
        turn.sentences.push(sentence);
        this.emit("assistant-transcript", turn.sentences.map((s) => s.text).join(" "), false);
      }
      decide(!why);
    }
    return why === "answered" || (!why && lines.length > 0);
  }

  /** Why a sentence is not heard that came without an action in the same reply. It can still follow those of an earlier one. */
  #alone(turn: Turn, reply: Reply, lines: DoneLine[]): keyof typeof UNSAID | null {
    if (turn.sentences.some((s) => s.reply === reply)) return "answered";
    if (turn.called === "nothing") return "empty";
    if (turn.failed) return "failed";
    // "Two bills. Which one shall I open?" is an answer. "The bill is open." is not true after a search.
    return turn.called === "actions" || /[?？]\s*$/.test(lines.at(-1)?.sentence?.text ?? "") ? null : "empty";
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

  /** Hands one tool call over, or keeps the sentence that goes with the others. */
  #act(turn: Turn, reply: Reply, { id: given, name, arguments: text }: Call, made: Made): void {
    // Hosts sometimes leave the id out or use it again, and a result must belong to one call only.
    const id = given && !this.#callIds.has(given) ? given : `call_${randomUUID()}`;
    this.#callIds.add(id);
    const args = readArguments(text);
    (reply.tool_calls ??= []).push({ id, type: "function", function: { name, arguments: args && text.trim() ? text : "{}" } });
    // Every call needs an answer in the conversation, even when the real one never comes.
    const answer = { role: "tool" as const, tool_call_id: id, content: NO_RESULT };
    this.#messages.push(answer);
    if (name === DONE) {
      const text = args?.["text"];
      if (typeof text === "string" && hasWords(text)) {
        made.lines.push(this.#prepare(turn, made, made.lines.length > 0 ? text : together(made.beside, text), answer));
      } else {
        answer.content = unsaid("missing");
        made.unusable++;
      }
      return;
    }
    if (made.count++ === 0) turn.failed = false;
    const counts = (uses: Uses): boolean => uses.get(name) === null || uses.get(name)?.includes(String(args?.["op"])) === true;
    made.silent &&= counts(this.#setup.sayWhenDone);
    made.lookUps &&= counts(this.#setup.looksUp);
    turn.waiting.add(id);
    if (turn.over) return;
    this.emit("tool-call", { callId: id, name, arguments: args ?? {}, ...(args ? {} : { invalidArguments: text }) });
    // Only while nothing but the first words has been heard: a second search must not say it again.
    if (counts(this.#setup.looksUp) && turn.sentences.length === 1 && turn.sentences[0]!.ready) this.#playReady(turn, "look_up");
  }

  /** Has a sentence spoken that is heard only if the actions work. The first words can have said all of it already. */
  #prepare(turn: Turn, made: Made, written: string, note: DoneLine["note"]): DoneLine {
    const text = made.lines.length > 0 ? withoutAddress(forSpeech(written), this.#address) : this.#toSay(turn, written);
    if (!hasWords(text)) return { sentence: null, note, decide: () => {} };
    const { promise, resolve } = Promise.withResolvers<boolean>();
    turn.stop.signal.addEventListener("abort", () => resolve(false), { once: true });
    const sentence: Sentence = {
      reply: { role: "assistant", content: text }, text, ms: 0, complete: false, received: Promise.resolve(), out: Promise.resolve(),
    };
    const before = [...turn.sentences, ...made.lines.flatMap((line) => line.sentence ?? [])];
    sentence.out = this.#speak(turn, sentence, before.at(-2)?.out, before.at(-1), promise);
    return { sentence, note, decide: resolve };
  }

  // -- Speak ----------------------------------------------------------------------------------

  /** What is given to speech. Right after ready-made words, it must not begin with them again. */
  #toSay(turn: Turn, written: string): string {
    let next = forSpeech(written);
    if (!this.#ready) return next;
    const last = turn.sentences.at(-1);
    // Only the last of them: after "Yes, sir. I'm checking now." a yes is the answer.
    if (last?.ready) next = withoutRepeat(next, last.text, last.ready, this.#address);
    const bare = withoutAddress(next, this.#address);
    if (turn.addressed) return bare;
    turn.addressed = bare !== next;
    return next;
  }

  /** Sends every finished sentence to speech and returns the unfinished rest. */
  #say(turn: Turn, reply: Reply, text: string, done: boolean): string {
    const { sentences, rest } = cutSentences(text, done);
    // The last one waits until it is known what follows it, a matter of a few hundredths of a second.
    const waits = !done && turn.sentences[0]?.ready && !hasWords(rest) ? (sentences.pop() ?? "") : "";
    for (const written of sentences) {
      if (turn.over) return "";
      const words = this.#toSay(turn, written);
      if (!hasWords(words)) continue;
      const sentence: Sentence = { reply, text: words, ms: 0, complete: false, received: Promise.resolve(), out: Promise.resolve() };
      // Two at a time: this one waits until the one before last is out.
      sentence.out = this.#speak(turn, sentence, turn.sentences.at(-2)?.out, turn.sentences.at(-1));
      turn.sentences.push(sentence);
      this.emit("assistant-transcript", turn.sentences.map((s) => s.text).join(" "), false);
    }
    return waits + rest;
  }

  /** With `allowed`, the sound is held back until it says yes. After a no, nobody hears it. */
  async #speak(
    turn: Turn, sentence: Sentence, beforeLast: Promise<void> | undefined, before: Sentence | undefined, allowed?: Promise<boolean>,
  ): Promise<void> {
    const { signal } = turn.stop;
    const last = before?.out;
    // Whatever keeps this sentence back. Its answer is whether it is heard at all.
    const mayBegin = last || allowed ? Promise.all([allowed ?? true, last]).then(([yes]) => yes) : null;
    if (before?.ready) before = undefined;
    const received = Promise.withResolvers<void>();
    sentence.received = received.promise;
    const { style, tokensPerSecond } = this.#setup.speak;
    // The voice stays the same to the end of the turn: a change in the middle would sound like a second person.
    const hindi = (turn.hindi ||= inHindi(sentence.text));
    const { price } = hindi ? this.#setup.speak.hindi : this.#setup.speak.english;
    let bytes = 0;
    let audible = false;
    let whole = false;
    // OpenRouter reports no cost for speech, so it is worked out from the text and the sound.
    const estimate = (): ProviderUsage => {
      if (!tokensPerSecond) return { ...noUsage(price), characters: sentence.text.length, estimated: true };
      const received = bytes / BYTES_PER_MS / 1000;
      const seconds = whole ? received : Math.max(received, sentence.text.length / LETTERS_PER_SECOND);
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
        const { pieces, read } = await askForSpeech(this.#api, this.#setup.speak, sentence.text, hindi, signal, {
          // A later sentence can wait while the one before it is heard.
          held: before ? () => (this.#oneByOne = true) : () => this.#held(turn),
          before: before?.received,
        });
        const begin = withoutLead();
        let held: Uint8Array[] = [];
        let free = !mayBegin;
        mayBegin
          ?.then((yes) => {
            free = yes;
            if (yes) for (const sound of held) this.#hand(turn, sentence, sound);
            held = [];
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
        for await (const piece of pieces) {
          this.#alive(turn);
          take(read(piece));
        }
        take(read(null));
        received.resolve();
        if (!audible) throw noSound();
        whole = true;
        return null;
      });
      // The request is over. An action that takes long is not a silent provider.
      await mayBegin;
      sentence.complete = !signal.aborted;
    } catch (error) {
      // What was said before this sentence is still heard to its end. One that nobody will hear stops nothing.
      if ((await mayBegin) === false) return;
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

/** The sentence that came with a reply's actions. */
interface DoneLine {
  /** Null when the first words have said it already. */
  sentence: Sentence | null;
  /** What the model is told about it. */
  note: { content: string };
  /** Whether it is heard. */
  decide: (yes: boolean) => void;
}
/** What one reply of the text model has called. */
interface Made {
  /** Actions. */
  count: number;
  /** None of them has a result that the answer needs. */
  silent: boolean;
  /** They all only find something out. */
  lookUps: boolean;
  /** What was written before the calls and is more than an announcement. */
  beside: string;
  /** Mostly one, for all the actions. */
  lines: DoneLine[];
  /** Such sentences without any words. */
  unusable: number;
}

const noSound = (): ChainError =>
  new ChainError("protocol", "no_sound", "The voice model sent no sound for a sentence. Try again, or choose another voice.");

/** Asks for one sentence. Its sound comes in pieces, which `read` turns into samples. */
async function askForSpeech(
  api: OpenRouter, { model, english, hindi, style }: Setup["speak"], text: string, inHindi: boolean, signal: AbortSignal,
  waiting?: Parameters<OpenRouter["send"]>[3],
): Promise<{ pieces: AsyncIterable<Uint8Array>; read: ReturnType<typeof soundReader> }> {
  const { voice, provider } = inHindi ? hindi : english;
  const response = await api.send("/audio/speech", signal, {
    model, input: text, voice, ...(style ? { instructions: style } : {}), response_format: "pcm", provider,
  }, waiting);
  const type = response.headers.get("content-type");
  if (type?.includes("json")) {
    const { error } = (await response.json()) as { error?: { code?: number } };
    throw refusal(error?.code ?? 502, error, model);
  }
  return { pieces: response.body!, read: soundReader(type) };
}

/** Ready-made words by voice and text. They are spoken once, for all conversations until the lab stops. */
type ReadySounds = Map<string, Promise<Uint8Array | null>>;
const READY: ReadySounds = new Map();
/** Phrases asked for at the same time, each in all its takes. The first turn may need the connections too. */
const READY_AT_ONCE = 2;
const READY_LIMIT_MS = 15_000;
/** HeyGen's voice often says a very short text twice. The shortest take is nearly always one where it did not. */
const TAKES = 3;

/** The first words in the voice of this conversation. What they cost is left out: a few paise, once. */
class ReadyWords {
  readonly #words: FirstWords;
  /** What has arrived by now. */
  readonly #sounds = new Map<string, Uint8Array>();
  /** How often each kind was used, so that the phrases take turns. */
  readonly #used = new Map<string, number>();

  constructor(api: OpenRouter, speak: Setup["speak"], words: FirstWords, ready: ReadySounds) {
    this.#words = words;
    const jobs = (["english", "hindi"] as const).flatMap((language) => [...new Set(Object.values(words[language]).flat())].map((text) => ({ text, hindi: language === "hindi" })));
    const work = async (): Promise<void> => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const { text, hindi } = job;
        const key = JSON.stringify([speak.model, (hindi ? speak.hindi : speak.english).voice, speak.style ?? "", text]);
        const made = ready.get(key) ?? speakReady(api, speak, text, hindi).catch(() => null);
        ready.set(key, made);
        const sound = await made;
        if (sound) this.#sounds.set(text, sound);
        // Without them the answer begins a little later. The next conversation tries again.
        else ready.delete(key);
      }
    };
    for (let i = 0; i < READY_AT_ONCE; i++) void work();
  }

  pick(kind: Phrase, hindi: boolean): { text: string; sound: Uint8Array } | null {
    const language = hindi ? "hindi" : "english";
    const phrases = this.#words[language][kind].filter((text) => this.#sounds.has(text));
    const count = this.#used.get(language + kind) ?? 0;
    this.#used.set(language + kind, count + 1);
    const text = phrases[count % phrases.length];
    return text === undefined ? null : { text, sound: this.#sounds.get(text)! };
  }
}

async function speakReady(api: OpenRouter, speak: Setup["speak"], text: string, hindi: boolean): Promise<Uint8Array> {
  // Without the full stop it says fewer of them twice.
  const bare = text.replace(/[\s,.!?।…]+$/u, "");
  const takes = await Promise.allSettled(Array.from({ length: TAKES }, () => speakOnce(api, speak, bare, hindi)));
  const sounds = takes.filter((take) => take.status === "fulfilled").map((take) => take.value);
  if (sounds.length === 0) throw noSound();
  return sounds.reduce((shortest, sound) => (sound.length < shortest.length ? sound : shortest));
}

async function speakOnce(api: OpenRouter, speak: Setup["speak"], text: string, hindi: boolean): Promise<Uint8Array> {
  const { pieces, read } = await askForSpeech(api, speak, text, hindi, AbortSignal.timeout(READY_LIMIT_MS));
  const begin = withoutLead();
  const sound: Uint8Array[] = [];
  for await (const piece of pieces) sound.push(begin(read(piece)));
  sound.push(begin(read(null)));
  const all = withoutTail(new Uint8Array(Buffer.concat(sound)));
  if (all.length === 0) throw noSound();
  return all;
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
