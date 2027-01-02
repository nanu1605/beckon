import { randomUUID } from "node:crypto";
import type { Character, InterruptMessage, PcStatus, SessionStartMessage, Settings as UserSettings, SpeechEndMessage, Suggestion, TurnHeardMessage, Usage, WebSource } from "../../../shared/generated/typescript/protocol.ts";
import { packSound, type SoundFrame } from "../../../shared/generated/typescript/sound.ts";
import type { Desk, Outcome, Told, Wish } from "../actions/desk.ts";
import { plainAddress } from "../actions/address.ts";
import { onlyLooks } from "../actions/catalogue.ts";
import { cut, forTheUser, isActivity, not } from "../actions/results.ts";
import { localOf } from "../actions/when.ts";
import { type Client, type Database, inTransaction } from "../db/database.ts";
import type { Way } from "../gateway/gateway.ts";
import type { Outgoing } from "../gateway/outbox.ts";
import type { Log } from "../lib/log.ts";
import { romanise } from "../lib/romanise.ts";
import type { Settings } from "../lib/settings.ts";
import type { Heard, Kind, UsageBook } from "../usage/usage.ts";
import { readUser } from "../users/users.ts";
import { heardPart } from "../voice/heard.ts";
import { type ErrorKind, INPUT_RATE, OUTPUT_RATE, type ProviderError, type ProviderUsage, SPEAKS_ON_MS, type ToolCall, VoiceFailure, type VoiceProvider, type VoiceSession } from "../voice/provider.ts";
import type { Announcements } from "./announcements.ts";
import type { Briefing } from "./briefing.ts";
import { beforeTheEnd, beginsDictation, endsDictation } from "./dictation.ts";
import { addLater, keepSummary, lastGreetings, markOutside, type Memory, recall, type Remembered, shorten, writeDown, writeGreeting } from "./memory.ts";
import { contextFor, factsFor, firstGreetingFor, greetingFor, instructionsFor, SUMMARY_ORDER } from "./prompt.ts";
import { cancels, isNo, isStop, stopsAll } from "./stop-words.ts";
import { firstOfThem, suggestionsFor } from "./suggestions.ts";

/** Which voice speaks now, and what it is told about it (8.7). */
export interface VoiceChooser {
  /** "down" if nobody can speak. `anyway` for something typed: perhaps only the sound has gone, and then it can still be answered. */
  pick(anyway?: boolean): { provider: VoiceProvider; backup: boolean } | "down";
  report(providerId: string, result: { ok: true; answerMs?: number } | { ok: false; kind: ErrorKind }): void;
  /** A text by the low-cost text model. */
  write(instructions: string, text: string): Promise<{ text: string; usage: ProviderUsage; provider: string }>;
  /** The provider's own name for the voice of a character. */
  voiceId(providerId: string, character: Character): string;
}

export interface ConversationParts {
  database: Database;
  log: Log;
  settings: () => Promise<Settings>;
  usage: UsageBook;
  voices: VoiceChooser;
  send(deviceId: string, message: Outgoing): void;
  sendSound(deviceId: string, bytes: Uint8Array): void;
  /** How long a message needs to the device and back. Nobody waits for it. */
  way(deviceId: string): Promise<Way | undefined>;
  /** Runs what the assistant wants done. A server without it can only talk. */
  desk?: Desk | undefined;
  announcements?: Announcements | undefined;
  /** Finds the weather and a headline for a greeting. */
  briefing?: Briefing | undefined;
  /** What a user has said is deleted, also where longer tasks keep it. */
  forgetWords?(userId: string): Promise<void>;
}

/** What the user reads when there is nothing to hear. */
const TEXTS = {
  plan_ended: "Your plan has ended. Choose a plan to carry on.",
  minutes_used_up: "Your voice minutes for today are used up. They come back at midnight. You can still type.",
  voice_down: "I can't talk at the moment. You can still type, or try again in a few minutes.",
  backup_voice: "Backup voice in use. Replies may be a little slower.",
  moved_to_phone: "Moved to your phone",
  cap: "I have reached my limit for today. Please try again tomorrow.",
  typed_used_up: "Your typed messages for today are used up. They come back at midnight.",
  failed: "Something went wrong on my side. Please say it again.",
  typed_failed: "Something went wrong on my side. Please send it again.",
  not_wanted: "I can't answer that one.",
  left: "All right, I've left it.",
  quiet: "All right.",
  all_stopped: "All right. Everything is stopped, also the task.",
  forgotten: "I have left that, because you have just deleted what was said.",
  /** After what was done. */
  no_voice: "My voice has failed for a moment, so you read it here.",
} as const;
/** For the model, about what the user's words have just stopped. */
const STOPPED = not("cancelled", "The user has just cancelled it, so it was not done.");
/** What the assistant says when the last voice minute of the day is gone (8.9). */
const USED_UP_ORDER = "The user's voice minutes for today are used up with your last reply. Tell them so in one short friendly sentence, in the language you were just speaking: they come back at midnight, and until then the user can still type to you. Say nothing else.";

const IN_BYTES_A_MS = (INPUT_RATE * 2) / 1000;
const OUT_BYTES_A_MS = (OUTPUT_RATE * 2) / 1000;
/** The longest piece of sound that goes to an app: 100 ms. */
const PIECE = 100 * OUT_BYTES_A_MS;
/** What stays word by word when the rest becomes a summary: the last three questions and answers. */
const KEEP_WORD_BY_WORD = 6;
/** Hindi needs more tokens for a letter than English, so this is on the high side. */
const LETTERS_A_TOKEN = 3;
/** "Type what I say" holds for so long after the last sentence, also when the microphone has closed in between. */
const DICTATES_MS = 10 * 60_000;
/** These begin without a word of the user. Nobody has asked for them, so nobody has to hear why there is none. */
const BY_ITSELF: ReadonlySet<SessionStartMessage["trigger"]> = new Set(["app_start", "first_run", "announcement"]);
/** So many pages can stand under an answer. */
const MOST_SOURCES = 10;
/** Something that the assistant says by itself waits so long for the answer to what the user has typed. */
const TYPED_FIRST_MS = 30_000;
/** Another try cannot help with these: nobody said anything, or the request itself was not wanted. */
const FINAL: ReadonlySet<ErrorKind> = new Set(["nothing_heard", "refused"]);
/** So often one voice tries it, and then the reserve once if it has taken over by then. */
const TRIES = 2;
/** Less than this was no word. */
const NO_WORD_MS = 100;
/** Nobody begins to speak more often in a minute. Every turn is written down, so an app that somebody has changed could fill the disk. */
const MOST_TURNS_A_MINUTE = 120;

/** Where the user is talking. */
interface Place {
  sessionId: string;
  deviceId: string;
  /** Pieces of sound that were sent to it. */
  sounds: number;
  /** Nothing is heard here, and the user knows why. */
  refused: boolean;
  /** The app knows that the voice is there. */
  ready: boolean;
}

