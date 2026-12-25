/**
 * The measuring half of the voice lab. It talks to the relay, plays a recording into it at real
 * speed or passes on live microphone audio, and times what comes back. The page and the command
 * line both use it, so both measure in the same way.
 *
 * Every time is taken on this machine's own clock:
 *   last sound   the user really stopped speaking
 *   end          the app decided so and told the model (last sound + the silence wait)
 *   first sound  the first moment of the reply that can be heard. A reply can begin with silence
 */
import { FRAME_MS, INPUT_FORMAT, OUTPUT_FORMAT } from "../contract.ts";
import type {
  ClientMessage, MadeCall, OpenMessage, ProviderError, ProviderUsage, RelayMessage, TurnDetection, TurnRecord,
} from "../contract.ts";
import { toBytes, toSamples } from "../audio/pcm.ts";
import { VoiceStart } from "../audio/speech.ts";

/** The part of a WebSocket that both browsers and the `ws` package offer. */
export interface SocketLike {
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(): void;
  onopen: ((event: never) => void) | null;
  onmessage: ((event: never) => void) | null;
  onclose: ((event: never) => void) | null;
  onerror: ((event: never) => void) | null;
}

export type DriverEvent = RelayMessage | { type: "audio"; bytes: Uint8Array };

export interface DriverOptions {
  openSocket: () => SocketLike;
  /** Called for everything the relay sends, and with `closed` when the line drops without a word from it. */
  onEvent?: (event: DriverEvent) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface Clip {
  /** 16 kHz mono. */
  samples: Int16Array;
  speech_start_ms: number;
  speech_end_ms: number;
}

export interface SpeakInput {
  test_id: string;
  attempt: number;
  clip: Clip;
  /** `hands-free` waits for silence before ending the turn; `push-to-talk` ends at the last sound. */
  mode: "hands-free" | "push-to-talk";
  silence_ms: number;
  turns: TurnDetection;
  /** Give up when nothing has come from the model for this long. */
  timeout_ms?: number;
  /** Talk over the reply after hearing this much of it, to time how fast it stops. */
  interrupt_after_ms?: number;
}

/** Speech reaches the server from this long before it starts (spec 8.3). */
const LEAD_MS = 300;
/** With the model's own turn detection: how long to keep sending silence before giving up. */
const TAIL_LIMIT_MS = 8_000;
const FRAME_SAMPLES = (INPUT_FORMAT.sampleRate * FRAME_MS) / 1000;
const GIVE_UP_MS = 45_000;
/** The way to the relay is gone, which says nothing about the model. */
export const LINE_LOST = "The connection to the lab server was lost.";

interface Turn {
  test_id: string;
  attempt: number;
  frames: number;
  lastSoundAt: number | null;
  /** Stays null when the model decides, because it does not say when it did. */
  endAt: number | null;
  /** The first piece of the reply has arrived. */
  firstAudioAt: number | null;
  /** When its first moment that can be heard is played. */
  reply: FirstMoment;
  /** The same for the answer itself, when ready-made words come first. */
  answer: FirstMoment | null;
  /** The next piece of sound is such words. */
  readyMade: boolean;
  /** When everything that has arrived will have been played. */
  playedAt: number;
  audioBytes: number;
  interruptAt: number | null;
  stoppedAt: number | null;
  heard: string;
  said: string[];
  saying: string;
  calls: MadeCall[];
  callTimes: number[];
  usage: ProviderUsage[];
  cost_usd: number;
  errors: ProviderError[];
  finish: (() => void) | null;
  done: boolean;
}

/** Looks for the first moment of a voice that can be heard. */
class FirstMoment {
  at: number | null = null;
  readonly #start = new VoiceStart(OUTPUT_FORMAT.sampleRate);
  /** The pieces that have arrived without it: which sample each begins with, and when that is played. */
  readonly #quiet: { from: number; at: number }[] = [];
  #samples = 0;

  /** `at` is when the piece begins to play. */
  hear(bytes: Uint8Array, at: number): void {
    if (this.at !== null) return;
    this.#quiet.push({ from: this.#samples, at });
    this.#samples += bytes.byteLength / 2;
    const start = this.#start.hear(toSamples(bytes));
    if (start === null) return;
    // The voice can begin just before the end of an earlier piece.
    const piece = this.#quiet.findLast((p) => p.from <= start)!;
    this.at = piece.at + secondsOfAudio((start - piece.from) * 2) * 1000;
  }
}

export class LabDriver {
  readonly #options: DriverOptions;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  #socket: SocketLike | null = null;
  #turn: Turn | null = null;
  /** The turn that ended last. What still comes in before the next one belongs to it. */
  #last: TurnRecord | null = null;
  /** By the id of the call, because two calls of one action can get their results in any order. */
  readonly #calls = new Map<string, MadeCall>();
  /** When the user will have heard everything that has arrived, or the last message if that was later. */
  #quietAt = 0;
  #ready: ((message: Extract<RelayMessage, { type: "ready" }>) => void) | null = null;
  #refuse: ((error: Error) => void) | null = null;
  #connectMs: number | null = null;
  #reportConnect = false;
  #closed = false;

