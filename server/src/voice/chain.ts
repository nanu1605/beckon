import { randomUUID } from "node:crypto";
import { setMaxListeners } from "node:events";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import type { Log } from "../lib/log.ts";
import { asksFor } from "../actions/asked.ts";
import { needsApproval } from "../actions/results.ts";
import { type About, aboutOf, asksForWords, beginsText, type Claim, claimAfterLooking, claimIn, isAboutAnother, ordersThePc, saysItIsBack } from "./claims.ts";
import { Emitter } from "./emitter.ts";
import { addressed, asksToAct, deservesThanks, inHindiLetters, isGrave, isThanks, isWholeAnswer, kindOf, type Phrase, together, withoutAddress, withoutAnnouncements, withoutRepeat } from "./first-words.ts";
import { heardPart, type Spoken } from "./heard.ts";
import { Book, patiently, Try } from "./patience.ts";
import { type ProviderUsage, SPEAKS_ON_MS, type ToolDefinition, VoiceFailure, type VoiceProvider, type VoiceSession, type VoiceSessionEvents, type VoiceSessionOptions } from "./provider.ts";
import { isHindi } from "./language.ts";
import { type Ready, ReadyWords } from "./ready.ts";
import { claimNote, DONE, forModel, fromTheApp, languageNote, NO_RESULT, NOT_NOW, SAID, TOO_LONG, type Unsaid, unsaid } from "./rules.ts";
import { cutSentences, forSpeech, hasWords, inHindi } from "./sentences.ts";
import { type Ask, type Call, failureOf, type Job, type Message, type Question, type Services } from "./services.ts";
import type { ChainSettings } from "./settings.ts";
import { INPUT_BYTES_PER_MS, joined, OUTPUT_BYTES_PER_MS, withoutLead } from "./sound.ts";
import { speakable } from "./speakable.ts";

/**
 * A voice made of three services: one writes down what the user says, one thinks, and one speaks (spec 8.6, last line). Only a
 * finished recording can be written down, so nothing can start before the user has paused. From then on everything overlaps
 * as far as it can:
 *
 *     hear ─► ready-made first words ─► sound
 *          ─► think ─► sentence 1 ─► speak ─► sound, held back until the first words are out
 *                   ─► sentence 2 ─► speak ─► sound, held back until sentence 1 is out
 *                   ─► actions ─► results ─► the sentence that came with them, or think again
 */

/** Less than this is a key that was only tapped. */
const SHORTEST_MS = 100;
/** What comes after the end of the words, as long as a key is held, can be a word in a low voice. Less than this is no word. */
const LAST_WORD_MS = 300;
/** Whoever speaks for longer than this pauses many times. Then it is written down again only when half as much has come again, because every time is paid for. */
const LONG_MS = 10_000;
const MORE_AGAIN = 1.5;
/** Sentences that a model writes before it calls an action. Once there are more, it is an answer. */
const MOST_BEFORE_A_CALL = 2;
/** After this many replies with actions, the model has to answer in words. */
const MOST_ROUNDS = 8;
const ANYTHING = "*";
/** So often it may call something although it was told that it can't, and so often begin something that is too long for one reply. */
const MOST_UNASKED = 1;
const MOST_CUT = 1;
const MOST_IN_A_SUMMARY = 600;
/** Nobody listens to more than this. With actions, a reply may be longer, because a document stands in it. */
const MOST_LETTERS = 6_000;
/** The voices need about this long for a letter. A sentence has time if the user hears the ones before it for longer than the slowest host takes, with a second try. */
const MS_A_LETTER = 55;
const COVERED_MS = 1_600;
/** The least that each step can be asked for. */
const CHECK = { sound: new Uint8Array(200 * INPUT_BYTES_PER_MS), question: "Say yes.", most: 16, line: "Yes." };

/** Names of actions, and which of their uses count. Undefined for all. */
type Uses = Map<string, string[] | undefined>;
type Reply = Extract<Message, { role: "assistant" }>;

/** The steps of a turn. Each has hosts of its own that can fail. */
const STEPS = ["hear", "think", "speak"] as const;
type StepName = (typeof STEPS)[number];

/** One sentence on its way to the user. */
interface Sentence extends Spoken {
  reply: Reply;
  /** Which of the phrases it is that were spoken beforehand. No request belongs to it. */
  ready?: Phrase;
  /** What the model is told about it, when it has waited for an action. */
  note?: { text: string };
  /** Settles when all of its sound has been handed on. It never fails: a failure stops the turn. */
  out: Promise<void>;
}

interface Turn {
  how: "spoken" | "typed" | "prompt";
  /** The reply is to be heard, and not only read. */
  aloud: boolean;
  over: boolean;
  /** Stops every request of the turn. A `VoiceFailure` as the reason also ends the turn with it. */
  stop: AbortController;
  /** The recording, until it has been written down. */
  audio: Uint8Array[];
  /** The request for it that was begun in the last pause. */
  early: Try<string> | undefined;
  /** What the user had said just before, if they have only gone on. */
  before: string;
  /** What the user wants, and the message that holds it. */
  asked: { words: string; message: Message } | undefined;
  /** The user spoke Hindi, or the answer is in Hindi. */
  hindi: boolean;
  /** The user wants something done, as far as a rule can tell. */
  order: boolean;
  /** Something is to be done on the PC, and not only looked at. */
  ordered: boolean;
  /** Something is to be as it was before: "Undo that." "Bring them back." */
  wantsBack: boolean;
  /** What the answer can be about. */
  about: About;
  /** The answer is what the user wants to say to somebody, in whatever language. */
  forTheUser: boolean;
  /** What is said now is a text that somebody else is to read or to say: in quotes, or after "Dear Sir". */
  quoted: boolean;
  letter: boolean;
  replies: Reply[];
  sentences: Sentence[];
  /** Its requests. */
  book: Book;
  /** Messages that the model needs only in this turn. */
  passing: Set<Message>;
  /** Actions whose results are still to come. `goOn` is called when the last one is in. */
  waiting: Map<string, Waiting>;
  goOn: () => void;
  rounds: number;
  /** Replies with a call that was not allowed, and those that were cut off because they were too long. */
  unasked: number;
  cut: number;
  /** What the earlier replies have called. The model has seen their results. */
  called: "nothing" | "look-ups" | "actions";
  /** An action of the last reply that called any has not worked. And one says more than that it has worked. */
  failed: boolean;
  tells: boolean;
  /** An action has worked, so something may be called done. A search does not count. */
  worked: boolean;
  /** The names of the actions that have worked. */
  did: Set<string>;
  /** Something was looked up: only in the list of files, or how things really are. */
  looked: "list" | "really" | undefined;
  /** An action has at least given a result that says how things are. */
  answered: boolean;
  /** An action waits for the user's approval. */
  asks: boolean;
  /** An action has brought the answer in finished words. */
  given: string | undefined;
  /** What the user still has to hear of: the results of these since the model has last said anything, and in which reply they were called. */
  untold: { name: string; round: number }[];
  /** How often the model wanted to say that something is done, although no action has worked: with the call for it, and in plain words. */
  empty: number;
  claims: number;
  /** The form of address has been used. */
  addressed: boolean;
  firstSoundAt: number | undefined;
  /** What has been handed out until now is heard until then, if the app plays it at once. */
  heardUntil: number;
  /** How much of it the user has listened to. It never grows again. */
  heardMs: number;
  /** The last final text. */
  said: string;
  done: Promise<void>;
}