interface Turn {
  id: string;
  how: "voice" | "typed" | "greeting";
  /** The reply is to be heard, and not only read. */
  aloud: boolean;
  /** As the app counts it. 0 for what the assistant says by itself. */
  number: number;
  /** For the app, this only goes on with a reply that has begun with these words. */
  after?: string;
  place: Place | undefined;
  deviceId: string;
  /** The user's last word, or when something typed has come. All times count from here. */
  from: number;
  /** So long ago was the last word already, as the app says. Nobody but the user has waited for it. */
  silenceMs: number;
  voiceInMs: number;
  voiceOutMs: number;
  wordsMs?: number;
  firstSoundMs?: number;
  answerMs?: number;
  /** For a second try with another voice. */
  recording: { sound: Uint8Array; quiet: boolean }[];
  /** The recording also has what was said just before. */
  hasAll: boolean;
  /** What the server wants the assistant to say by itself. */
  order?: string;
  /** What the user had said just before, if they have only gone on. */
  before: string;
  heard: string;
  said: string;
  /** What was said of it that had been spoken beforehand, such as "One moment, sir." */
  firstWords: string;
  /** The user has held a key while speaking. */
  held: boolean;
  /** The user has finished, and the voice works on it. */
  committed: boolean;
  over: boolean;
  /** When the user has stopped it. */
  interrupted: number | undefined;
  /** Voices that have failed with it. */
  failed: string[];
  failure?: ProviderError;
  /** Its entries in the memory, once they are there. */
  question?: Remembered;
  reply?: Remembered;
  /** The voice has its sound, or its text. */
  given: boolean;
  /** Who has it. */
  session: VoiceSession | undefined;
  /** All sound of the reply, also the first words that were spoken beforehand. */
  soundMs: number;
  /** What the user has really heard, if the app has said so before the turn was over. */
  waited?: Heard;
  /** The way to the app and back while the user waited: they waited so much longer than the server knows. */
  way?: Way;
  /** When the first action of this turn was done: here, and as the PC has measured it (8.8). */
  actedMs?: number;
  heardActedMs?: number;
  /** A hello, and nothing else that the assistant says by itself. `headline`: a stranger's words are in it. */
  isHello?: { headline: boolean };
  /** What was said has been typed. Whoever goes on at once begins a new sentence, and does not mean this one again. */
  dictated?: true;
  /** What it has done, for the user, and how much of it is still going on. The sentence must not be given to a voice once more then. */
  did: string[];
  doing: number;
  /** For the screen: where the answer comes from, and what the user may want next after each action, in the order in which they were called. */
  sources: WebSource[];
  suggestions: Suggestion[][];
  /** The app that the user had in front of them when it began. */
  front: string;
  /** Who worked on it, and whether that was the reserve. */
  provider: string;
  backup: boolean;
}

/** Something was heard that belongs to the answer, and not only the words that were ready before it. */
const isAnswered = ({ said, firstWords }: Turn): boolean => said !== "" && !firstWords.startsWith(said.replace(/—$/, ""));

/**
 * The conversation with one user (7.7, 8.4). It begins when the user wants to talk or types something, and is put aside when
 * nobody has said anything for a minute. In between, it does not matter on which device they talk, or whether they talk or type.
 */
export class Conversation {
  readonly #parts: ConversationParts;
  readonly #userId: string;
  readonly #onEnd: () => void;
  readonly #handOn: (what: string, outside: boolean) => Promise<void>;
  #mine: UserSettings | undefined;
  #plan: Awaited<ReturnType<UsageBook["left"]>>["plan"] | undefined;
  #usage: Usage | undefined;
  #voiceMsLeft = 0;
  #memory: Memory | undefined;
  #place: Place | undefined;
  #voice: { session: VoiceSession; provider: VoiceProvider; backup: boolean } | undefined;
  #opening = false;
  /** What has to wait until the voice is connected. */
  #waiting: ((voice: VoiceSession) => void)[] = [];
  /** The newest turn, also when it is over: its sound can still be playing. */
  #turn: Turn | undefined;
  /** The turns that the voice works on, the oldest first. */
  #working: Turn[] = [];
  #typed: { text: string; deviceId: string; stopped: string[]; front: string }[] = [];
  /** The turns of this session by their number, for what the app says about them later. */
  readonly #recent = new Map<number, string>();
  #settingsHaveChanged = false;
  /** The voice was told of facts and routines that are others now. */
  #knowsOld = false;
  #summing = false;
  #toldBackup = false;
  #toldUsedUp = false;
  #writes: Promise<unknown> = Promise.resolve();
  #cooling: NodeJS.Timeout | undefined;
  /** Counts up whenever something happens, so that a timer that is only being prepared knows that it is too late. */
  #moves = 0;
  #ended = false;
  /** The user has deleted what was said, so nothing of it may be written down any more. */
  #forgotten = false;
  /** One turn takes the place of another. */
  #changing = false;
  /** Actions that wait for the user's approval, or that take long. */
  #approvals = 0;
  /** Those that the user can still stop. The model has to know at once when they do. */
  readonly #stoppable = new Map<string, { session: VoiceSession; told: boolean; waits: () => boolean }>();
  /** Until then, everything that the user says is typed, and the model is not asked. */
  #dictatesUntil = 0;
  /** What waits until everything that was typed has its answer. */
  readonly #afterTyped: (() => void)[] = [];
  /** What has happened while a turn was going on. */
  readonly #news: { what: string; outside: boolean }[] = [];
  /** Addresses that the server has found for the user. They may be opened without a question (17.2). */
  readonly #links = new Set<string>();
  /** The app that the user has in front of them. */
  #front = "";
  #toldFront = "";
  /** The app still plays until then what the assistant has said. Speech is made much faster than it is played. */
  #playsUntil = 0;
  /** Turns of the last minute, and when it began. */
  #begun = { count: 0, since: 0 };

  /** `handOn` gets what has happened after the end of this conversation, and what the next one has to know. */
  constructor(parts: ConversationParts, userId: string, onEnd: () => void, handOn: (what: string, outside: boolean) => Promise<void>) {
    this.#parts = parts;
    this.#userId = userId;
    this.#onEnd = onEnd;
    this.#handOn = handOn;
  }

  // -- What the app says ------------------------------------------------------------------------

