import { setImmediate as soon, setTimeout as sleep } from "node:timers/promises";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import { Emitter } from "../../src/voice/emitter.ts";
import { heardPart, type Spoken } from "../../src/voice/heard.ts";
import { type ErrorKind, INPUT_RATE, noUsage, OUTPUT_RATE, type ProviderUsage, type Said, SPEAKS_ON_MS, VoiceFailure, type VoiceProvider, type VoiceSession, type VoiceSessionEvents, type VoiceSessionOptions } from "../../src/voice/provider.ts";

/**
 * Plays a voice model in tests (spec 18.2). It understands nothing. It goes through a script, and keeps to the rules of
 * `provider.ts` as exactly as the real chain does:
 *
 *     const voice = createMockVoice({ turns: [
 *       [{ heard: "What time is it?" }, { say: "One moment, sir.", ready: true }, { wait: 20 }, { say: "It is four." }],
 *       [{ say: "Good afternoon, sir." }], // typed text or a prompt: nothing is heard
 *       { sofar: ["Open"], steps: [{ heard: "Open Chrome" }, { call: "app_open", args: { name: "Chrome" } }, { say: "It is open." }] },
 *       [{ heard: "Hello?" }, { fail: "outage" }],
 *     ] });
 *
 * What it was asked stands in `voice.sessions`. What it was asked wrongly stands in `voice.problems`, and a good test ends with
 * none. `cancelReply` tells its events before it returns, and everything else comes a moment later, as in the real chain.
 */

/** One thing that happens in a turn. They happen in order. */
export type Step =
  /** Time passes. */
  | { wait: number }
  /** The words of the user, once in a spoken turn. */
  | { heard: string }
  /** A sentence of the reply. Its sound is a tone that lasts `msOf(say)`, or `ms`, or it is `sound`. `ready` for words that were spoken beforehand. */
  | { say: string; ready?: true; ms?: number; sound?: Uint8Array }
  /** An action. Several in a row go out together, and what follows waits for all their results. */
  | { call: string; args?: Record<string, unknown>; id?: string; unreadable?: true }
  /** Something was paid for. `late` comes after the end of the turn. What an interruption cuts off is told at once, as an estimate. */
  | { usage: ProviderUsage; late?: true }
  /** Ends the turn. After a fatal failure, every later turn fails in the same way. */
  | { fail: ErrorKind; code?: string; fatal?: boolean }
  /** The turn goes on when this has returned. So a test can hold it as long as it likes: `() => released`. */
  | (() => unknown);

export interface Turn {
  /** What has been understood at each pause. It is told if the user speaks on after the pause. */
  sofar?: string[];
  steps: Step[];
}

/** What a turn was asked with. */
export interface Asked {
  how: "spoken" | "typed" | "prompt";
  /** What was typed, or the instruction. Empty for speech. */
  text: string;
  /** The reply is to be heard, and not only read. */
  spoken: boolean;
  /** How much sound the user has sent for it, and how much of that was marked as quiet. */
  ms: number;
  quietMs: number;
}

export interface Script {
  /** "mock" if it is missing. */
  id?: string;
  /** The turns, one after another, through all conversations. Or a function that answers what was asked. */
  turns?: (Turn | Step[])[] | ((asked: Asked) => Step[]);
  /** Runs before a conversation is ready. It can take its time, or throw a `VoiceFailure`. */
  connect?: (options: VoiceSessionOptions) => unknown;
  /** The same for the health check. */
  check?: () => unknown;
  /** Answers `write`, or throws a `VoiceFailure`. */
  write?: (instructions: string, text: string) => string | Promise<string>;
  /** The longest piece of sound, in milliseconds. 100 if it is missing. */
  pieceMs?: number;
}

export interface MockVoice extends VoiceProvider {
  /** Every conversation, the newest last. */
  readonly sessions: MockSession[];
  readonly problems: string[];
  readonly checks: number;
  readonly writes: { instructions: string; text: string }[];
}

/** How long a sentence sounds: 20 ms for each letter. */
export const msOf = (text: string): number => text.length * 20;

/** A quiet tone. */
export const toneOf = (ms: number): Uint8Array => {
  const samples = Int16Array.from({ length: Math.round((ms * OUTPUT_RATE) / 1000) }, (_, i) => Math.round(1000 * Math.sin((2 * Math.PI * 220 * i) / OUTPUT_RATE)));
  return new Uint8Array(samples.buffer);
};

/** What a paid request may have used. */
export const usageOf = (model: string, more: Partial<ProviderUsage> = {}): ProviderUsage => ({ ...noUsage(model), ...more });