/** An action whose result is still to come. */
interface Waiting {
  name: string;
  /** It only finds something out, and this one only in the list of files. */
  looks: boolean;
  searches: boolean;
  /** It has nothing to report but that it has worked. */
  silent: boolean;
}

/** The sentence that came with the actions of a reply. */
interface DoneLine {
  /** Missing when the first words have said it already. */
  sentence?: Sentence;
  note: { text: string };
  /** Whether it is heard. */
  decide: (yes: boolean) => void;
}
/** What one reply of the text model has brought. */
interface Made {
  reply: Reply;
  /** It may still call an action. */
  mayCall: boolean;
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
  /** It says something that is not true, as far as is known. Nothing of the reply is heard from here on. */
  claim?: { text: string; what: Claim };
  /** It was too long, and its last call has not arrived. */
  cut?: true;
}

export interface Extras {
  log?: Log;
  /** What is paid for outside of any conversation: the ready-made words, the health checks and a summary that has failed. */
  spent?: (usage: ProviderUsage) => void;
}

/** "Regards, Rohan" */
const ENDS_A_LETTER = /(?:^|[.!?,] )(?:(?:[Bb]est|[Kk]ind|[Ww]arm|[Mm]any) )?(?:[Rr]egards|[Ww]ishes|[Tt]hanks|[Tt]hank you|[Ss]incerely|[Yy]ours(?: \p{L}+)?|[Cc]heers|धन्यवाद)[,.!]?(?: \p{Lu}[\p{L}\p{M}]*){0,3}[.!]?$/u;
const usesOf = (list: string[]): Uses => new Map(list.map((entry) => {
  const [id = "", some] = entry.split(":");
  return [id.replaceAll(".", "_"), some?.split(",")];
}));
/** Without the questions that were stopped before their answer, or after nothing but the first words. The model would answer them with the next one. */
const answered = (said: { role: "user" | "assistant"; text: string }[]): Message[] => said.filter(({ role, text }, i) => {
  const next = said[i + 1];
  return hasWords(text) && (role === "assistant" || (next?.role === "assistant" && hasWords(next.text)));
});
/** The PC or the server has done it, and there is something about it that the user has to hear: the file is not attached, one window is still open. */
const tellsMore = ({ data }: ActionResult): boolean => data["tell"] === true;
const textOf = (turn: Turn): string => turn.replies.map(({ text }) => text).filter(Boolean).join(" ");
/** Leaves out the silence before the voice begins. It is the only thing that the user waits for at that moment. */
const fromTheVoice = (job: Job<Uint8Array>): Job<Uint8Array> => ({ usage: () => job.usage(), [Symbol.asyncIterator]: () => withoutLead(job) });
/** The arguments of a call, or nothing when the model wrote something else. No text at all means that none are needed. */
const readArguments = (text: string): Record<string, unknown> | undefined => {
  if (text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

export const createChain = (id: string, services: Services, settings: ChainSettings, { log, spent = () => {} }: Extras = {}): VoiceProvider => {
  const ready = new ReadyWords(services, settings.first_words, spent);
  /** When each step has last worked. */
  const worked: Record<StepName, number> = { hear: -Infinity, think: -Infinity, speak: -Infinity };
  const learn = (step: StepName, works: boolean): void => { worked[step] = works ? performance.now() : -Infinity; };
  const pay = (job: Job<unknown>): void => {
    const usage = job.usage();
    if (usage) spent(usage);
  };
  return {
    id,

    async connect(options) {
      // There is no line to open. This proves the key, and leaves connections open for the first turn.
      services.warm();
      await services.check(AbortSignal.timeout(settings.patience.connect_ms));
      return new ChainSession(services, settings, options, ready.of(options.voice, options.address), learn, log);
    },

    /** Asks a step for next to nothing. The text model always, and the others only if nothing is known of them, because they cost more. */
    async check(signal) {
      const asks: Record<StepName, (how: Ask) => Job<unknown>> = {
        hear: (how) => services.hear(CHECK.sound, how),
        think: (how) => services.think({ conversation: randomUUID(), messages: [{ role: "user", text: CHECK.question }], tools: [], most: CHECK.most }, how),
        speak: (how) => fromTheVoice(services.speak({ text: CHECK.line, voice: settings.voices.sterling, hindi: false, soon: false }, how)),
      };
      const unknown = STEPS.filter((step) => step === "think" || performance.now() - worked[step] > settings.trust_ms);
      await Promise.all(unknown.map(async (step) => {
        try {
          for await (const _ of patiently({ name: step, ask: asks[step], patience: settings.patience[step], silentMs: settings.patience.silent_ms, signal, book: new Book(pay) }));
          learn(step, true);
        } catch (error) {
          learn(step, false);
          throw failureOf(error, signal);
        }
      }));
    },

    async write(instructions, text, signal) {
      const question: Question = { conversation: randomUUID(), messages: [{ role: "system", text: instructions }, { role: "user", text }], tools: [], most: MOST_IN_A_SUMMARY };
      const used: ProviderUsage[] = [];
      const book = new Book((job) => { const usage = job.usage(); if (usage) used.push(usage); });
      let written = "";
      try {
        for await (const part of patiently({ name: "think", ask: (how) => services.think(question, how), patience: settings.patience.think, silentMs: settings.patience.silent_ms, signal, book })) if (part.type === "text") written += part.text;
      } catch (error) {
        used.forEach(spent);
        throw failureOf(error, signal);
      }
      // The last one has brought the text. What was asked before it, and given up, belongs to nobody.
      const usage = used.pop()!;
      used.forEach(spent);
      return { text: written.trim(), usage };
    },
  };
};

class ChainSession extends Emitter implements VoiceSession {
  readonly #services: Services;
  readonly #settings: ChainSettings;
  readonly #ready: Ready;
  readonly #learn: (step: StepName, works: boolean) => void;
  readonly #log: Log | undefined;
  readonly #voice: string;
  readonly #address: string;
  readonly #clock: (() => string) | undefined;
  readonly #tools: ToolDefinition[];
  /** The same, by their names. */
  readonly #known: Map<string, ToolDefinition>;
  /** Actions with nothing to report but that they have worked, and those that find something out. */
  readonly #silent: Uses;
  readonly #lookUps: Uses;
  /** Tells the company which requests are one conversation. */
  readonly #id = randomUUID();
  /**
   * What changes from one conversation to the next. The model reads the actions right after the first message, and its host
   * remembers everything up to the first word that is new. So this comes after both.
   */
  readonly #context: { role: "system"; text: string };
  readonly #callIds = new Set<string>();
  /** An action has worked at some time in this conversation, so the model may speak of what it has done. */
  #acted: boolean;
  #messages: Message[];
  /** What has happened since the last turn. */
  readonly #news: string[] = [];
  /** What was deleted or moved is back: the user has done it by hand, or an undo has worked. True until the next one is moved or deleted. */
  #isBack = false;
  /** What the user has said last without hearing any answer to it: the words, or the sound if there were none yet, and when it was stopped. */
  #unanswered: { words: string; audio: Uint8Array[]; at: number } | undefined;
  /** What has been said since the last turn was committed: the sound, whether there was speech in it, and for how long there has been none since. */
  #audio: Uint8Array[] = [];
  #spoke = false;
  #quietMs = 0;
  /** It goes on from these words. */
  #before = "";
  /** So much of it was there when it was last written down. */
  #writtenMs = 0;
  /** The request that was begun in the last pause. */
  #early: Try<string> | undefined;
  /** What the last turn was about. "Yes, please." belongs to it. */
  #about: About = "anything";
  /** The last turn asked for a sentence in another language. */
  #forTheUser = false;
  /** Those of earlier pauses that are still running, and whether their words may be shown. They are paid for anyway. */
  readonly #older = new Map<Try<string>, boolean>();
  /** Requests that run to their end for nobody. */
  readonly #unheard = new Set<Try<unknown>>();
  /** The last turn, also when it is over: its sound can still be playing. */
  #turn: Turn | undefined;
  #closed = false;

  constructor(services: Services, settings: ChainSettings, { instructions, context, history, voice, address, tools, clock }: VoiceSessionOptions, ready: Ready, learn: (step: StepName, works: boolean) => void, log: Log | undefined) {
    super();
    this.#services = services;
    this.#settings = settings;
    this.#ready = ready;
    this.#learn = learn;
    this.#log = log;
    this.#voice = voice;
    this.#address = address;
    this.#clock = clock;
    this.#silent = usesOf(settings.say_when_done);
    this.#lookUps = usesOf(settings.looks_up);
    // Without a form of address, so that the instructions are the same for everybody.
    const example = settings.first_words.english[tools.length > 0 ? "request" : "question"][0];
    const { rules, tools: all } = forModel(example && addressed(example, ""), tools, (name) => this.#silent.has(name));
    this.#tools = all;
    this.#known = new Map(tools.map((tool) => [tool.name, tool]));
    this.#context = { role: "system", text: context };
    this.#messages = [
      { role: "system", text: `${instructions}\n\n${rules}` }, ...(context ? [this.#context] : []),
      ...answered(history.map(({ who, text }) => ({ role: who, text: who === "assistant" ? ready.without(text) : text }))),
    ];
    // The last word about it counts.
    const last = history.findLast(({ who, text }) => who === "assistant" && (saysItIsBack(text) || /\b(?:recycle bin|deleted|moved)\b|रीसायकल|डिलीट/i.test(text)));
    this.#isBack = tools.length > 0 && last !== undefined && saysItIsBack(last.text);
    // Nothing of the kind was ever heard without an action that had worked.
    this.#acted = tools.length > 0 && history.some(({ who, text }) => who === "assistant" && cutSentences(text, true).sentences.some((sentence) => claimIn(sentence)));
  }

  sendAudio(sound: Uint8Array, quiet: boolean): void {
    if (this.#closed || sound.length === 0) return;
    if (this.#audio.length === 0) {
      this.#services.warm();
      this.#goOn();
    }
    this.#audio.push(new Uint8Array(sound));
    if (!quiet) {
      this.#spoke = true;
      this.#quietMs = 0;
      return this.#passEarly();
    }
    const before = this.#quietMs;
    this.#quietMs += sound.length / INPUT_BYTES_PER_MS;
    const { hear_after_ms: enough } = this.#settings;
    if (this.#spoke && before < enough && this.#quietMs >= enough) this.#beginEarly();
  }

  commitUserTurn(held = false): void {
    // An end that is sent twice belongs to the reply that is running.
    if (this.#closed || (this.#audio.length === 0 && this.#turn?.over === false)) return;
    this.#stopRunning();
    this.#goOn();
    if (held && this.#quietMs > this.#settings.hear_after_ms + LAST_WORD_MS) this.#forgetEarly();
    const [audio, early, before] = [this.#audio, this.#early, this.#before];
    [this.#audio, this.#early, this.#spoke, this.#quietMs, this.#before, this.#writtenMs] = [[], undefined, false, 0, "", 0];
    this.#start("spoken", true, "", { audio, early, before });
  }

  sendText(text: string, spoken: boolean): void { this.#begin("typed", spoken, text); }

  prompt(instruction: string, spoken: boolean): void { this.#begin("prompt", spoken, instruction); }

  sendToolResult(callId: string, result: ActionResult, say?: string): void {
    for (const message of this.#messages) if (message.role === "tool" && message.callId === callId) message.text = JSON.stringify(result);
    const turn = this.#turn;
    const call = turn?.waiting.get(callId);
    if (!turn || !call) {
      // "Is it cancelled?" comes later, and then a yes is true.
      if (result.code === "cancelled") this.#acted = true;
      return;
    }
    turn.waiting.delete(callId);
    const { name, looks, searches, silent } = call;
    const [tells, approval] = [tellsMore(result), needsApproval(result)];
    if (!searches) turn.answered = true;
    if (!result.ok) turn.failed = true;
    else if (!looks) {
      turn.worked = this.#acted = true;
      turn.did.add(name);
      if (name === "undo_last") this.#isBack = true;
    }
    else if (turn.looked !== "really") turn.looked = searches ? "list" : "really";
    if (approval) turn.asks = true;
    if (tells) turn.tells = true;
    turn.given = tells ? undefined : say;
    // A second try that works makes up for the first one. What a search has found is mostly a step to something else.
    if (result.ok) turn.untold = turn.untold.filter((one) => one.name !== name || one.round === turn.rounds || (looks && !searches));
    if (!approval && (tells || !(result.ok && (silent || searches)))) turn.untold.push({ name, round: turn.rounds });
    if (turn.waiting.size === 0) turn.goOn();
  }

  stopped(callId: string, result: ActionResult): void {
    this.sendToolResult(callId, result);
    // It says nothing about any other turn: "Open Chrome" right after it needs its action like always.
    if (this.#turn?.over !== false) return;
    this.#turn.worked = true;
    this.#turn.did.add(ANYTHING);
  }

  cancelReply(heardMs: number): void {
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.over) return this.#end(turn, heardMs);
    // Speech is made faster than it is played, so it has often all been handed on by now. The user still has not heard the rest.
    this.#keepHeard(turn, heardMs);
    this.#takeBack(turn);
    const said = textOf(turn);
    if (said === turn.said) return;
    turn.said = said;
    this.emit("assistant-transcript", said, true);
  }

  happened(what: string): void {
    this.#news.push(what);
    this.#acted = true;
    this.#isBack ||= saysItIsBack(what);
  }

  updateContext(text: string): void {
    if (!this.#context.text) this.#messages.splice(1, 0, this.#context);
    this.#context.text += this.#context.text ? `\n\n${text}` : text;
  }

  /** What was still running is counted, because it has to be paid for. Nothing else is told any more. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#forgetEarly();
    for (const one of [...this.#older.keys(), ...this.#unheard]) {
      one.stop();
      this.#count(one.job);
    }
    this.#older.clear();
    this.#unheard.clear();
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.over) this.#end(turn, 0);
    await Promise.all([turn.done, ...turn.sentences.map(({ out }) => out)]);
  }

  protected override emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    if (!this.#closed || event === "usage") super.emit(event, ...args);
  }

  // -- One turn ---------------------------------------------------------------------------------

  #begin(how: "typed" | "prompt", aloud: boolean, text: string): void {
    if (this.#closed) return;
    this.#stopRunning();
    this.#start(how, aloud, text);
  }

  /** Something new began without `cancelReply`, so what was heard is worked out from the clock. */
  #stopRunning(): void {
    const turn = this.#turn;
    if (turn?.over === false) this.#end(turn, turn.firstSoundAt === undefined ? 0 : performance.now() - turn.firstSoundAt);
  }

  #start(how: Turn["how"], aloud: boolean, text: string, { audio, early, before }: Pick<Turn, "audio" | "early" | "before"> = { audio: [], early: undefined, before: "" }): void {
    const turn: Turn = {
      how, aloud, over: false, stop: new AbortController(), audio, early, before, asked: undefined, hindi: false, order: false, ordered: false, wantsBack: false, about: "anything", forTheUser: false, quoted: false, letter: false, replies: [], sentences: [], book: new Book((job) => this.#count(job)), passing: new Set(), waiting: new Map(), goOn: () => {}, given: undefined,
      rounds: 0, unasked: 0, cut: 0, called: "nothing", failed: false, tells: false, worked: false, did: new Set(), looked: undefined, answered: false, asks: false, untold: [], empty: 0, claims: 0, addressed: false, firstSoundAt: undefined, heardUntil: 0, heardMs: Infinity, said: "", done: Promise.resolve(),
    };
    setMaxListeners(0, turn.stop.signal); // every request of a long reply listens to it
    if (early) turn.book.open(early.job); // from now on the turn has to stop and to count it
    this.#turn = turn;
    // What happens from now on comes after this turn.
    turn.done = this.#run(turn, text, this.#news.length);
  }

  async #run(turn: Turn, text: string, news: number): Promise<void> {
    const { signal } = turn.stop;
    try {
      await null; // whoever has begun the turn hears of nothing before the call has returned
      const words = turn.how === "spoken" ? [turn.before, await this.#hear(turn)].filter(Boolean).join(" ") : text;
      signal.throwIfAborted();
      // An order of the server holds earlier greetings, in whatever language. What the assistant makes of it decides.
      turn.hindi = turn.how !== "prompt" && isHindi(words);
      turn.order = asksToAct(words);
      turn.ordered = ordersThePc(words);
      turn.wantsBack = asksFor("undoing", words);
      const thanked = turn.how === "spoken" && this.#isThanked(words);
      if (turn.how !== "prompt") {
        turn.about = this.#about = aboutOf(words, this.#tools.length > 0, this.#lastAbout());
        turn.forTheUser = this.#forTheUser = asksForWords(words, turn.about, this.#forTheUser);
      }
      const message: Message = { role: "user", text: turn.how === "prompt" ? fromTheApp(words) : `${words}\n\n${languageNote(turn.hindi, turn.how === "spoken" && !thanked ? this.#firstWords(turn, words) : undefined, this.#clock?.())}` };
      if (turn.how === "prompt") turn.passing.add(message);
      else turn.asked = { words, message };
      // Only now, because a turn in which nothing was heard never gets here.
      this.#messages.push(...this.#news.splice(0, news).map((what) => ({ role: "assistant" as const, text: what })), message);
      if (!thanked || !this.#playReady(turn, "thanks")) while (await this.#think(turn));
      await turn.sentences.at(-1)?.out;
      signal.throwIfAborted();
      this.#end(turn);
    } catch (error) {
      if (turn.over) return;
      const failure = failureOf(error, signal);
      if (failure.code === "internal") this.#log?.error({ err: failure.cause }, "voice.internal");
      this.#end(turn, Infinity, failure);
    }
  }

  /** Ends the turn once, whatever the reason. Nothing of it is handed on afterwards. */
  #end(turn: Turn, heardMs = Infinity, failure?: VoiceFailure): void {
    turn.over = true;
    turn.stop.abort();
    if (turn.early && !this.#unheard.has(turn.early)) turn.early.stop();
    // What is broken off closes its connection. While the user speaks, there is time to open another one.
    if (turn.book.closeAll() > 0 && !this.#closed) this.#services.openAgain();
    this.#messages = this.#messages.filter((message) => !turn.passing.has(message));
    this.#keepHeard(turn, heardMs);
    this.#takeBack(turn, failure);
    turn.said = textOf(turn);
    try {
      // Empty when nothing of what was written has been heard.
      if (turn.sentences.length > 0) this.emit("assistant-transcript", turn.said, true);
      if (failure) this.emit("error", { kind: failure.kind, code: failure.code, fatal: failure.fatal });
    } finally {
      this.emit("turn-end");
    }
  }

  /** Cuts the conversation back to what the user can have heard, so that the model does not build on the rest. What was only shown has been read. */
  #keepHeard(turn: Turn, heardMs: number): void {
    turn.heardMs = Math.min(turn.heardMs, heardMs);
    for (const reply of turn.replies) reply.text = null;
    let left = turn.aloud ? turn.heardMs : Infinity;
    for (const sentence of turn.sentences) {
      const text = heardPart(sentence, left);
      left -= sentence.ms;
      if (sentence.note) sentence.note.text = text === sentence.text ? SAID : unsaid("unheard");
      if (text) sentence.reply.text = sentence.reply.text ? `${sentence.reply.text} ${text}` : text;
    }
    this.#messages = this.#messages.filter((message) => message.role !== "assistant" || message.text || message.calls);
  }

  /**
   * What got no answer is no part of the conversation. Otherwise the model would answer it together with the next question, and
   * a request that its host refuses would spoil every later one. But the user may only have paused, and go on at once.
   */
  #takeBack(turn: Turn, failure?: VoiceFailure): void {
    const { asked, audio, before, how } = turn;
    const unheard = asked !== undefined && this.#messages.at(-1) === asked.message;
    if (unheard) this.#messages.pop();
    if (failure || how !== "spoken" || !(unheard || audio.length > 0)) return;
    this.#unanswered = { words: asked?.words ?? before, audio: asked ? [] : audio, at: performance.now() };
  }

  /** The user has only paused, which was taken for the end, and has heard nothing in reply. Both parts are one sentence. */
  #goOn(): void {
    const first = this.#unanswered;
    this.#unanswered = undefined;
    if (!first || performance.now() - first.at > SPEAKS_ON_MS) return;
    this.#before = first.words;
    if (first.audio.length === 0) return;
    this.#audio = [...first.audio, ...this.#audio];
    this.#spoke = true;
    this.#forgetEarly();
  }

  /** Asks for one step of the turn, and once more if nothing comes. */
  async *#ask<T>(turn: Turn, step: StepName, ask: (how: Ask) => Job<T>, begun?: Try<T>): AsyncGenerator<T> {
    const { patience } = this.#settings;
    const { signal } = turn.stop;
    try {
      yield* patiently({ name: step, ask, patience: patience[step], silentMs: patience.silent_ms, signal, book: turn.book, begun, onLost: (one) => this.#letRun(one) });
      this.#learn(step, true);
    } catch (error) {
      // A turn that is over for another reason says nothing about this step, and neither does a request that was not wanted.
      if (!signal.aborted && failureOf(error).kind !== "refused") this.#learn(step, false);
      throw error;
    }
  }

  #count(job: Job<unknown>): void {
    const usage = job.usage();
    if (usage) this.emit("usage", usage);
  }

  // -- The first words --------------------------------------------------------------------------

  /** Plays the ready-made first words that fit, and returns them. The model is told of them and does not write them. */
  #firstWords(turn: Turn, words: string): string | undefined {
    const kind = kindOf(words);
    // Without any actions, whatever is asked for will be turned down, and a yes would be a promise (7.6).
    return kind ? this.#playReady(turn, kind === "request" && this.#tools.length === 0 ? "question" : kind) : undefined;
  }

  /** The model would answer thanks with the same words, only two seconds later. It is asked after bad news, a refusal, a question of its own, and when the words can be meant for somebody else. */
  #isThanked(words: string): boolean {
    const last = this.#messages.at(-1);
    return isThanks(words) && !this.#forTheUser && last?.role === "assistant" && deservesThanks(last.text ?? "") &&
      !this.#messages.some(({ role, text }) => role === "user" && isGrave(text ?? ""));
  }

  #playReady(turn: Turn, kind: Phrase): string | undefined {
    const found = turn.aloud ? this.#ready.pick(kind, turn.hindi) : undefined;
    if (!found) return undefined;
    const { text, sound } = found;
    turn.addressed ||= withoutAddress(text, this.#address) !== text;
    const reply: Reply = { role: "assistant", text };
    const sentence: Sentence = { reply, text, ...(isWholeAnswer(kind) ? {} : { ready: kind }), ms: 0, complete: true, out: Promise.resolve() };
    // Of first words, the model is told by itself.
    if (isWholeAnswer(kind)) this.#messages.push(reply);
    turn.replies.push(reply);
    turn.sentences.push(sentence);
    this.#show(turn);
    this.#hand(turn, sentence, sound);
    return text;
  }

  // -- Hear -------------------------------------------------------------------------------------

  /** The app waits longer than this pause before it ends the turn. The words can be ready by then. */
  #beginEarly(): void {
    const ms = this.#audio.reduce((sum, { length }) => sum + length, 0) / INPUT_BYTES_PER_MS;
    if (ms > LONG_MS && ms < this.#writtenMs * MORE_AGAIN) return;
    this.#writtenMs = ms;
    const recording = joined(this.#audio);
    this.#early = new Try((how) => this.#services.hear(recording, how), { limitMs: this.#settings.patience.hear.give_up_after_ms });
  }

  /** The user speaks on, so there is more to write down than was sent. What was understood by then is shown, but never after something newer. */
  #passEarly(): void {
    const early = this.#early;
    if (!early) return;
    this.#early = undefined;
    this.#older.set(early, true);
    void early.first.then(({ value }) => {
      if (!this.#older.get(early) || !hasWords(value ?? "")) return;
      for (const one of this.#older.keys()) {
        if (one === early) break;
        this.#older.set(one, false);
      }
      this.emit("user-transcript", value as string, false);
    }, () => {}).finally(() => { if (this.#older.delete(early)) this.#count(early.job); });
  }

  /** The final words come now, and nothing older after them. */
  #hideOlder(): void { for (const early of this.#older.keys()) this.#older.set(early, false); }

  /** The recording has grown at its beginning, or nobody listens any more. */
  #forgetEarly(): void {
    this.#hideOlder();
    const early = this.#early;
    if (!early) return;
    this.#early = undefined;
    this.#letRun(early);
  }

  /** Nobody needs it any more. But breaking it off would close its connection, and the next step might have to wait for a new one. So it runs to its end. */
  #letRun(one: Try<unknown>): void {
    this.#unheard.add(one);
    const tooLong = setTimeout(() => one.stop(), this.#settings.patience.silent_ms);
    void one.finish().finally(() => {
      clearTimeout(tooLong);
      if (this.#unheard.delete(one)) this.#count(one.job);
    });
  }

  async #hear(turn: Turn): Promise<string> {
    this.#hideOlder();
    const recording = joined(turn.audio);
    let words = "";
    if (recording.length >= SHORTEST_MS * INPUT_BYTES_PER_MS) {
      for await (const heard of this.#ask(turn, "hear", (how) => this.#services.hear(recording, how), turn.early)) words = heard;
    }
    turn.audio = [];
    // After a cough, or a key that was only tapped, what was said just before still wants its answer.
    if (!hasWords(words)) {
      if (!turn.before) throw new VoiceFailure("nothing_heard", "nothing_heard");
      words = "";
    }
    this.emit("user-transcript", words, true);
    return words;
  }

  /** What the user's words can refer to: the question that the assistant has just asked, or what the last turn was about. */
  #lastAbout(): About {
    const last = this.#messages.at(-1);
    const end = last?.role === "assistant" ? cutSentences(last.text ?? "", true).sentences.at(-1) : undefined;
    return end && /[?？]\s*$/.test(end) ? aboutOf(end, this.#tools.length > 0, this.#about) : this.#about;
  }

  // -- Think ------------------------------------------------------------------------------------

  /** One reply of the text model. True when it has to be asked again: to go on from the results of its actions, or because it has claimed something that is not true. */
  async #think(turn: Turn): Promise<boolean> {
    const { signal } = turn.stop;
    const reply: Reply = { role: "assistant", text: null };
    const made: Made = {
      // When it keeps saying that something is done without doing it, it has to answer in words.
      reply, mayCall: this.#tools.length > 0 && turn.how !== "prompt" && turn.empty < 2 && turn.rounds < MOST_ROUNDS,
      count: 0, silent: true, lookUps: true, beside: "", lines: [], unusable: 0,
    };
    const question: Question = { conversation: this.#id, messages: this.#messages.filter((message) => message.role !== "assistant" || message.text || message.calls), tools: this.#tools, wordsOnly: !made.mayCall };
    this.#messages.push(reply);
    turn.replies.push(reply);
    turn.rounds += 1;

    let [rest, letters] = ["", 0];
    const begun = turn.sentences[0]?.ready;
    // Asked to do something, it now and then says what it has found, and only then looks. That is never more than two sentences.
    let held = made.mayCall && turn.called === "nothing" && begun !== undefined && (turn.order || begun === "go_on");
    for await (const part of this.#ask(turn, "think", (how) => this.#services.think(question, how))) {
      signal.throwIfAborted();
      if (part.type === "text") {
        letters += part.text.length;
        if (letters > MOST_LETTERS) break;
        rest += part.text;
        if (held) held = cutSentences(rest, true).sentences.length <= MOST_BEFORE_A_CALL;
        if (!held) rest = this.#say(turn, made, rest, false);
        // Nothing can follow that would make it true, so nobody waits for the end of it.
        if (made.claim !== undefined && !made.mayCall) break;
      } else if (part.type === "text-end") {
        // "I'll open it" is true if a call follows.
        if (part.calls && made.claim?.what === "will") {
          this.#add(turn, reply, this.#toSay(turn, made.claim.text));
          delete made.claim;
        }
        // Beside a call. After the first words nobody needs an announcement, and an answer goes with the sentence that waits.
        const beside = part.calls && begun && !turn.sentences.some((sentence) => sentence.reply === reply);
        if (beside && hasWords(rest)) made.beside = withoutAnnouncements(rest);
        rest = beside ? "" : this.#say(turn, made, rest, true);
      } else if (part.type === "call") this.#act(turn, made, part.call);
      else if (part.type === "end") {
        if (part.cut) made.cut = true;
        if (part.thinking && part.calls.length > 0) reply.thinking = part.thinking;
        for (const call of part.calls.slice(reply.calls?.length ?? 0)) this.#act(turn, made, call);
      }
    }
    signal.throwIfAborted();
    reply.text = turn.sentences.filter((sentence) => sentence.reply === reply).map(({ text }) => text).join(" ") || null;
    if (reply.calls) {
      if (turn.waiting.size > 0) {
        await new Promise<void>((resolve) => {
          turn.goOn = resolve;
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      signal.throwIfAborted();
      const finished = this.#finishLines(turn, made);
      if (made.cut) return this.#tooLong(turn, reply);
      // The question is on the screen, and there is nothing to think about. But what else has come of the turn has to be told as well.
      if (turn.asks && turn.untold.length === 0) return this.#askForApproval(turn);
      if (finished) return false;
      if (turn.given !== undefined && made.count === 1 && turn.untold.length <= 1 && this.#pass(turn, turn.given)) return false;
      // Some hosts pass on a call that was not allowed. That could go on for ever, and every reply is paid for.
      if (!made.mayCall && (turn.unasked += 1) > MOST_UNASKED) return this.#sayNotDone(turn, reply, textOf(turn));
      if (made.count > 0 || made.claim === undefined) return true;
    }
    if (made.cut) return this.#tooLong(turn, reply);
    return made.claim === undefined ? false : this.#correct(turn, reply, made.claim.text);
  }

  /** What the model wanted to do does not fit into one reply, so its last call has never arrived. It is told so once. */
  #tooLong(turn: Turn, reply: Reply): boolean {
    if ((turn.cut += 1) > MOST_CUT) return this.#sayNotDone(turn, reply, textOf(turn));
    const note: Message = { role: "user", text: fromTheApp(TOO_LONG) };
    turn.passing.add(note);
    this.#messages.push(note);
    return true;
  }

  /** Says that it is on the screen. How it ends is told when the user has answered. */
  #askForApproval(turn: Turn): false {
    if (this.#playReady(turn, "approval")) return false;
    const [text] = this.#settings.first_words[turn.hindi ? "hindi" : "english"].approval;
    if (!text) return false;
    const reply: Reply = { role: "assistant", text: null };
    this.#messages.push(reply);
    turn.replies.push(reply);
    this.#add(turn, reply, addressed(text, ""));
    return false;
  }

  /**
   * Says what an action has brought in finished words. Another model has written them, which can only read. So a sentence that claims to have
   * done something is left out. If nothing is left, the model has to find its own words after all.
   */
  #pass(turn: Turn, text: string): boolean {
    const reply: Reply = { role: "assistant", text: null };
    const before = turn.sentences.length;
    this.#messages.push(reply);
    turn.replies.push(reply);
    // It has looked something up, and done nothing on the PC. So "I've opened it" is not true here.
    const { worked } = turn;
    turn.worked = false;
    for (const sentence of cutSentences(text, true).sentences) this.#say(turn, { reply, mayCall: false, count: 0, silent: true, lookUps: true, beside: "", lines: [], unusable: 0 }, sentence, true);
    turn.worked = worked;
    reply.text = turn.sentences.slice(before).map((sentence) => sentence.text).join(" ") || null;
    return reply.text !== null;
  }

  /** The model has claimed something that was not done, and nobody has heard it. It is told so once. The next time, something true is said for it. */
  #correct(turn: Turn, reply: Reply, claim: string): boolean {
    turn.claims += 1;
    if (turn.claims === 1) {
      const note: Message = { role: "user", text: claimNote(claim, turn.hindi) };
      turn.passing.add(note);
      this.#messages.push(note);
      return true;
    }
    return this.#sayNotDone(turn, reply, claim);
  }

  /** The end of a turn in which the model has not said anything true. `said` shows its language. Whoever has asked for nothing has to hear nothing. */
  #sayNotDone(turn: Turn, reply: Reply, said: string): false {
    if (turn.how === "prompt") return false;
    const { english, hindi } = this.#settings.not_done;
    const inHindiNow = turn.hindi || inHindi(said);
    this.#add(turn, reply, this.#toSay(turn, addressed(inHindiNow ? hindi : english, inHindiNow ? inHindiLetters(this.#address) : this.#address)));
    return false;
  }

  /** Lets the sentence that came with the actions be heard if they have all worked. True when the turn is complete with it. */
  #finishLines(turn: Turn, made: Made): boolean {
    const { reply, count, silent, lookUps, beside, lines, unusable } = made;
    let why = count === 0 ? this.#alone(turn, reply, lines) : !silent || turn.tells ? "results" : turn.failed ? "failed" : lines.some(({ sentence }) => sentence && isAboutAnother(sentence.text, turn.did)) ? "another" : undefined;
    if (count === 0 && turn.called !== "nothing" && beside && (why === "empty" || lines.length === 0)) {
      // The results are in, and it calls nothing more. So what it wrote is the answer.
      this.#say(turn, made, beside, true);
      if (made.claim === undefined) why = "answered";
    }
    if (count > 0 && turn.called !== "actions") turn.called = lookUps ? "look-ups" : "actions";
    if (count === 0 && (why ? why !== "answered" : unusable > 0)) turn.empty += 1;
    for (const { sentence, note, decide } of lines) {
      note.text = why ? unsaid(why) : SAID;
      if (!why && sentence) {
        sentence.note = note;
        this.#messages.push(sentence.reply);
        turn.replies.push(sentence.reply);
        turn.sentences.push(sentence);
        this.#show(turn);
      }
      decide(!why);
    }
    return why === "answered" || (!why && lines.length > 0);
  }

  /** Why a sentence is not heard that came without an action in the same reply. It can still follow those of an earlier one. */
  #alone(turn: Turn, reply: Reply, lines: DoneLine[]): Unsaid | undefined {
    if (turn.sentences.some((sentence) => sentence.reply === reply)) return "answered";
    if (turn.called === "nothing") return "empty";
    if (turn.failed) return "failed";
    // "Two bills. Which one shall I open?" is an answer. "The bill is open." is not true after a search.
    return turn.called === "actions" || /[?？]\s*$/.test(lines.at(-1)?.sentence?.text ?? "") ? undefined : "empty";
  }

  /** Hands one call over, or keeps the sentence that goes with the others. */
  #act(turn: Turn, made: Made, { id: given, name, arguments: text }: Call): void {
    // Hosts sometimes leave the id out or use it again, and a result must belong to one call only.
    const id = given && !this.#callIds.has(given) ? given : `call_${randomUUID()}`;
    this.#callIds.add(id);
    const args = readArguments(text);
    (made.reply.calls ??= []).push({ id, name, arguments: args && text.trim() ? text : "{}" });
    // Every call needs an answer in the conversation, even when the real one never comes.
    const answer = { role: "tool" as const, callId: id, text: NO_RESULT };
    this.#messages.push(answer);
    if (name === DONE) {
      const line = args?.["text"];
      if (typeof line === "string" && hasWords(line)) made.lines.push(this.#prepare(turn, made, made.lines.length > 0 ? line : together(made.beside, line), answer));
      else {
        answer.text = unsaid("missing");
        made.unusable += 1;
      }
      return;
    }
    made.count += 1;
    if (made.count === 1) [turn.failed, turn.tells, turn.asks, turn.given] = [false, false, false, undefined];
    if (!made.mayCall) {
      answer.text = NOT_NOW;
      made.silent = false;
      return;
    }
    const counts = (uses: Uses): boolean => uses.has(name) && (uses.get(name)?.includes(String(args?.["op"])) ?? true);
    const silent = counts(this.#silent);
    made.silent &&= silent;
    made.lookUps &&= counts(this.#lookUps);
    const tool = this.#known.get(name);
    if (name === "files_delete" || name === "files_move_rename") this.#isBack = false;
    turn.waiting.set(id, { name, looks: tool?.looks === true || (tool?.looks?.includes(String(args?.["op"])) ?? false), searches: tool?.searches ?? false, silent });
    this.emit("tool-call", { callId: id, name, arguments: args ?? {}, ...(args ? {} : { unreadable: true }) });
    // Only while nothing but the first words has been heard: a second search must not say it again.
    if (counts(this.#lookUps) && turn.sentences.length === 1 && turn.sentences[0]!.ready) this.#playReady(turn, "look_up");
  }

  /** Has a sentence spoken that is heard only if the actions work. The first words can have said all of it already. */
  #prepare(turn: Turn, made: Made, written: string, note: DoneLine["note"]): DoneLine {
    const plain = forSpeech(written);
    const text = made.lines.length > 0 ? withoutAddress(plain, this.#address) : this.#toSay(turn, plain);
    if (!hasWords(text)) return { note, decide: () => {} };
    const { promise, resolve } = Promise.withResolvers<boolean>();
    turn.stop.signal.addEventListener("abort", () => resolve(false), { once: true });
    const sentence: Sentence = { reply: { role: "assistant", text }, text, ms: 0, complete: !turn.aloud, out: Promise.resolve() };
    const before = [...turn.sentences, ...made.lines.flatMap((line) => line.sentence ?? [])];
    if (turn.aloud) sentence.out = this.#speak(turn, sentence, before.at(-2), before.at(-1), promise);
    return { sentence, note, decide: resolve };
  }

  // -- Speak ------------------------------------------------------------------------------------

  /** What is given to speech. Right after ready-made words, it must not begin with them again. */
  #toSay(turn: Turn, plain: string): string {
    let next = plain;
    const last = turn.sentences.at(-1);
    // Only the last of them: after "Yes, sir. I'm checking now." a yes is the answer.
    if (last?.ready) next = withoutRepeat(next, last.text, last.ready, this.#address);
    const bare = withoutAddress(next, this.#address);
    if (turn.addressed) return bare;
    turn.addressed = bare !== next;
    return next;
  }

  /** Hands every finished sentence on, and returns the unfinished rest. It stops at a sentence that claims something that was not done (7.6). */
  #say(turn: Turn, made: Made, text: string, done: boolean): string {
    if (made.claim !== undefined) return "";
    const { sentences, rest } = cutSentences(text, done);
    // The last one waits until it is known what follows it, a matter of a few hundredths of a second.
    const waits = !done && made.mayCall && turn.sentences[0]?.ready && !hasWords(rest) ? (sentences.pop() ?? "") : "";
    for (const written of sentences) {
      if (turn.over) return "";
      const plain = forSpeech(written);
      const claim = this.#untrue(turn, plain);
      if (claim) {
        made.claim = { text: plain, what: claim };
        return "";
      }
      const words = this.#toSay(turn, plain);
      if (hasWords(words)) this.#add(turn, made.reply, words);
    }
    return waits + rest;
  }

  /** What the sentence claims, if that can't be so because no action has worked (7.6). */
  #untrue(turn: Turn, sentence: string): Claim | undefined {
    // What the server lets the assistant say by itself is about things that the server knows.
    if (turn.how === "prompt") return undefined;
    if (turn.worked) return isAboutAnother(sentence, turn.did) ? "did" : undefined;
    // What stands in quotes, somebody else is to say, however many sentences it has. What comes after them is checked again.
    const pieces = sentence.split(/["“”]/);
    const own = pieces.filter((_, i) => (i % 2 === 1) === turn.quoted).join(" Quoted ");
    const hasQuotes = turn.quoted || pieces.length > 1;
    if (pieces.length % 2 === 0) turn.quoted = !turn.quoted;
    // Only the first sentence of a reply greets the user. Further on, "Hi team," begins the text, also after an order.
    const later = turn.sentences.some(({ ready }) => !ready);
    if (!hasQuotes && beginsText(sentence, later && turn.about === "pc" ? "anything" : turn.about)) {
      // Without quotes, it goes on until "Regards, Rohan". If it was to be sent as well, "I've sent it" can still be meant for the user.
      turn.letter = turn.about !== "pc";
      turn.about = "else";
    }
    if (turn.letter && ENDS_A_LETTER.test(sentence)) turn.letter = false;
    else if (turn.letter || turn.forTheUser) return undefined;
    const talks = this.#tools.length === 0;
    // The server knows that it is so, as if it had been seen in a list.
    const isBack = this.#isBack && saysItIsBack(own);
    if (turn.wantsBack && !isBack && saysItIsBack(own)) return "did";
    const claim = turn.looked || isBack ? claimAfterLooking(own, turn.looked !== "really", talks, turn.about, turn.ordered) : claimIn(own, talks, turn.about);
    // What an earlier action has done can still be so. But whoever has just asked for something does not want to hear of an earlier one.
    return claim === "state" && (turn.answered || (this.#acted && !turn.order)) ? undefined : claim;
  }

  /** One more sentence of the reply. What the user is only to read is shown at once. */
  #add(turn: Turn, reply: Reply, text: string): void {
    const sentence: Sentence = { reply, text, ms: 0, complete: !turn.aloud, out: Promise.resolve() };
    // Two at a time: this one waits until the one before last is out.
    if (turn.aloud) sentence.out = this.#speak(turn, sentence, turn.sentences.at(-2), turn.sentences.at(-1));
    turn.sentences.push(sentence);
    turn.untold = [];
    this.#show(turn);
  }

  #show(turn: Turn): void { this.emit("assistant-transcript", turn.sentences.map(({ text }) => text).join(" "), false); }

  /** With `allowed`, the sound is held back until it says yes. After a no, nobody hears it. */
  async #speak(turn: Turn, sentence: Sentence, beforeLast: Sentence | undefined, before: Sentence | undefined, allowed?: Promise<boolean>): Promise<void> {
    const { signal } = turn.stop;
    // Whatever keeps this sentence back. Its answer is whether it is heard at all.
    const mayBegin = before || allowed ? Promise.all([allowed ?? true, before?.out]).then(([yes]) => yes) : undefined;
    // The voice keeps to one language until the end of the turn: a change in the middle would sound like a second person.
    const hindi = (turn.hindi ||= inHindi(sentence.text));
    const line = { text: speakable(sentence.text, hindi), voice: this.#voice, hindi };
    /** So long the user still has something to hear. What is not here yet counts with its letters. */
    const covered = (): number => Math.max(0, turn.heardUntil - performance.now()) + (before && !before.complete ? Math.max(0, before.text.length * MS_A_LETTER - before.ms) : 0);
    let held: Uint8Array[] = [];
    let free = !mayBegin;
    mayBegin?.then((yes) => {
      free = yes;
      if (yes) for (const sound of held) this.#hand(turn, sentence, sound);
      held = [];
    }).catch((error: unknown) => turn.stop.abort(failureOf(error)));
    try {
      await beforeLast?.out;
      const soon = covered() < COVERED_MS;
      for await (const sound of this.#ask(turn, "speak", (how) => fromTheVoice(this.#services.speak({ ...line, soon }, how)))) {
        if (free) this.#hand(turn, sentence, sound);
        else held.push(sound);
      }
      // The request is over. An action that takes long is not a silent company.
      await mayBegin;
      sentence.complete = !signal.aborted;
    } catch (error) {
      // What was said before this sentence is still heard to its end. One that nobody will hear stops nothing.
      if ((await mayBegin) === false) return;
      turn.stop.abort(failureOf(error, signal));
    }
  }

  #hand(turn: Turn, sentence: Sentence, sound: Uint8Array): void {
    if (turn.over || turn.stop.signal.aborted) return;
    const ms = sound.length / OUTPUT_BYTES_PER_MS;
    turn.firstSoundAt ??= performance.now();
    turn.heardUntil = Math.max(turn.heardUntil, performance.now()) + ms;
    sentence.ms += ms;
    this.emit("audio", sound, sentence.ready !== undefined);
  }
}