  async start({ session_id, trigger, about }: SessionStartMessage, deviceId: string, status: PcStatus | undefined): Promise<void> {
    if (this.#place && this.#place.deviceId !== deviceId) {
      this.#notice("moved_to_phone");
      this.#state("idle");
    }
    if (this.#turn?.how !== "typed") this.#stop(0);
    const place: Place = { sessionId: session_id, deviceId, sounds: 0, refused: false, ready: false };
    this.#place = place;
    this.#playsUntil = 0;
    this.#front = status?.foreground_app ?? "";
    this.#recent.clear();
    this.#rest(); // the work of a moment, in which the conversation must not be put aside
    await this.#refresh();
    if (this.#place !== place) return;

    const why = await this.#refusal();
    if (this.#place !== place) return;
    if (why) {
      place.refused = true;
      if (!BY_ITSELF.has(trigger)) this.#notice(why === "cap" ? "voice_down" : why, TEXTS[why]);
      this.#state("idle");
      return this.#touch();
    }
    if (BY_ITSELF.has(trigger)) {
      // Nobody waits for it here: what the app says next would wait as well, and the user can begin to talk, or the PC report what it has done.
      return void this.#byItself(place, trigger, about ?? "", status).catch((err: unknown) => {
        this.#parts.log.error({ err }, "conversation.not_greeted");
        if (this.#place === place) this.#state("idle", 0);
        this.#touch();
      });
    }
    this.#with(() => this.#ready(place));
    this.#touch();
  }

  async #byItself(place: Place, trigger: SessionStartMessage["trigger"], about: string, status: PcStatus | undefined): Promise<void> {
    // Whoever has just typed something wants to read the answer to it first.
    await this.#typedIsAnswered();
    if (this.#place !== place) return;
    return trigger === "announcement" ? this.#announce(place, about) : this.#greet(place, status, trigger === "first_run");
  }

  /** A piece of what the user says. */
  sound({ session_id, turn: number, codec, quiet = false, sound }: SoundFrame, longestMs: number): void {
    const place = this.#place;
    if (!place || place.sessionId !== session_id || place.refused || codec !== "pcm16" || sound.length % 2 !== 0) return;
    let turn = this.#turn;
    if (turn?.how !== "voice" || turn.place !== place || number > turn.number) {
      if (this.#tooMany()) return;
      turn = this.#begin("voice", number, place);
    }
    // Too late, or longer than anybody speaks without a pause.
    if (number < turn.number || turn.committed || turn.over || turn.voiceInMs > longestMs) return;
    turn.voiceInMs += sound.length / IN_BYTES_A_MS;
    const own = sound.slice(); // the connection may use its memory again
    turn.recording.push({ sound: own, quiet });
    this.#give(turn, own, quiet);
  }

  /** The user has finished. False if this conversation is not there any more. */
  speechEnd({ session_id, turn: number, silence_ms }: SpeechEndMessage): boolean {
    const place = this.#place;
    if (!place || place.sessionId !== session_id) return false;
    const turn = this.#turn;
    if (turn?.how !== "voice" || turn.place !== place || turn.number !== number) {
      this.#state("listening", number);
      return true;
    }
    if (turn.committed || turn.over) return true;
    turn.from = performance.now() - silence_ms;
    turn.silenceMs = silence_ms;
    turn.held = silence_ms === 0; // only then nobody had to wait for a silence
    this.#commit(turn, (voice) => voice.commitUserTurn(turn.held));
    this.#state("working", number);
    void this.#parts.way(place.deviceId).then((way) => { if (way) turn.way = way; }, () => undefined);
    return true;
  }

  /** The user talks over the assistant, or has stopped it. */
  interrupt({ session_id, turn: number, heard_ms }: InterruptMessage): void {
    const turn = this.#turn;
    if (!turn || turn.place?.sessionId !== session_id || turn.number !== number) return;
    if (!turn.over) return this.#stop(heard_ms);
    // The reply was complete here, and the app was still playing it. What the user has not heard was not said.
    if (turn.reply) {
      this.#write(() => this.#parts.usage.writeInterrupted(turn.id, this.#userId));
      if (turn.session && turn.session === this.#voice?.session) turn.session.cancelReply(heard_ms);
      else this.#shorten(turn, heardPart({ text: turn.said, ms: turn.soundMs, complete: true }, heard_ms)); // the voice has been told anew since
    }
    if (!isAnswered(turn)) turn.interrupted = performance.now(); // whoever goes on now has only paused
    this.#playsUntil = 0;
    this.#touch();
  }

  /** The user has closed the conversation. What was said stays in mind for a while. */
  leave(sessionId: string): void {
    if (this.#place?.sessionId !== sessionId) return;
    const turn = this.#turn;
    if (turn?.place === this.#place) {
      this.#stop(0);
      // The voice would take the sound that it has not understood yet for the beginning of the next conversation. If something typed has
      // waited for the end of this turn, it has a new one already.
      if (this.#turn === turn && turn.how === "voice" && turn.given && !turn.heard) this.#close();
    }
    this.#place = undefined;
    this.#playsUntil = 0;
    this.#touch();
  }

  /** The device is gone, so nobody hears the rest. */
  gone(deviceId: string): void {
    if (this.#place?.deviceId === deviceId) this.leave(this.#place.sessionId);
  }

  heard({ session_id, turn, ...heard }: TurnHeardMessage): void {
    const id = this.#place?.sessionId === session_id ? this.#recent.get(turn) : undefined;
    if (!id) return;
    // Its row is not there yet.
    if (this.#turn?.id === id && !this.#turn.over) this.#turn.waited = heard;
    else this.#write(() => this.#parts.usage.writeHeard(id, this.#userId, heard));
  }

  /** Something typed. It is answered in writing (8.9). */
  async typed(text: string, deviceId: string, front = ""): Promise<void> {
    this.#rest();
    const calls: string[] = [];
    const stopped = this.#stopsWith(text, calls);
    if (stopped) {
      this.#typed = this.#typed.filter((one) => one.deviceId !== deviceId);
      if (this.#turn?.how === "typed") this.#stop(0);
      const title = this.#parts.desk?.tasksOf(this.#userId)?.goesOn(this.#userId, true);
      this.#answer(deviceId, title && stopped !== "all_stopped" ? `${TEXTS[stopped]} The task "${title}" goes on. Say "cancel the task" to end it.` : TEXTS[stopped]);
      return this.#touch();
    }
    await this.#refresh();
    const { usage } = this.#parts;
    const plan = this.#plan!;
    if (plan.id === "none") this.#answer(deviceId, TEXTS.plan_ended);
    else if (await usage.capReached(this.#userId)) this.#answer(deviceId, TEXTS.cap);
    else if (!(await usage.takeTyped(this.#userId, plan.limits.typed_messages_a_day))) this.#answer(deviceId, TEXTS.typed_used_up);
    else if (this.#forgotten) this.#leave(deviceId);
    else {
      this.#countTyped(-1);
      this.#typed.push({ text, deviceId, stopped: calls, front });
      this.#nextTyped();
    }
    this.#touch();
  }

  /**
   * Something has happened without a word: the user has brought a file back with a click, or what they have typed was done after their
   * approval. It stands in the conversation as if the assistant had said it. Otherwise it would go on believing what was so before. False if this
   * conversation is over.
   */
  happened(what: string, outside = false): boolean {
    if (this.#ended) return false;
    this.#news.push({ what, outside });
    // Without a memory, nobody knows yet what was said before. It gets one as soon as somebody talks, or is put aside.
    if (this.#memory && (!this.#turn || this.#turn.over)) this.#takeNews();
    return true;
  }

  /** Nobody has talked after all. What has happened belongs to the last conversation. */
  async #leaveNews(): Promise<void> {
    if (this.#memory || this.#news.length === 0) return;
    const { remember_hours: hours } = (await this.#parts.settings()).conversation;
    for (const { what, outside } of this.#news.splice(0)) await addLater(this.#parts.database, this.#userId, hours, what, outside);
  }

  /** In the order in which it was said and done. */
  #takeNews(): void {
    for (const { what: text, outside } of this.#news.splice(0)) {
      if (outside) this.#markOutside();
      const one: Remembered = { who: "assistant", text };
      const { said, conversationId } = this.#memory!;
      said.push(one);
      this.#write(() => inTransaction(this.#parts.database, (client) => writeDown(client, conversationId, "typed", [one])));
      this.#voice?.session.happened(text);
    }
  }

  /** Another character, name or language counts from the next words on. */
  settingsHaveChanged(): void { this.#settingsHaveChanged = true; }

  /** The user has changed by hand what the assistant remembers about them, or their routines. It counts from the next turn on. */
  knowsAnew(): void { this.#knowsOld = true; }

  /** The user has deleted what was said. What is going on ends. Returns when nothing of it is on its way into the database any more. */
  async forget(): Promise<void> {
    [this.#forgotten, this.#ended] = [true, true];
    this.#rest();
    this.#news.length = 0;
    for (const { deviceId } of this.#typed.splice(0)) this.#leave(deviceId);
    this.#stop(0);
    this.#state("idle");
    this.#place = undefined;
    this.#close();
    for (const goOn of this.#afterTyped.splice(0)) goOn();
    await this.#writes;
  }

  /** Something typed gets no answer any more, and does not count. */
  #leave(deviceId: string): void {
    this.#write(() => this.#parts.usage.returnTyped(this.#userId));
    this.#answer(deviceId, TEXTS.forgotten);
  }

  /** The server stops. */
  async end(): Promise<void> {
    this.#ended = true;
    this.#rest();
    this.#stop(0);
    this.#close();
    await this.#leaveNews();
    await this.#writes;
  }

  // -- One turn ---------------------------------------------------------------------------------

  #begin(how: Turn["how"], number: number, place: Place | undefined, deviceId = place!.deviceId): Turn {
    // The app says so when the user talks over the assistant. This is only for the case that it has not.
    const before = this.#turn;
    this.#changing = true;
    this.#stop(0);
    this.#changing = false;
    // What the next one is told when it is connected is what counts now, with everything that was said.
    if (this.#knowsOld) this.#close();
    const turn: Turn = {
      id: randomUUID(), how, aloud: how !== "typed", number, place, deviceId, from: performance.now(), silenceMs: 0, voiceInMs: 0, voiceOutMs: 0, recording: [], hasAll: false, before: "", heard: "", said: "", firstWords: "",
      held: false, committed: false, over: false, interrupted: undefined, failed: [], given: false, session: undefined, soundMs: 0, provider: "none", backup: false, did: [], doing: 0, sources: [], suggestions: [], front: this.#front,
    };
    this.#turn = turn;
    this.#rest();
    if (how !== "voice") return turn;
    this.#recent.set(number, turn.id);
    // The user has only paused, and goes on. Both parts are one. The voice sees it in the same way if it has the first part. If it is
    // another one, it gets the sound of it again, and so it does at a second try.
    if (before?.how === "voice" && before.place === place && before.interrupted && !before.dictated && !isAnswered(before) && !isStop(before.heard) && performance.now() - before.interrupted < SPEAKS_ON_MS) {
      turn.before = before.heard || before.before;
      turn.recording.push(...before.recording);
      turn.hasAll = before.recording.length > 0;
      if (turn.hasAll && (before.session ? before.session !== this.#voice?.session : !before.given)) {
        turn.before = "";
        for (const { sound, quiet } of before.recording) this.#give(turn, sound, quiet);
      }
      return turn;
    }
    // Somebody else speaks now for everybody (8.7). Without this, the user would wait for the one that does not answer.
    const now = this.#parts.voices.pick();
    if (this.#voice && now !== "down" && now.provider !== this.#voice.provider) this.#close();
    return turn;
  }

  #tooMany(): boolean {
    const now = performance.now();
    if (now - this.#begun.since > 60_000) this.#begun = { count: 0, since: now };
    this.#begun.count += 1;
    return this.#begun.count > MOST_TURNS_A_MINUTE;
  }

  /** Gives the voice a piece of what the user says. */
  #give(turn: Turn, sound: Uint8Array, quiet: boolean): void {
    this.#with((voice) => {
      if (turn.over) return;
      [turn.given, turn.session] = [true, voice];
      voice.sendAudio(sound, quiet);
    });
  }

  /** The user has finished, or the server wants something said. From now on, the voice works on this turn. */
  #commit(turn: Turn, work: (voice: VoiceSession) => void): void {
    turn.committed = true;
    this.#with((voice) => {
      if (turn.over) return;
      [turn.given, turn.session] = [true, voice];
      ({ provider: { id: turn.provider }, backup: turn.backup } = this.#voice!);
      this.#working.push(turn);
      work(voice);
    });
  }

  /** Stops what is running. The user has heard this much of it. */
  #stop(heardMs: number): void {
    const turn = this.#turn;
    if (!turn || turn.over) return;
    turn.interrupted = performance.now();
    this.#playsUntil = 0;
    if (this.#working.includes(turn)) return void this.#voice?.session.cancelReply(heardMs);
    // The voice does not know of it as a turn yet, so it says nothing about its end. It may have some of its sound.
    turn.over = true;
    if (turn.given) this.#close();
    this.#finish(turn);
  }

  /** The voice is done with a turn. */
  #done(turn: Turn): void {
    if (turn.over) return;
    if (turn.failure && this.#tryAgain(turn, turn.failure)) return;
    turn.over = true;
    this.#finish(turn);
  }

  /** Once more, with the voice that is chosen now. The user has not heard any answer yet, and only waits a little longer. */
  #tryAgain(turn: Turn, { kind, code }: ProviderError): boolean {
    const provider = this.#voice?.provider;
    // A mistake of this server says nothing about the company, and must not make it change over for everybody.
    if (provider && !FINAL.has(kind) && code !== "internal") this.#parts.voices.report(provider.id, { ok: false, kind });
    turn.failed.push(provider?.id ?? "none");
    // What was done must not be done twice.
    if (turn.interrupted || turn.answerMs !== undefined || turn.did.length + turn.doing > 0 || FINAL.has(kind) || !this.#mayTry(turn.failed, turn.how)) return false;
    delete turn.failure;
    turn.said = "";
    turn.given = false;
    this.#close();
    this.#commit(turn, (voice) => {
      if (turn.how === "greeting") return voice.prompt(turn.order!, turn.aloud);
      if (turn.how === "typed") return voice.sendText(turn.heard, false);
      if (turn.heard) return voice.sendText(turn.heard, true); // the words are known already
      if (turn.hasAll) turn.before = ""; // it is written down as a whole this time
      for (const { sound, quiet } of turn.recording) voice.sendAudio(sound, quiet);
      voice.commitUserTurn(turn.held);
    });
    return true;
  }

  /** Whether another try makes sense after these. The one that has switched everybody to the reserve must not be the last. */
  #mayTry(failed: string[], how: Turn["how"] | undefined): boolean {
    const next = this.#parts.voices.pick(how === "typed");
    return next !== "down" && (failed.length < TRIES || (failed.length === TRIES && !failed.includes(next.provider.id)));
  }

  /** Whatever its reason: the turn is over. It is written down, and the user can go on. */
  #finish(turn: Turn): void {
    const { voices, usage, log } = this.#parts;
    const { how, failure, provider, backup } = turn;
    const doneMs = performance.now() - turn.from;
    turn.recording = turn.interrupted && !isAnswered(turn) ? turn.recording : [];
    if (failure) log.warn({ code: `${failure.kind}.${failure.code}`.replace(/[^\w.-]/g, "_").slice(0, 60) }, "voice.turn_failed");
    // Nobody waits for the others as for a spoken answer, so they only show that it works.
    else if (how !== "voice" && turn.said) voices.report(provider, { ok: true });
    else if (how === "voice" && turn.answerMs !== undefined) voices.report(provider, { ok: true, answerMs: turn.answerMs - turn.silenceMs });

    const said: Remembered[] = [];
    const notWanted = failure?.kind === "refused";
    // A question without an answer is forgotten. The model would answer it with the next one, and what a host has refused would be refused again.
    if (isAnswered(turn)) {
      if (turn.heard) said.push(turn.question = { who: "user", text: turn.heard });
      said.push(turn.reply = { who: "assistant", text: turn.said });
    }
    this.#memory?.said.push(...said);
    // An empty try, such as a key that was only tapped, is not worth a row.
    if (this.#memory && (turn.committed || turn.voiceInMs >= NO_WORD_MS)) {
      const { conversationId } = this.#memory;
      // The voice still has in mind what was read earlier in this conversation, and can speak of it in a greeting too.
      const hasOutside = turn.isHello?.headline || this.#memory.outside;
      this.#write(() => inTransaction(this.#parts.database, async (client: Client) => {
        if (said.length && !this.#forgotten) await writeDown(client, conversationId, how, said);
        if (turn.isHello && turn.said && !this.#forgotten) await writeGreeting(client, this.#userId, turn.said, hasOutside);
        await usage.writeTurn({
          id: turn.id, userId: this.#userId, how, provider, backup, voiceInMs: turn.voiceInMs, voiceOutMs: turn.voiceOutMs, wordsMs: turn.wordsMs, firstSoundMs: turn.firstSoundMs,
          answerMs: turn.answerMs, doneMs, interrupted: turn.interrupted !== undefined, failed: failure && `${failure.kind}.${failure.code}`, way: turn.way, actedMs: turn.actedMs, heardActedMs: turn.heardActedMs,
        }, client);
        if (turn.waited) await usage.writeHeard(turn.id, this.#userId, turn.waited, client);
      }));
    }

    if (this.#memory) this.#takeNews();

    this.#voiceMsLeft -= turn.voiceInMs + turn.voiceOutMs;
    this.#usage = { ...this.#usage!, voice_seconds_left_today: Math.max(0, Math.floor(this.#voiceMsLeft / 1000)) };

    // What comes next is only offered after an answer that has come to its end.
    const under = { sources: turn.sources.slice(0, MOST_SOURCES), suggestions: isAnswered(turn) && !failure && !turn.interrupted ? firstOfThem(turn.suggestions.flat()) : [] };
    if (how === "typed") {
      // Whoever has begun to talk instead does not want to read anything. It counts all the same, because it was asked and paid for.
      if (turn.said) this.#answer(turn.deviceId, turn.said, under);
      // Nothing has come of the answer, but something was done, or still will be.
      else if (turn.did.length > 0) this.#answer(turn.deviceId, turn.did.join(" "), under);
      else if ((!turn.interrupted || this.#ended) && turn.doing === 0) {
        this.#countTyped(1);
        this.#write(() => usage.returnTyped(this.#userId));
        if (this.#forgotten) this.#answer(turn.deviceId, TEXTS.forgotten);
        else this.#answer(turn.deviceId, notWanted ? TEXTS.not_wanted : TEXTS.typed_failed, under);
      }
      this.#parts.send(turn.deviceId, { type: "usage", usage: this.#usage });
    } else if (turn.place === this.#place && turn.place) {
      // The pages were shown when they were found. Now they come once more together with the buttons, so that an app can take the newest as it is.
      if (under.suggestions.length > 0) this.#parts.send(turn.deviceId, { type: "answer.panel", session_id: turn.place.sessionId, text: "", sources: under.sources, suggestions: this.#inTheirLetters(under.suggestions) });
      // Whoever has heard nothing would say it again, although it was done. If it is still going on, how it ends is told later.
      const message = turn.did.length > 0 ? cut(`${turn.did.join(" ")} ${TEXTS.no_voice}`, 500) : turn.doing > 0 ? undefined : notWanted ? TEXTS.not_wanted : TEXTS.failed;
      if (failure && failure.kind !== "nothing_heard" && how === "voice" && !turn.place.refused && message) this.#parts.send(turn.deviceId, { type: "error", code: notWanted ? "not_wanted" : "voice_failed", message });
      this.#parts.send(turn.deviceId, { type: "usage", usage: this.#usage });
      const used = this.#voiceMsLeft <= 0;
      if (used && how === "voice" && !this.#toldUsedUp && !failure && !turn.interrupted && !this.#ended) return this.#sayUsedUp(turn);
      if (used) turn.place.refused = true;
      this.#state(turn.place.refused || turn.number === 0 ? "idle" : "listening", turn.number);
      // What it has cost is written down by then. Nobody gets past the ceiling with a conversation that never ends.
      if (how === "voice") this.#write(() => this.#lookAtTheCap(turn.place!));
    }
    if (this.#ended) return;
    this.#touch();
    this.#nextTyped();
    if (!this.#answersTyped) for (const goOn of this.#afterTyped.splice(0)) goOn();
    this.#sumUpIfLong();
  }

  /** Something that was typed is being answered, or waits for it. */
  get #answersTyped(): boolean { return this.#typed.length > 0 || (this.#turn?.how === "typed" && !this.#turn.over); }

  #typedIsAnswered(): Promise<void> {
    if (!this.#answersTyped) return Promise.resolve();
    return new Promise((resolve) => {
      this.#afterTyped.push(resolve);
      setTimeout(resolve, TYPED_FIRST_MS).unref();
    });
  }

  /**
   * The last sentence of the day (8.9). For the app it still belongs to the reply that has used up the rest, so that the user
   * hears both. It costs the user nothing, because there is nothing left.
   */
  #sayUsedUp(last: Turn): void {
    this.#toldUsedUp = true;
    this.#notice("minutes_used_up");
    const turn = this.#begin("greeting", last.number, last.place);
    turn.after = last.said;
    turn.order = USED_UP_ORDER;
    this.#commit(turn, (voice) => voice.prompt(USED_UP_ORDER, true));
  }

  /** Ends the talking when the money of the day is used up. What the assistant is saying is still heard. */
  async #lookAtTheCap(place: Place): Promise<void> {
    if (place.refused || !(await this.#parts.usage.capReached(this.#userId)) || this.#place !== place) return;
    place.refused = true;
    this.#notice("voice_down", TEXTS.cap);
    this.#state("idle");
  }

  async #greet(place: Place, status: PcStatus | undefined, isVeryFirst: boolean): Promise<void> {
    const mine = this.#mine!;
    const { greeting } = mine;
    if (greeting === "off") {
      this.#state("idle", 0);
      return this.#touch();
    }
    await this.#writes; // the last greeting may only just have been said
    const made = isVeryFirst ? { order: firstGreetingFor({ settings: mine, now: new Date(), acts: this.#mayAct }), headline: false } : await this.#welcome(place, mine, status);
    if (!made || this.#place !== place) return;
    const { order, headline } = made;
    // A headline is a text from outside, like everything that was looked up in the conversation.
    this.#with(() => { if (headline) this.#markOutside(); this.#ready(place); });
    const turn = this.#begin("greeting", 0, place);
    [turn.order, turn.aloud, turn.isHello] = [order, greeting === "spoken", { headline }];
    this.#commit(turn, (voice) => voice.prompt(order, turn.aloud));
  }

  /** The order for a greeting at the start of the app, or nothing if it comes too late by now. Only the first one of a day has something to tell (7.4). */
  async #welcome(place: Place, mine: UserSettings, status: PcStatus | undefined): Promise<{ order: string; headline: boolean } | undefined> {
    const { database, desk, briefing, settings } = this.#parts;
    const { first, recent } = await lastGreetings(database, this.#userId);
    const { greeting_waits_ms } = (await settings()).conversation;
    const [found, reminders] = first ? await Promise.all([briefing?.for(this.#userId, mine, greeting_waits_ms), this.#mayAct ? desk!.today(this.#userId, mine.time_zone) : undefined]) : [];
    // The user may have typed something in the meantime, such as "carry on", or begun to talk.
    await this.#typedIsAnswered();
    if (this.#place !== place) return undefined;
    // From here on, the task counts as asked about, and nobody asks a second time. So nothing may come in between any more.
    const resume = this.#mayAct ? desk?.tasksOf(this.#userId)?.forTheGreeting(this.#userId) : undefined;
    const { facts, headline } = factsFor({ ...found, reminders, task: resume !== undefined, pc: first && mine.greeting_pc !== false ? attention(status) : undefined });
    // An earlier greeting can hold a headline of its day. The model sees it again only where such a text is in play anyway.
    return { order: greetingFor({ first, settings: mine, now: new Date(), facts, recent: recent.filter(({ outside }) => !outside || headline || this.#memory?.outside).map(({ text }) => text), resume }), headline };
  }

  /** Something that the assistant says by itself, now that the app has said that it suits. */
  async #announce(place: Place, about: string): Promise<void> {
    const news = await this.#parts.announcements?.take(this.#userId, about);
    if (this.#place !== place) return;
    if (!news) {
      this.#state("idle", 0);
      return this.#touch();
    }
    const { order, outside } = news;
    // What a routine has found on the web is in the conversation now, like everything that was looked up in it.
    this.#with(() => { if (outside) this.#markOutside(); this.#ready(place); });
    const turn = this.#begin("greeting", 0, place);
    turn.order = order;
    this.#commit(turn, (voice) => voice.prompt(order, true));
  }

  #countTyped(more: number): void { this.#usage = { ...this.#usage!, typed_messages_left_today: this.#usage!.typed_messages_left_today + more }; }

  #nextTyped(): void {
    if (this.#changing || (this.#turn?.how === "typed" && !this.#turn.over)) return;
    const next = this.#typed.shift();
    if (!next) return;
    const turn = this.#begin("typed", -1, undefined, next.deviceId);
    [turn.heard, turn.front] = [next.text, next.front];
    this.#commit(turn, (voice) => {
      voice.sendText(next.text, false);
      for (const callId of next.stopped) voice.stopped(callId, STOPPED);
    });
  }

  // -- What the voice says ----------------------------------------------------------------------

  /** `provider` stays the same when the voice is closed, and what it had begun by then is paid for as well. */
  #listen(session: VoiceSession, provider: string, kindOf: (turn: Turn | undefined) => Kind): void {
    const now = (): Turn | undefined => this.#working[0] ?? this.#turn;
    session.on("user-transcript", (text, final) => {
      const turn = now();
      if (!turn || turn.over) return;
      const all = [turn.before, text].filter(Boolean).join(" ");
      if (final) {
        turn.heard = all;
        turn.wordsMs = performance.now() - turn.from;
      }
      this.#caption(turn, "user", all, final);
      if (final && turn.how === "voice" && turn === this.#turn) this.#understood(turn, text);
    });
    session.on("assistant-transcript", (text, final) => {
      const turn = now();
      if (!turn) return;
      if (turn.over) return void this.#shorten(turn, text);
      turn.said = text;
      if (turn.how !== "typed") this.#caption(turn, "assistant", text, final);
    });
    session.on("audio", (sound, ready) => {
      const turn = now();
      if (!turn || turn.over || turn.place !== this.#place || !turn.place) return;
      const waited = performance.now() - turn.from;
      if (turn.firstSoundMs === undefined) this.#state("speaking", turn.number);
      turn.firstSoundMs ??= waited;
      if (!ready) {
        turn.answerMs ??= waited;
        turn.voiceOutMs += sound.length / OUT_BYTES_A_MS;
      }
      const ms = sound.length / OUT_BYTES_A_MS;
      if (ready) turn.firstWords = turn.said;
      turn.soundMs += ms;
      this.#playsUntil = Math.max(this.#playsUntil, performance.now()) + ms;
      const { place } = turn;
      for (let at = 0; at < sound.length; at += PIECE) {
        this.#parts.sendSound(place.deviceId, packSound({ session_id: place.sessionId, turn: turn.number, number: place.sounds++, codec: "pcm16", first_words: ready, sound: sound.subarray(at, at + PIECE) }));
      }
    });
    session.on("usage", (usage) => {
      const turn = now();
      this.#write(() => this.#parts.usage.writeCost(this.#userId, turn?.id, kindOf(turn), provider, usage));
    });
    session.on("error", (error) => {
      const turn = this.#working[0];
      if (turn) turn.failure = error;
      else if (error.fatal) this.#close(); // between two turns: the next one gets another voice
    });
    session.on("turn-end", () => {
      const turn = this.#working.shift();
      if (turn) this.#done(turn);
    });
    session.on("tool-call", (call) => void this.#act(session, call, now()));
  }

  // -- What is done -----------------------------------------------------------------------------

  /** Some words are no question for the model. */
  #understood(turn: Turn, words: string): void {
    const { desk } = this.#parts;
    if (this.#stopsWith(words)) return this.#stop(0);
    if (!desk || !this.#acts) return;
    if (performance.now() > this.#dictatesUntil) this.#dictatesUntil = beginsDictation(words) ? performance.now() + DICTATES_MS : 0;
    else if (endsDictation(words)) this.#dictatesUntil = 0;
    else {
      const last = beforeTheEnd(words);
      if (last === undefined) return void this.#dictate(turn, turn.heard);
      // "See you tomorrow. Stop typing.", in one breath.
      void this.#dictate(turn, last);
      this.#dictatesUntil = 0;
    }
  }

  /** What was said goes to the window in front as it is, without the model. */
  async #dictate(turn: Turn, words: string): Promise<void> {
    this.#stop(0);
    turn.dictated = true;
    this.#dictatesUntil = performance.now() + DICTATES_MS;
    // One sentence follows the other without a new line.
    const { result } = await this.#run(turn, "type_text", { text: `${this.#shown(words)} ` }, { dictated: true });
    if (result.ok || this.#ended) return;
    // Nobody may go on speaking into nothing.
    this.#dictatesUntil = 0;
    this.#parts.announcements?.offer(this.#userId, turn.deviceId, { kind: "not_typed", result: result.summary });
  }

  /**
   * "Stop" and "cancel", spoken or typed (7.7, 10.4). It returns something if that is all that was said, so that nobody has to be asked. A
   * sentence such as "no, cancel the shutdown" stops what waits as well, and still gets its answer. `typed` gets the calls that typed words
   * have stopped, because the turn of these words begins only later.
   */
  #stopsWith(words: string, typed?: string[]): "left" | "quiet" | "all_stopped" | undefined {
    const { desk } = this.#parts;
    const waits = desk?.waits(this.#userId);
    const tasks = desk?.tasksOf(this.#userId);
    if (tasks?.has(this.#userId) && stopsAll(words)) {
      this.#dictatesUntil = 0;
      this.#cancel(typed !== undefined, typed, true);
      void tasks.stopAll(this.#userId).catch((err: unknown) => this.#parts.log.error({ err }, "tasks.failed"));
      return "all_stopped";
    }
    const no = waits !== undefined && isNo(words);
    if (isStop(words) || no) {
      this.#dictatesUntil = 0;
      // "Wait a minute" is no answer to the question on the card, but it stops a countdown, and everything that is going on.
      const how = no || waits === "countdown" ? "left" : "quiet";
      // What is typed is answered at once. What is said is answered by the late result.
      if (waits !== "approval" || no) this.#cancel(typed !== undefined && how === "left", typed, isStop(words) && isNo(words));
      // A longer task is none of what has ended now, and the user has to know how to end it (0015).
      if (!typed && tasks && this.#place) {
        const title = tasks.goesOn(this.#userId, waits !== undefined);
        if (title) this.#parts.announcements?.offer(this.#userId, this.#place.deviceId, { kind: "task_goes_on", title });
      }
      return how;
    }
    if (waits && cancels(words, waits === "countdown")) this.#cancel(true, typed);
    return undefined;
  }

  /** `told`: the assistant answers the words that have stopped it, so nothing more has to be said about it. `everything`: "Cancel" and nothing else, so it also means a question after a click. */
  #cancel(told: boolean, typed?: string[], everything = false): void {
    for (const [callId, one] of this.#stoppable) {
      // What the PC has begun, it brings to its end. The model must not hear that it was not done.
      if (!one.waits()) continue;
      one.told ||= told;
      if (typed) typed.push(callId);
      else this.#voice?.session.stopped(callId, STOPPED);
      // What was typed is not handed on if nothing but "stop" stood in it.
      if (typed && this.#voice?.session === one.session) one.session.sendToolResult(callId, STOPPED);
    }
    this.#parts.desk?.cancel(this.#userId, everything);
  }

  /** Whether there is a PC that can do something, and whether the voice was told of the actions. The same for longer tasks. */
  #mayAct = false;
  #acts = false;
  #mayTask = false;
  #tasks = false;
  /** Where the longer tasks are, as the voice knows it. */
  #toldTasks = "";

  #run(turn: Turn, tool: string, parameters: Record<string, unknown>, more: Pick<Wish, "unreadable" | "dictated"> = {}): Promise<Outcome> {
    const { time_zone: timeZone, city, hindi_script } = this.#mine!;
    const said = this.#memory?.said ?? [];
    // The summary of older parts is left out: a model has written it, also from what stood in a text from outside.
    const earlier = said.filter(({ who }) => who === "user").map(({ text }) => text);
    const last = said.at(-1);
    return this.#parts.desk!.run({
      userId: this.#userId, timeZone, city, conversationId: this.#memory!.conversationId, source: turn.how === "typed" ? "typed" : "voice", tool, parameters, ...more,
      words: turn.heard, before: earlier.join("\n"), replied: last?.who === "assistant" ? last.text : "", roman: hindi_script === "roman", outside: this.#memory!.outside, links: this.#links, longer: this.#tasks,
      spent: (kind, provider, usage) => this.#write(() => this.#parts.usage.writeCost(this.#userId, turn.id, kind, provider, usage)),
    });
  }

  /** Has done what the model has called, and gives it the result. It is done even if the user has begun to speak meanwhile. */
  async #act(session: VoiceSession, { callId, name, arguments: parameters, unreadable }: ToolCall, turn: Turn | undefined): Promise<void> {
    const { desk } = this.#parts;
    if (!desk || !this.#acts || !turn) return session.sendToolResult(callId, not("not_supported", "This action does not exist yet."));
    if (name === "type_text" && performance.now() < this.#dictatesUntil) return session.sendToolResult(callId, not("cancelled", "Nothing was typed yet. From now on, the app types everything that the user says. Tell them in a few words that they can begin."));
    const tool = desk.tools(this.#tasks).find((one) => one.name === name);
    const changes = tool !== undefined && !onlyLooks(tool, parameters);
    if (changes) turn.doing += 1;
    const next: Suggestion[] = [];
    turn.suggestions.push(next);
    const { result, later, waits, say, outside, sources, waitedMs } = await this.#run(turn, name, parameters, unreadable ? { unreadable } : {});
    if (outside) this.#markOutside();
    for (const { url } of sources ?? []) this.#links.add(plainAddress(url));
    const fresh = (sources ?? []).filter(({ url }) => !turn.sources.some((one) => one.url === url)); // a second try finds the same
    turn.sources.push(...fresh);
    // What is said does not hold any address, so the pages are shown as soon as they are found. Later, the user can have gone on to something else,
    // and they would stand under the next answer. What was typed gets them together with its answer.
    if (fresh.length > 0 && !this.#ended && (turn.how === "typed" ? turn.over : this.#turn === turn)) {
      this.#parts.send(turn.deviceId, { type: "answer.panel", ...(turn.place ? { session_id: turn.place.sessionId } : {}), text: "", sources: turn.sources.slice(0, MOST_SOURCES), suggestions: [] });
    }
    if (!later) next.push(...suggestionsFor({ tool: name, parameters, words: turn.heard, front: turn.front }, result));
    if (result.ok && turn.actedMs === undefined) {
      turn.actedMs = performance.now() - turn.from;
      if (waitedMs !== undefined) turn.heardActedMs = waitedMs;
    }
    session.sendToolResult(callId, result, say);
    this.#countsDown(session, callId, result);
    if (changes) turn.doing -= 1;
    if (later) {
      // The user knows that it waits for them, or that it goes on.
      turn.did.push(forTheUser(result.summary));
      return this.#endsLater(session, callId, turn, later, result.data["still_going_on"] ? "finished" : "approved", waits ?? (() => false));
    }
    if (!changes || (!isActivity(result) && !this.#forgotten)) return;
    turn.did.push(forTheUser(result.summary));
    // The voice has failed while it was done, or the user has deleted the conversation.
    if (turn.over && (turn.failure || this.#forgotten)) this.#tellAnswer(turn, { result, ...(say ? { say } : {}), ...(outside ? { outside } : {}) }, "finished");
  }

  /** The PC does it in a few seconds. Until then, the user can stop it. */
  #countsDown(session: VoiceSession, callId: string, { data }: Told["result"]): void {
    const seconds = data["countdown_seconds"];
    if (typeof seconds !== "number") return;
    this.#stoppable.set(callId, { session, told: true, waits: () => true });
    setTimeout(() => this.#stoppable.delete(callId), seconds * 1_000).unref();
  }

  async #endsLater(session: VoiceSession, callId: string, turn: Turn, later: Promise<Told>, kind: "approved" | "finished", waits: () => boolean): Promise<void> {
    const wait = { session, told: false, waits };
    this.#stoppable.set(callId, wait);
    this.#approvals += 1;
    const answer = await later;
    this.#approvals -= 1;
    this.#stoppable.delete(callId);
    if (answer.outside) this.#markOutside();
    if (this.#voice?.session === session) session.sendToolResult(callId, answer.result);
    this.#countsDown(session, callId, answer.result);
    const { code } = answer.result;
    if (!(wait.told && code === "cancelled")) this.#tellAnswer(turn, answer, kind);
  }

  /** What has come of something that the user had to approve, or that has taken long. When they have not answered, nobody is there to hear it. */
  #tellAnswer({ how, deviceId }: Turn, { result: { ok, code, summary }, say, outside }: Told, kind: "approved" | "finished"): void {
    // What was said is deleted, and not what was wanted: the user still waits to hear how it has ended.
    if (code === "timeout" || (this.#ended && !this.#forgotten)) return;
    const left = !ok && (code === "denied" || code === "cancelled");
    if (how === "typed") {
      const text = left ? TEXTS.left : (say ?? forTheUser(summary));
      this.#answer(deviceId, text);
      if (!this.happened(text)) void this.#handOn(text, outside ?? false).catch((err: unknown) => this.#parts.log.error({ err }, "conversation.not_handed_on"));
      return;
    }
    this.#parts.announcements?.offer(this.#userId, deviceId, left ? { kind: "denied" } : { kind, result: say ?? summary }, outside);
  }

  /** From now on, text from outside is in play in this conversation, also when it goes on tomorrow (10.4). */
  #markOutside(): void {
    const memory = this.#memory!;
    if (memory.outside) return;
    memory.outside = true;
    this.#write(() => markOutside(this.#parts.database, memory.conversationId));
  }

  /** The app was still playing a reply when the user stopped it. So the user has heard less than was written down. */
  #shorten(turn: Turn, text: string): void {
    const { question, reply } = turn;
    if (!reply) return;
    turn.said = reply.text = text;
    const gone = isAnswered(turn) ? [] : [question, reply].filter((one) => one !== undefined);
    for (const one of gone) one.text = "";
    if (this.#memory) this.#memory.said = this.#memory.said.filter((one) => !gone.includes(one));
    for (const one of gone.length > 0 ? gone : [reply]) this.#write(() => shorten(this.#parts.database, one));
  }

  // -- The voice --------------------------------------------------------------------------------

  /** Does something with the voice, as soon as it is connected. Everything keeps its order. */
  #with(work: (voice: VoiceSession) => void): void {
    if (this.#voice && !this.#opening) return work(this.#voice.session);
    this.#waiting.push(work);
    if (!this.#opening) void this.#open();
  }

  async #open(): Promise<void> {
    this.#opening = true;
    try {
      // What is done here can close the voice again, for a second try with another one.
      while (this.#waiting.length > 0 && !this.#ended) {
        if (this.#voice) this.#waiting.shift()!(this.#voice.session);
        else await this.#connect();
      }
    } catch (error) {
      this.#waiting = [];
      if (!(error instanceof VoiceFailure)) this.#parts.log.error({ err: error }, "voice.not_opened");
      const { kind, code } = error instanceof VoiceFailure ? error : { kind: "other" as const, code: "connect" };
      const turn = this.#turn;
      if (this.#place && !this.#place.refused) {
        this.#notice("voice_down");
        this.#place.refused = true;
      }
      if (turn && !turn.over) {
        turn.failure = { kind, code, fatal: true };
        turn.over = true;
        this.#finish(turn);
      } else this.#state("idle");
    } finally {
      this.#opening = false;
    }
    // The next typed message gets a try of its own.
    if (this.#waiting.length > 0 && !this.#ended) void this.#open();
  }

  async #connect(): Promise<void> {
    const { voices } = this.#parts;
    const isNew = this.#memory === undefined;
    const memory = (this.#memory ??= await recall(this.#parts.database, this.#userId, (await this.#parts.settings()).conversation.remember_hours));
    // What has happened before the first word of this conversation.
    if (isNew) this.#takeNews();
    const mine = this.#mine!;
    const failed: string[] = [];
    for (;;) {
      const how = this.#turn?.over === false ? this.#turn.how : undefined;
      const choice = voices.pick(how === "typed");
      if (choice === "down") throw new VoiceFailure("outage", "all_down");
      const { provider, backup } = choice;
      const { desk } = this.#parts;
      const [acts, withTasks] = [this.#mayAct, this.#mayAct && this.#mayTask];
      this.#knowsOld = false;
      const known = acts ? await desk!.known(this.#userId) : undefined;
      try {
        const session = await provider.connect({
          instructions: instructionsFor(mine.character, acts, withTasks),
          context: contextFor({ settings: mine, plan: this.#plan!, voiceSecondsLeft: Math.max(0, this.#voiceMsLeft / 1000), device: "PC", summary: memory.summary, now: new Date(), ...(known ? { front: this.#front, ...known } : {}) }),
          history: memory.said.map(({ who, text }) => ({ who, text })),
          voice: voices.voiceId(provider.id, mine.character), address: mine.address, tools: acts ? desk!.tools(withTasks) : [], clock: () => localOf(new Date(), this.#mine!.time_zone),
        });
        [this.#acts, this.#tasks, this.#toldFront, this.#toldTasks] = [acts, withTasks, this.#front, known?.tasks.join(" ") ?? ""];
        if (this.#ended) return void session.close();
        this.#voice = { session, provider, backup };
        this.#tellBackup();
        this.#working = [];
        this.#listen(session, provider.id, (turn) => turn?.how ?? "voice");
        return;
      } catch (error) {
        if (!(error instanceof VoiceFailure)) this.#parts.log.error({ err: error }, "voice.not_opened");
        else voices.report(provider.id, { ok: false, kind: error.kind });
        failed.push(provider.id);
        if (!this.#mayTry(failed, how)) throw error;
      }
    }
  }

  #close(): void {
    const voice = this.#voice;
    this.#voice = undefined;
    this.#working = [];
    void voice?.session.close().catch((err: unknown) => this.#parts.log.warn({ err }, "voice.not_closed"));
  }

  /** What counts for this user now: the settings, the plan and what is left of it. */
  async #refresh(): Promise<void> {
    const { database, usage } = this.#parts;
    const [{ plan, usage: left }] = await Promise.all([usage.left(this.#userId), this.#mine && !this.#settingsHaveChanged ? undefined : readUser(database, this.#userId).then(({ settings }) => {
      this.#mine = settings;
      this.#settingsHaveChanged = false;
      // The voice was told of the old ones.
      if (!this.#turn || this.#turn.over) this.#close();
      else this.#settingsHaveChanged = true;
    })]);
    this.#plan = plan;
    this.#usage = left;
    this.#voiceMsLeft = left.voice_seconds_left_today * 1000;
    if (this.#voiceMsLeft > 0) this.#toldUsedUp = false;
    const { features } = await this.#parts.settings();
    const tasks = this.#parts.desk?.tasksOf(this.#userId);
    this.#mayAct = (this.#parts.desk?.mayAct(this.#userId) ?? false) && Boolean(features["actions"]);
    this.#mayTask = tasks !== undefined && Boolean(features["tasks"]);
    // It has got its list of actions when it was connected.
    if (this.#voice && (this.#acts !== this.#mayAct || this.#tasks !== (this.#mayAct && this.#mayTask)) && (!this.#turn || this.#turn.over)) this.#close();
    if (this.#voice && this.#acts && this.#front && this.#front !== this.#toldFront) {
      this.#toldFront = this.#front;
      this.#voice.session.updateContext(`The app in front on the PC is now "${this.#front.replace(/["\n]/g, " ").slice(0, 100)}".`);
    }
    const open = this.#tasks ? (tasks?.known(this.#userId).join(" ") ?? "") : "";
    if (this.#voice && open !== this.#toldTasks) {
      this.#toldTasks = open;
      this.#voice.session.updateContext(open ? `Longer tasks now: ${open}` : "No longer task is open any more.");
    }
  }

  async #refusal(): Promise<"plan_ended" | "minutes_used_up" | "voice_down" | "cap" | undefined> {
    if (this.#plan!.id === "none") return "plan_ended";
    if (this.#voiceMsLeft <= 0) return "minutes_used_up";
    if (await this.#parts.usage.capReached(this.#userId)) return "cap";
    return this.#parts.voices.pick() === "down" ? "voice_down" : undefined;
  }

  // -- What was said earlier --------------------------------------------------------------------

  /** What was said is read again with every turn, so the older part becomes a summary when it has grown long (8.4). */
  #sumUpIfLong(): void {
    void (async () => {
      const said = this.#memory?.said ?? [];
      const letters = said.reduce((sum, { text }) => sum + text.length, 0);
      const { history_tokens } = (await this.#parts.settings()).conversation;
      if (letters / LETTERS_A_TOKEN > history_tokens) await this.#sumUp(said.length - KEEP_WORD_BY_WORD);
    })().catch((err: unknown) => this.#parts.log.warn({ err }, "conversation.not_summed_up"));
  }

  async #sumUp(count: number): Promise<void> {
    const memory = this.#memory;
    if (!memory || count <= 0 || this.#summing) return;
    this.#summing = true;
    try {
      const older = memory.said.slice(0, count);
      const lines = [...(memory.summary ? [`Older summary: ${memory.summary}`] : []), ...older.map(({ who, text }) => `${who === "user" ? "User" : "Assistant"}: ${text}`)];
      const { text, usage, provider } = await this.#parts.voices.write(SUMMARY_ORDER, lines.join("\n"));
      this.#write(() => this.#parts.usage.writeCost(this.#userId, undefined, "summary", provider, usage));
      if (!text.trim()) return;
      memory.summary = text.trim();
      memory.said = memory.said.filter((one) => !older.includes(one));
      this.#write(() => inTransaction(this.#parts.database, (client) => keepSummary(client, memory.conversationId, memory.summary, older)));
      // The voice still has all of it in mind. It is told anew at the next pause, and then every turn costs less.
      if (this.#voice && (!this.#turn || this.#turn.over)) this.#close();
    } finally {
      this.#summing = false;
    }
  }

  // -- The end ----------------------------------------------------------------------------------

  /** Something is going on, so nothing is put aside. */
  #rest(): void {
    clearTimeout(this.#cooling);
    this.#cooling = undefined;
    this.#moves += 1;
  }

  /** From now on it counts how long nobody says anything. */
  #touch(): void {
    this.#rest();
    const move = this.#moves;
    void this.#parts.settings().then(({ conversation }) => {
      if (move !== this.#moves || this.#ended) return;
      this.#cooling = setTimeout(() => void this.#putAside(), conversation.cooling_ms + Math.max(0, this.#playsUntil - performance.now()));
      this.#cooling.unref();
    }, () => undefined);
  }

  async #putAside(): Promise<void> {
    this.#cooling = undefined;
    if ((this.#turn && !this.#turn.over) || this.#approvals > 0) return this.#touch();
    const moves = this.#moves;
    if (this.#place) {
      this.#state("idle");
      this.#place = undefined;
    }
    this.#close();
    // A short one is worth more word by word than as a summary.
    if ((this.#memory?.said.length ?? 0) > KEEP_WORD_BY_WORD) {
      await this.#sumUp(this.#memory!.said.length).catch((err: unknown) => this.#parts.log.warn({ err }, "conversation.not_summed_up"));
    }
    await this.#writes;
    // The user may have come back meanwhile.
    if (this.#moves !== moves) return;
    await this.#leaveNews();
    if (this.#moves !== moves) return;
    this.#ended = true;
    this.#onEnd();
  }

  // -- What the app hears -----------------------------------------------------------------------

  #ready(place: Place): void {
    this.#parts.send(place.deviceId, { type: "session.ready", session_id: place.sessionId, backup_voice: this.#voice!.backup, speech_rate: OUTPUT_RATE });
    place.ready = true;
    this.#tellBackup();
  }

  /** Says once that the reserve speaks (8.7), also when it has taken over in the middle of a conversation. */
  #tellBackup(): void {
    if (!this.#voice || !this.#place?.ready) return;
    const { backup } = this.#voice;
    if (backup && !this.#toldBackup) this.#notice("backup_voice");
    this.#toldBackup = backup;
  }

  #state(state: "idle" | "listening" | "working" | "speaking", turn?: number): void {
    if (this.#place) this.#parts.send(this.#place.deviceId, { type: "state", session_id: this.#place.sessionId, ...(turn === undefined ? {} : { turn }), state });
  }

  #notice(kind: "plan_ended" | "minutes_used_up" | "voice_down" | "backup_voice" | "moved_to_phone", text: string = TEXTS[kind]): void {
    if (this.#place) this.#parts.send(this.#place.deviceId, { type: "notice", kind, text });
  }

  #caption({ place, number, after }: Turn, who: "user" | "assistant", text: string, final: boolean): void {
    if (place && place === this.#place) this.#parts.send(place.deviceId, { type: "caption", session_id: place.sessionId, turn: number, who, text: this.#shown(after ? `${after} ${text}` : text), final });
  }

  #answer(deviceId: string, text: string, { sources, suggestions }: { sources: WebSource[]; suggestions: Suggestion[] } = { sources: [], suggestions: [] }): void {
    this.#parts.send(deviceId, { type: "answer.panel", text: this.#shown(text), sources, suggestions: this.#inTheirLetters(suggestions) });
  }

  /** Roman letters need more room, and a button and what it sends have a limit (shared/protocol). */
  #inTheirLetters(all: Suggestion[]): Suggestion[] { return all.map(({ label, say }) => ({ label: cut(this.#shown(label), 60), say: cut(this.#shown(say), 500) })); }

  /** The voices read Hindi in its own script. Whoever reads it sees the letters that they have chosen (7.3). */
  #shown(text: string): string { return this.#mine?.hindi_script === "devanagari" ? text : romanise(text); }

  /** One after another, and none of it holds up the conversation. */
  #write(work: () => Promise<unknown>): void {
    this.#writes = this.#writes.then(work).catch((err: unknown) => this.#parts.log.error({ err }, "conversation.not_written"));
  }
}

/** What about the PC is worth a word in a greeting (7.4). */
const FULL_DISK = 90;
const LOW_BATTERY = 20;
const attention = (status: PcStatus | undefined): string => {
  const { disk_percent: disk, battery } = status ?? {};
  return [
    ...(disk !== undefined && disk >= FULL_DISK ? [`The system drive of the PC is ${Math.round(disk)} percent full.`] : []),
    ...(battery && !battery.charging && battery.percent <= LOW_BATTERY ? [`The battery of the PC is at ${Math.round(battery.percent)} percent, and it is not charging.`] : []),
  ].join(" ");
};
