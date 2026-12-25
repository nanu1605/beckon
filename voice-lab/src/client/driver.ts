/**
 * The measuring half of the voice lab. It talks to the relay, plays a recording into it at real
 * speed or passes on live microphone audio, and times what comes back. The page and the command
 * line both use it, so both measure in the same way.
 *
 * Every time is taken on this machine's own clock:
 *   last sound   the user really stopped speaking
 *   end          the app decided so and told the model (last sound + the silence wait)
 *   first audio  the first piece of the assistant's voice arrived here
 */
import { FRAME_MS, INPUT_FORMAT, OUTPUT_FORMAT } from "../contract.ts";
import type {
  ClientMessage, MadeCall, OpenMessage, ProviderError, ProviderUsage, RelayMessage, TurnDetection, TurnRecord,
} from "../contract.ts";
import { toBytes } from "../audio/pcm.ts";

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
  /** Called for everything the relay sends, so that a page can show and play it. */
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
  /** Give up when the turn has not finished this long after the last sound. */
  timeout_ms?: number;
  /** Talk over the reply after hearing this much of it, to time how fast it stops. */
  interrupt_after_ms?: number;
}

/** Speech reaches the server from this long before it starts (spec 8.3). */
const LEAD_MS = 300;
/** With the model's own turn detection: how long to keep sending silence before giving up. */
const TAIL_LIMIT_MS = 8_000;
const FRAME_SAMPLES = (INPUT_FORMAT.sampleRate * FRAME_MS) / 1000;

interface Turn {
  test_id: string;
  attempt: number;
  frames: number;
  lastSoundAt: number | null;
  endAt: number | null;
  firstAudioAt: number | null;
  lastAudioAt: number | null;
  audioBytes: number;
  interruptAt: number | null;
  silentAt: number | null;
  heard: string;
  said: string[];
  saying: string;
  calls: MadeCall[];
  callTimes: number[];
  usage: ProviderUsage[];
  cost: number;
  errors: ProviderError[];
  finish: (() => void) | null;
  done: boolean;
}