  constructor(options: DriverOptions) {
    this.#options = options;
    this.#now = options.now ?? ((): number => performance.now());
    this.#sleep = options.sleep ?? ((ms): Promise<void> => new Promise((r) => setTimeout(r, ms)));
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** How long the sound that has arrived would still take to play. */
  get playingMs(): number {
    return Math.max(0, this.#quietAt - this.#now());
  }

  /** Connects and waits until the model is ready. */
  async open(message: Omit<OpenMessage, "type">, timeoutMs = 20_000): Promise<Extract<RelayMessage, { type: "ready" }>> {
    const socket = this.#options.openSocket();
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    const ready = new Promise<Extract<RelayMessage, { type: "ready" }>>((resolve, reject) => {
      this.#ready = resolve;
      this.#refuse = reject;
    });
    socket.onopen = (): void => this.#send({ type: "open", ...message });
    socket.onmessage = (event: { data: unknown }): void => this.#receive(event.data);
    socket.onerror = (): void => this.#refuse?.(new Error("The lab server could not be reached. Check that the connection to it is open."));
    socket.onclose = (): void => {
      if (this.#closed) return;
      // The relay says why before it closes. Without a word from it, the line has dropped.
      this.#over(LINE_LOST);
      this.#options.onEvent?.({ type: "closed", reason: LINE_LOST });
    };
    const timer = setTimeout(() => this.#refuse?.(new Error("The model was not ready in time.")), timeoutMs);
    try {
      const reply = await ready;
      this.#connectMs = reply.connect_ms;
      this.#reportConnect = true;
      return reply;
    } catch (error) {
      this.close();
      throw error;
    } finally {
      clearTimeout(timer);
      this.#ready = null;
      this.#refuse = null;
    }
  }

  close(): void {
    try {
      this.#send({ type: "close" });
    } catch {
      // The socket is not open yet.
    }
    this.#over();
    this.#socket?.close();
  }

  // -- One turn, step by step. Live talk uses these directly. --------------------------------

  /** The user starts speaking. */
  startTurn(test_id: string, attempt = 1): void {
    this.#last = null;
    this.#turn = {
      test_id, attempt, frames: 0, lastSoundAt: null, endAt: null, firstAudioAt: null, reply: new FirstMoment(), answer: null, readyMade: false,
      playedAt: 0, audioBytes: 0, interruptAt: null, stoppedAt: null,
      heard: "", said: [], saying: "", calls: [], callTimes: [], usage: [], cost_usd: 0, errors: [], finish: null, done: false,
    };
    this.#send({ type: "speech.start", test_id });
  }

  /** Microphone audio, 16 kHz mono. */
  pushAudio(samples: Int16Array): void {
    if (!this.#turn) throw new Error("startTurn comes first.");
    this.#turn.frames += samples.length;
    this.#socket?.send(toBytes(samples));
  }

  /** The user has stopped. `lastSoundAt` is on the clock given as `now`. */
  endTurn(lastSoundAt: number, turns: TurnDetection = "client"): void {
    const turn = this.#turn;
    if (!turn) return;
    turn.lastSoundAt = lastSoundAt;
    if (turns === "provider") return;
    turn.endAt = this.#now();
    this.#send({ type: "speech.end" });
  }

  sendText(test_id: string, text: string): void {
    this.startTurn(test_id);
    const now = this.#now();
    this.#turn!.lastSoundAt = now;
    this.#turn!.endAt = now;
    this.#send({ type: "text", text });
  }

  /** The user talks over the assistant, who has fallen silent here. */
  interrupt(heardMs: number): void {
    this.#quietAt = this.#now();
    if (this.#turn) this.#turn.interruptAt = this.#quietAt;
    this.#send({ type: "interrupt", heard_ms: Math.round(heardMs) });
  }

  /**
   * Waits until the assistant has finished the current turn, then returns what happened. Some models
   * send a long reply at once and end the turn when it should have been heard. So it gives up only
   * when the reply would be over and nothing more has come for this long.
   */
  async finishTurn(timeoutMs = GIVE_UP_MS): Promise<TurnRecord> {
    const turn = this.#turn;
    if (!turn) throw new Error("No turn is running.");
    this.#quietAt = Math.max(this.#quietAt, this.#now());
    const left = (): number => this.#quietAt + timeoutMs - this.#now();
    while (!turn.done && left() > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left());
        turn.finish = (): void => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    return this.takeTurn();
  }

  /** Returns the current turn as it stands. One that the model has not finished counts as an error. */
  takeTurn(): TurnRecord {
    const turn = this.#turn;
    if (!turn) throw new Error("No turn is running.");
    if (!turn.done) turn.errors.push({ kind: "timeout", code: "turn_timeout", message: "The model did not finish this turn in time. Try it again.", fatal: false });
    this.#turn = null;
    return (this.#last = this.#record(turn));
  }

  // -- A whole recorded command ---------------------------------------------------------------

  /** Plays a recording into the model at real speed and returns the finished turn. */
  async speak(input: SpeakInput): Promise<TurnRecord> {
    const { clip, silence_ms, turns } = input;
    const from = Math.max(0, clip.speech_start_ms - LEAD_MS);
    this.startTurn(input.test_id, input.attempt);
    const turn = this.#turn!;
    const startedAt = this.#now();
    const lastSoundAt = startedAt + (clip.speech_end_ms - from);
    const wait = input.mode === "push-to-talk" ? 0 : silence_ms;
    const endAt = lastSoundAt + wait;

    // A real microphone hands over a frame once its 20 ms have passed. The schedule is absolute,
    // so a late timer sends what is due and never slows the speech down.
    let frame = 0;
    const sendDue = (until: number): void => {
      while (startedAt + (frame + 1) * FRAME_MS <= until) {
        const at = Math.round(((from + frame * FRAME_MS) * INPUT_FORMAT.sampleRate) / 1000);
        const part = new Int16Array(FRAME_SAMPLES);
        part.set(clip.samples.subarray(at, at + FRAME_SAMPLES));
        this.pushAudio(part);
        frame++;
      }
    };
    const answered = (): boolean => turn.firstAudioAt !== null || turn.calls.length > 0 || turn.done;
    const limit = turns === "client" ? endAt : lastSoundAt + TAIL_LIMIT_MS;
    turn.lastSoundAt = lastSoundAt;
    while (this.#now() < limit && !this.#closed) {
      sendDue(this.#now());
      // The model that decides for itself needs to hear silence until it answers.
      if (turns === "provider" && this.#now() > lastSoundAt && answered()) break;
      const next = Math.min(limit, startedAt + (frame + 1) * FRAME_MS);
      await this.#sleep(Math.max(1, next - this.#now()));
    }
    if (turns === "client" && !this.#closed) {
      sendDue(endAt);
      this.endTurn(lastSoundAt, turns);
    }
    // It took a pause for the end. The time to its answer would then be below zero.
    if (Math.min(turn.firstAudioAt ?? Infinity, turn.callTimes[0] ?? Infinity) < lastSoundAt) {
      turn.errors.push({ kind: "other", code: "answered_early", message: "The model answered before the sentence was over.", fatal: false });
    }

    if (input.interrupt_after_ms !== undefined) await this.#talkOver(turn, input.interrupt_after_ms);
    return this.finishTurn(input.timeout_ms);
  }

  async #talkOver(turn: Turn, afterMs: number): Promise<void> {
    while (turn.firstAudioAt === null && !turn.done) await this.#sleep(5);
    if (turn.firstAudioAt !== null) await this.#sleep(Math.max(0, turn.firstAudioAt + afterMs - this.#now()));
    // A short reply can be complete by now, and then there is nothing left to talk over.
    if (!turn.done) this.interrupt(afterMs);
  }

  // -- Messages from the relay ----------------------------------------------------------------

  #send(message: ClientMessage): void {
    if (!this.#closed) this.#socket?.send(JSON.stringify(message));
  }

  #receive(data: unknown): void {
    const at = this.#now();
    const turn = this.#turn;
    this.#quietAt = Math.max(this.#quietAt, at);
    if (typeof data !== "string") {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data as Uint8Array);
      this.#quietAt += secondsOfAudio(bytes.byteLength) * 1000;
      if (turn) {
        turn.firstAudioAt ??= at;
        const from = Math.max(turn.playedAt, at);
        turn.playedAt = from + secondsOfAudio(bytes.byteLength) * 1000;
        turn.reply.hear(bytes, from);
        if (!turn.readyMade) {
          turn.answer?.hear(bytes, from);
          // Ready-made words cost nothing, so they must not make a voice minute look cheaper.
          turn.audioBytes += bytes.byteLength;
        }
        turn.readyMade = false;
      }
      this.#options.onEvent?.({ type: "audio", bytes });
      return;
    }
    const message = JSON.parse(data) as RelayMessage;
    const owner = turn ?? this.#last;
    switch (message.type) {
      case "ready":
        this.#ready?.(message);
        break;
      case "caption":
        if (message.who === "user") {
          if (owner) owner.heard = message.text;
        } else if (turn && message.final) {
          turn.said.push(message.text);
          turn.saying = "";
        } else if (turn) turn.saying = message.text;
        break;
      case "first.words":
        if (turn) {
          turn.answer = new FirstMoment();
          turn.readyMade = true;
        }
        break;
      case "tool.call": {
        const call: MadeCall = { action: message.action, args: message.args, at_ms: 0, result_code: "" };
        this.#calls.set(message.call_id, call);
        turn?.calls.push(call);
        turn?.callTimes.push(at);
        break;
      }
      case "tool.result": {
        const call = this.#calls.get(message.call_id);
        if (call) call.result_code = message.result.code;
        break;
      }
      case "usage":
        owner?.usage.push(message.usage);
        if (owner) owner.cost_usd += message.cost_usd;
        break;
      case "turn.end":
        this.#finish(turn);
        break;
      case "error":
        // One that comes late belongs to the turn before. The end of a session does not.
        (message.error.fatal ? turn : owner)?.errors.push(message.error);
        if (message.error.fatal) {
          this.#refuse?.(new Error(message.error.message));
          this.#finish(turn);
        }
        break;
      case "closed":
        this.#over(message.reason);
        break;
      case "interrupted":
        // Without a sound yet, the model had nothing to stop.
        if (turn && turn.interruptAt !== null && turn.firstAudioAt !== null) turn.stoppedAt ??= at;
        break;
    }
    this.#options.onEvent?.(message);
  }

  #finish(turn: Turn | null): void {
    if (!turn) return;
    turn.done = true;
    turn.finish?.();
  }

  /** The session has ended. `reason` is given when nobody here asked for it. */
  #over(reason?: string): void {
    if (this.#closed) return;
    this.#closed = true;
    const turn = this.#turn;
    if (reason !== undefined && turn && !turn.done) turn.errors.push({ kind: "network", code: "closed", message: reason, fatal: true });
    this.#refuse?.(new Error(reason ?? "The connection was closed."));
    this.#finish(turn);
  }

  #record(turn: Turn): TurnRecord {
    const since = (at: number | null, from: number | null): number | null =>
      at === null || from === null ? null : Math.round(at - from);
    const firstCall = turn.callTimes[0] ?? null;
    if (turn.saying) turn.said.push(turn.saying);
    turn.calls.forEach((call, i) => (call.at_ms = since(turn.callTimes[i] ?? null, turn.lastSoundAt) ?? 0));
    const record: TurnRecord = {
      test_id: turn.test_id,
      attempt: turn.attempt,
      heard: turn.heard,
      said: turn.said.join(" ").trim(),
      calls: turn.calls,
      timings: {
        silence_wait_ms: since(turn.endAt, turn.lastSoundAt),
        reply_ms: since(turn.reply.at, turn.lastSoundAt),
        reply_after_end_ms: since(turn.reply.at, turn.endAt),
        ...(turn.answer ? { answer_ms: since(turn.answer.at, turn.lastSoundAt) } : {}),
        tool_call_ms: since(firstCall, turn.lastSoundAt),
        tool_call_after_end_ms: since(firstCall, turn.endAt),
        model_stop_ms: since(turn.stoppedAt, turn.interruptAt),
        // Only whoever plays the sound knows this.
        playback_stop_ms: null,
      },
      user_seconds: turn.frames / INPUT_FORMAT.sampleRate,
      assistant_seconds: secondsOfAudio(turn.audioBytes),
      usage: turn.usage,
      cost_usd: turn.cost_usd,
      connect_ms: this.#reportConnect ? this.#connectMs : null,
      errors: turn.errors,
      verdict: null,
    };
    this.#reportConnect = false;
    return record;
  }
}

const secondsOfAudio = (bytes: number): number => bytes / 2 / OUTPUT_FORMAT.sampleRate;