export const createMockVoice = (script: Script = {}): MockVoice => {
  const sessions: MockSession[] = [];
  const problems: string[] = [];
  const writes: { instructions: string; text: string }[] = [];
  const left = Array.isArray(script.turns) ? script.turns.map((turn) => (Array.isArray(turn) ? { steps: turn } : turn)) : [];
  let checks = 0;
  return {
    id: script.id ?? "mock",
    sessions, problems, writes,
    get checks() { return checks; },
    async connect(options) {
      await soon();
      await script.connect?.(options);
      const session = new MockSession(options, { left, problems, answer: typeof script.turns === "function" ? script.turns : undefined, pieceMs: script.pieceMs ?? 100 });
      sessions.push(session);
      return session;
    },
    async check(signal) {
      checks += 1;
      await within(signal, script.check);
    },
    async write(instructions, text, signal) {
      writes.push({ instructions, text });
      const answer = (await within(signal, () => script.write?.(instructions, text))) ?? "A short summary.";
      return { text: answer, usage: { ...noUsage("mock"), input: { ...noUsage("mock").input, text: Math.ceil((instructions.length + text.length) / 4) }, output: { text: Math.ceil(answer.length / 4), audio: 0 } } };
    },
  };
};

/** Gives up when the caller does, with the failure that the interface promises. */
const within = async <T>(signal: AbortSignal, work: (() => T | Promise<T>) | undefined): Promise<T | undefined> => {
  await soon();
  const late = new Promise<never>((_, reject) => {
    const stop = (): void => reject(new VoiceFailure("timeout", "no_answer"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  return Promise.race([work?.(), late]);
};

interface Parts {
  left: Turn[];
  problems: string[];
  answer: ((asked: Asked) => Step[]) | undefined;
  pieceMs: number;
}

interface Running {
  asked: Asked;
  over: boolean;
  stop: AbortController;
  sentences: Spoken[];
  /** What the conversation holds of the reply. */
  reply: Said;
  /** How much of it the user has listened to. It never grows again. */
  heardMs: number;
  /** The words of the user are known. */
  understood: boolean;
  /** Paid for, and not told yet. */
  owed: ProviderUsage[];
  /** Actions whose results are still to come. `goOn` is called when the last one is in. */
  waiting: Set<string>;
  goOn: () => void;
  soundSince: number | undefined;
}

/** The app takes a pause this long for a sign that the user may have finished. */
const PAUSE_MS = 160;
const nothing = { ms: 0, quietMs: 0, inARow: 0, begun: false };

export class MockSession extends Emitter implements VoiceSession {
  readonly options: VoiceSessionOptions;
  /** Every turn that was asked for. */
  readonly asked: Asked[] = [];
  readonly results: { callId: string; result: ActionResult; say?: string }[] = [];
  /** The calls that the words of a turn have stopped. */
  readonly stops: string[] = [];
  /** What `cancelReply` was told each time. */
  readonly cancelled: number[] = [];
  /** What `updateContext` has added. */
  readonly context: string[] = [];
  closed = false;
  readonly #parts: Parts;
  readonly #said: Said[] = [];
  readonly #calls = new Set<string>();
  /** Those of them whose result can still change. */
  readonly #open = new Set<string>();
  #sound = { ...nothing };
  /** The sound of a turn that was stopped before it was understood, and when. */
  #before: { ms: number; quietMs: number; at: number } | undefined;
  /** What was understood at the last pause. */
  #sofar: string | undefined;
  /** The last turn, also when it is over: its sound can still be playing. */
  #turn: Running | undefined;
  #dead: VoiceFailure | undefined;

  constructor(options: VoiceSessionOptions, parts: Parts) {
    super();
    this.options = options;
    this.#parts = parts;
    if (!options.instructions.trim()) this.#wrong("a conversation needs instructions");
    if (!options.voice) this.#wrong("a conversation needs a voice");
  }

  /** The conversation as it stands now, cut back to what the user has heard. */
  get said(): Said[] { return [...this.options.history, ...this.#said.filter(({ text }) => text)]; }

  sendAudio(sound: Uint8Array, quiet: boolean): void {
    if (this.closed) return;
    if (sound.length === 0 || sound.length % 2 !== 0) return this.#wrong("a piece of sound must hold whole samples of 16 bits");
    if (this.#sound.ms === 0) this.#goOn();
    const ms = (sound.length / 2 / INPUT_RATE) * 1000;
    const { inARow, begun } = this.#sound;
    this.#sound = { ms: this.#sound.ms + ms, quietMs: this.#sound.quietMs + (quiet ? ms : 0), inARow: quiet ? inARow + ms : 0, begun: begun || !quiet };
    if (!quiet && this.#sofar !== undefined) {
      this.emit("user-transcript", this.#sofar, false);
      this.#sofar = undefined;
    } else if (begun && inARow < PAUSE_MS && this.#sound.inARow >= PAUSE_MS) this.#sofar = this.#parts.left[0]?.sofar?.shift();
  }

  commitUserTurn(): void {
    // An end that is sent twice belongs to the reply that is running.
    if (this.closed || (this.#sound.ms === 0 && this.#turn?.over === false)) return;
    this.#stopRunning();
    this.#goOn();
    const { ms, quietMs } = this.#sound;
    this.#sound = { ...nothing };
    this.#sofar = undefined;
    this.#start({ how: "spoken", text: "", spoken: true, ms, quietMs });
  }

  sendText(text: string, spoken: boolean): void {
    if (this.closed) return;
    if (!text.trim()) return this.#wrong("a typed text must hold words");
    this.#stopRunning();
    this.#said.push({ who: "user", text });
    this.#start({ how: "typed", text, spoken, ms: 0, quietMs: 0 });
  }

  prompt(instruction: string, spoken: boolean): void {
    if (this.closed) return;
    if (!instruction.trim()) return this.#wrong("an instruction must hold words");
    this.#stopRunning();
    this.#start({ how: "prompt", text: instruction, spoken, ms: 0, quietMs: 0 });
  }

  stopped(callId: string, result: ActionResult): void {
    this.stops.push(callId);
    // A session that has begun after the call does not know it.
    if (this.#open.has(callId)) this.sendToolResult(callId, result);
  }

  sendToolResult(callId: string, result: ActionResult, say?: string): void {
    // What the user has to approve, what takes long and what counts down can end in another way later.
    if (!this.#calls.has(callId)) return this.#wrong("a result belongs to no action that is still open");
    if (result.data["approval"] === true || result.data["still_going_on"] === true || typeof result.data["countdown_seconds"] === "number") this.#open.add(callId);
    if (!this.#open.has(callId)) this.#calls.delete(callId);
    this.results.push({ callId, result, ...(say === undefined ? {} : { say }) });
    const turn = this.#turn;
    if (turn?.waiting.delete(callId) && turn.waiting.size === 0) turn.goOn();
  }

  cancelReply(heardMs: number): void {
    if (this.closed) return;
    if (!(heardMs >= 0) || !Number.isFinite(heardMs)) return this.#wrong("cancelReply needs the milliseconds that were heard");
    this.cancelled.push(heardMs);
    const turn = this.#turn;
    if (turn?.over === false) this.#end(turn, heardMs);
    // The reply had ended, and its sound was still being played. Only the shorter text is told.
    else if (turn && this.#keepHeard(turn, heardMs)) this.emit("assistant-transcript", turn.reply.text, true);
  }

  happened(what: string): void { this.#said.push({ who: "assistant", text: what }); }

  updateContext(text: string): void { this.context.push(text); }

  async close(): Promise<void> {
    this.closed = true;
    if (this.#turn?.over === false) this.#end(this.#turn, 0);
    await soon();
  }

  /** After the end, only what was still running is told, because it has to be paid for. */
  protected override emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    if (!this.closed || event === "usage") super.emit(event, ...args);
  }

  #wrong(what: string): void { this.#parts.problems.push(what); }

  /** The user went on speaking before the first part was understood. Both parts are one turn. */
  #goOn(): void {
    const before = this.#before;
    this.#before = undefined;
    if (before && performance.now() - before.at <= SPEAKS_ON_MS) this.#sound = { ...this.#sound, ms: this.#sound.ms + before.ms, quietMs: this.#sound.quietMs + before.quietMs, begun: true };
  }

  /** Something new began without `cancelReply`, so what was heard is worked out from the clock. */
  #stopRunning(): void {
    const turn = this.#turn;
    if (turn?.over === false) this.#end(turn, turn.soundSince === undefined ? 0 : performance.now() - turn.soundSince);
  }

  #start(asked: Asked): void {
    this.asked.push(asked);
    const turn: Running = {
      asked, over: false, stop: new AbortController(), sentences: [], reply: { who: "assistant", text: "" }, heardMs: Infinity, understood: asked.how !== "spoken",
      owed: [], waiting: new Set(), goOn: () => {}, soundSince: undefined,
    };
    this.#turn = turn;
    void this.#run(turn, this.#dead ? [() => { throw this.#dead; }] : this.#stepsFor(asked));
  }

  #stepsFor(asked: Asked): Step[] {
    // Less than a tenth of a second is a key that was only tapped.
    if (asked.how === "spoken" && asked.ms < 100) return [{ fail: "nothing_heard", code: "nothing_heard" }];
    const { answer, left } = this.#parts;
    const steps = answer ? answer(asked) : left.shift()?.steps;
    if (!steps) this.#wrong(`the script has no answer to turn ${this.asked.length} (${asked.how})`);
    return steps ?? [{ fail: "other", code: "no_script" }];
  }

  async #run(turn: Running, steps: Step[]): Promise<void> {
    const { signal } = turn.stop;
    try {
      await soon(undefined, { signal });
      turn.owed = steps.flatMap((step) => ("usage" in step ? [step.usage] : []));
      for (const step of steps) {
        if (!("call" in step)) await this.#results(turn);
        await this.#play(turn, step);
        signal.throwIfAborted();
      }
      await this.#results(turn);
      if (!turn.understood) this.#wrong("the script of a spoken turn has no { heard }");
      this.#end(turn);
      for (const step of steps) if ("usage" in step && step.late) this.emit("usage", step.usage);
    } catch (error) {
      if (turn.over) return;
      if (!(error instanceof VoiceFailure)) this.#wrong(`a step of the script has failed: ${String(error)}`);
      this.#end(turn, Infinity, error instanceof VoiceFailure ? error : new VoiceFailure("other", "script"));
    }
  }

  async #play(turn: Running, step: Step): Promise<void> {
    if (typeof step === "function") return void (await Promise.race([step(), new Promise((_, stop) => turn.stop.signal.addEventListener("abort", stop, { once: true }))]));
    if ("wait" in step) return sleep(step.wait, undefined, { signal: turn.stop.signal });
    if ("heard" in step) {
      if (turn.understood) this.#wrong("the words of the user come once, and only in a spoken turn");
      turn.understood = true;
      this.#said.push({ who: "user", text: step.heard });
      this.emit("user-transcript", step.heard, true);
    } else if ("say" in step) this.#say(turn, step.say, step.ready ?? false, step.sound ?? toneOf(step.ms ?? msOf(step.say)));
    else if ("call" in step) {
      const callId = step.id ?? `call_${this.asked.length}_${turn.waiting.size + 1}_${step.call}`;
      this.#calls.add(callId);
      turn.waiting.add(callId);
      this.emit("tool-call", { callId, name: step.call, arguments: step.unreadable ? {} : (step.args ?? {}), ...(step.unreadable ? { unreadable: true } : {}) });
    } else if ("usage" in step) {
      if (step.late) return;
      turn.owed = turn.owed.filter((usage) => usage !== step.usage);
      this.emit("usage", step.usage);
    } else {
      const failure = new VoiceFailure(step.fail, step.code ?? step.fail, step.fatal);
      if (failure.fatal) this.#dead = failure;
      throw failure;
    }
  }

  #say(turn: Running, text: string, ready: boolean, sound: Uint8Array): void {
    if (turn.sentences.length === 0) this.#said.push(turn.reply);
    const sentence: Spoken = { text, ms: 0, complete: false };
    turn.sentences.push(sentence);
    turn.reply.text = turn.sentences.map((s) => s.text).join(" ");
    this.emit("assistant-transcript", turn.reply.text, false);
    if (turn.asked.spoken) {
      const size = Math.round((this.#parts.pieceMs * OUTPUT_RATE) / 1000) * 2;
      for (let at = 0; at < sound.length && !turn.over; at += size) {
        const piece = sound.slice(at, at + size);
        turn.soundSince ??= performance.now();
        sentence.ms += piece.length / 2 / (OUTPUT_RATE / 1000);
        this.emit("audio", piece, ready);
      }
    }
    // Somebody may have stopped it while its sound was being handed on.
    sentence.complete = !turn.over;
  }

  async #results(turn: Running): Promise<void> {
    if (turn.waiting.size === 0) return;
    await new Promise<void>((resolve, reject) => {
      turn.goOn = resolve;
      turn.stop.signal.addEventListener("abort", reject, { once: true });
    });
  }

  /** Ends the turn once, whatever the reason. */
  #end(turn: Running, heardMs = Infinity, failure?: VoiceFailure): void {
    turn.over = true;
    turn.stop.abort();
    if (heardMs !== Infinity || failure) for (const usage of turn.owed.splice(0)) this.emit("usage", { ...usage, estimated: true });
    if (!turn.understood && !failure && turn.asked.how === "spoken") this.#before = { ms: turn.asked.ms, quietMs: turn.asked.quietMs, at: performance.now() };
    this.#keepHeard(turn, heardMs);
    if (turn.sentences.length > 0) this.emit("assistant-transcript", turn.reply.text, true);
    if (failure) this.emit("error", { kind: failure.kind, code: failure.code, fatal: failure.fatal });
    this.emit("turn-end");
  }

  /** Cuts the reply back, and says whether that has made it shorter. What was only shown has been read, so it stays whole. */
  #keepHeard(turn: Running, heardMs: number): boolean {
    const before = turn.reply.text;
    turn.heardMs = Math.min(turn.heardMs, heardMs);
    let left = turn.heardMs;
    const heard: string[] = [];
    for (const sentence of turn.sentences) {
      heard.push(turn.asked.spoken ? heardPart(sentence, left) : sentence.text);
      left -= sentence.ms;
    }
    turn.reply.text = heard.filter(Boolean).join(" ");
    return turn.reply.text !== before;
  }
}