export class LabDriver {
  readonly #options: DriverOptions;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  #socket: SocketLike | null = null;
  #turn: Turn | null = null;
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
    socket.onerror = (): void => this.#refuse?.(new Error("The connection to the relay failed."));
    socket.onclose = (): void => this.#onClosed("The relay closed the connection.");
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
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#send({ type: "close" });
    } catch {
      // The socket is already gone.
    }
    this.#socket?.close();
  }

  // -- One turn, step by step. Live talk uses these directly. --------------------------------

  /** The user starts speaking. */
  startTurn(test_id: string, attempt = 1): void {
    this.#turn = {
      test_id, attempt, frames: 0, lastSoundAt: null, endAt: null, firstAudioAt: null, lastAudioAt: null, audioBytes: 0,
      interruptAt: null, silentAt: null, heard: "", said: [], saying: "", calls: [], callTimes: [], usage: [], cost: 0,
      errors: [], finish: null, done: false,
    };
    this.#send({ type: "speech.start" });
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
    turn.endAt = this.#now();
    if (turns === "client") this.#send({ type: "speech.end" });
  }

  sendText(test_id: string, text: string): void {
    this.startTurn(test_id);
    const now = this.#now();
    this.#turn!.lastSoundAt = now;
    this.#turn!.endAt = now;
    this.#send({ type: "text", text });
  }

  /** The user talks over the assistant. `silentAt` is when the speakers went quiet, if known. */
  interrupt(heardMs: number, silentAt: number | null = null): void {
    if (this.#turn) {
      this.#turn.interruptAt = this.#now();
      this.#turn.silentAt = silentAt;
    }
    this.#send({ type: "interrupt", heard_ms: Math.round(heardMs) });
  }

  /** Waits until the assistant has finished the current turn, then returns what happened. */
  async finishTurn(timeoutMs = 45_000): Promise<TurnRecord> {
    const turn = this.#turn;
    if (!turn) throw new Error("No turn is running.");
    if (!turn.done) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((resolve) => {
        turn.finish = resolve;
        timer = setTimeout(() => {
          turn.errors.push({ kind: "timeout", code: "turn_timeout", message: "The turn did not finish in time.", fatal: false });
          resolve();
        }, timeoutMs);
      });
      clearTimeout(timer);
    }
    this.#turn = null;
    return this.#record(turn);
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
    if (turns === "client") {
      sendDue(endAt);
      this.endTurn(lastSoundAt, turns);
    }

    if (input.interrupt_after_ms !== undefined) await this.#talkOver(turn, input.interrupt_after_ms);
    return this.finishTurn(input.timeout_ms ?? 45_000);
  }

  /** How long the reply would still be playing, for sessions that must keep a natural pace. */
  static playbackLeftMs(record: TurnRecord, finishedAfterFirstAudioMs: number): number {
    return Math.max(0, record.assistant_seconds * 1000 - finishedAfterFirstAudioMs);
  }

  async #talkOver(turn: Turn, afterMs: number): Promise<void> {
    while (turn.firstAudioAt === null && !turn.done && !this.#closed) await this.#sleep(5);
    if (turn.firstAudioAt === null || turn.done) return;
    await this.#sleep(Math.max(0, turn.firstAudioAt + afterMs - this.#now()));
    this.interrupt(afterMs);
  }

  // -- Messages from the relay ----------------------------------------------------------------

  #send(message: ClientMessage): void {
    this.#socket?.send(JSON.stringify(message));
  }

  #receive(data: unknown): void {
    const at = this.#now();
    const turn = this.#turn;
    if (typeof data !== "string") {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data as Uint8Array);
      if (turn) {
        turn.firstAudioAt ??= at;
        turn.lastAudioAt = at;
        turn.audioBytes += bytes.byteLength;
      }
      this.#options.onEvent?.({ type: "audio", bytes });
      return;
    }
    const message = JSON.parse(data) as RelayMessage;
    switch (message.type) {
      case "ready":
        this.#ready?.(message);
        break;
      case "caption":
        if (!turn) break;
        if (message.who === "user") turn.heard = message.text;
        else if (message.final) {
          turn.said.push(message.text);
          turn.saying = "";
        } else turn.saying = message.text;
        break;
      case "tool.call":
        turn?.calls.push({ action: message.action, args: message.args, at_ms: 0, result_code: "" });
        turn?.callTimes.push(at);
        break;
      case "tool.result": {
        const call = turn?.calls.find((c) => c.action === message.action && c.result_code === "");
        if (call) call.result_code = message.result.code;
        break;
      }
      case "usage":
        turn?.usage.push(message.usage);
        if (turn) turn.cost += message.cost_usd;
        break;
      case "turn.end":
        this.#finish(turn);
        break;
      case "error":
        turn?.errors.push(message.error);
        if (message.error.fatal) {
          this.#refuse?.(new Error(message.error.message));
          this.#finish(turn);
        }
        break;
      case "closed":
        this.#onClosed(message.reason);
        break;
      case "interrupted":
        break;
    }
    this.#options.onEvent?.(message);
  }

  #finish(turn: Turn | null): void {
    if (!turn) return;
    turn.done = true;
    turn.finish?.();
  }

  #onClosed(reason: string): void {
    const turn = this.#turn;
    if (turn && !turn.done && !this.#closed) {
      turn.errors.push({ kind: "network", code: "closed", message: reason, fatal: true });
    }
    this.#closed = true;
    this.#refuse?.(new Error(reason));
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
        reply_ms: since(turn.firstAudioAt, turn.lastSoundAt),
        reply_after_end_ms: since(turn.firstAudioAt, turn.endAt),
        tool_call_ms: since(firstCall, turn.lastSoundAt),
        tool_call_after_end_ms: since(firstCall, turn.endAt),
        // Audio that arrived before the user spoke does not count against the model.
        model_stop_ms: turn.interruptAt === null ? null : Math.max(0, Math.round((turn.lastAudioAt ?? 0) - turn.interruptAt)),
        playback_stop_ms: since(turn.silentAt, turn.interruptAt),
      },
      user_seconds: turn.frames / INPUT_FORMAT.sampleRate,
      assistant_seconds: turn.audioBytes / 2 / OUTPUT_FORMAT.sampleRate,
      usage: turn.usage,
      cost_usd: turn.cost,
      connect_ms: this.#reportConnect ? this.#connectMs : null,
      errors: turn.errors,
      verdict: null,
    };
    this.#reportConnect = false;
    return record;
  }
}
