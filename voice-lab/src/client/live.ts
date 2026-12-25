/**
 * A live conversation: cuts microphone sound into turns for the LabDriver, plays the replies, and
 * lets the user talk over them (spec 8.3 and 8.5). The LabDriver does the timing; the page draws
 * what happens here.
 */
import type { OpenMessage, RelayMessage, TurnDetection, TurnRecord } from "../contract.ts";
import { LabDriver, type DriverEvent, type SocketLike } from "./driver.ts";

export interface Stopped {
  /** How much of the latest reply had come out of the speakers. */
  heard_ms: number;
  /** When the speakers go quiet, on performance.now(). */
  silent_at: number;
}

export interface Speaker {
  play(bytes: Uint8Array): void;
  /** Nothing more is coming. Resolves when everything has been heard, or when it was stopped. */
  end(): Promise<void>;
  /** Silence at once. */
  stop(): Promise<Stopped>;
}

export interface WatcherEvents {
  /** Somebody started to speak at this moment. */
  onStart(at: number): void;
  onEnd(lastSoundAt: number): void;
}

/** Notices speech in live sound, for hands-free talk. */
export interface Watcher {
  push(samples: Int16Array, at: number): void;
  readonly lastSoundAt: number;
  /** Whoever is speaking now counts as starting again. */
  reset(): void;
}

/**
 * `quiet`: nobody speaks. `user`: the user's speech is being sent. `waiting`: the user has finished
 * and nothing has come back yet. `assistant`: the reply is playing. `stopping`: the user spoke over
 * the reply, and the model is still winding it down.
 */
export type Phase = "quiet" | "user" | "waiting" | "assistant" | "stopping";

export interface LiveOptions {
  openSocket: () => SocketLike;
  speaker: Speaker;
  /** Null for hold-to-talk: then the page calls `press` and `release`. */
  watch: ((events: WatcherEvents) => Watcher) | null;
  /** Who decides that the user has finished. With hold-to-talk always `client`. */
  turns: TurnDetection;
  onPhase(phase: Phase): void;
  onTurnStart(): void;
  onEvent(event: DriverEvent): void;
  /** One finished turn, with the assistant's sound as it arrived. */
  onTurn(record: TurnRecord, sound: Uint8Array[]): void;
  /** The line dropped or the model gave up. Not called when the user ends the conversation. */
  onClosed(reason: string): void;
}

/** Speech is sent from this long before it starts (spec 8.3). */
const LEAD_MS = 300;
/** What is kept while nobody speaks: the lead, and the time it takes to notice speech. */
const KEEP_MS = LEAD_MS + 400;
/** A shorter press is too short to say anything. It only silences the assistant. */
const SHORTEST_PRESS_MS = 250;
/** When the model decides: how long it is sent silence while it does not answer. */
const TAIL_LIMIT_MS = 8_000;
/** Give up on a reply after this long without a sign of life. */
const REPLY_LIMIT_MS = 45_000;
/** How long the model may take to end a reply that was talked over. */
const STOP_LIMIT_MS = 5_000;

interface Frame {
  samples: Int16Array;
  at: number;
}

interface LiveTurn {
  phase: Phase;
  sound: Uint8Array[];
  /** The model has said or done something. */
  answered: boolean;
  /** The model has finished the turn. */
  ended: boolean;
  /** When the user spoke over it. */
  spokenOverAt: number | null;
  /** The model has been told so. */
  told: boolean;
  /** From the user's first sound to silence from the speakers. */
  quietAfterMs: number | null;
  collected: boolean;
  limit: ReturnType<typeof setTimeout> | undefined;
}

export class LiveTalk {
  readonly #options: LiveOptions;
  readonly #driver: LabDriver;
  readonly #watcher: Watcher | null;
  #open = false;
  #listening = false;
  #turn: LiveTurn | null = null;
  #turns = 0;
  /** The last moments of sound while nobody speaks, so that the start of a sentence is not lost. */
  #before: Frame[] = [];
  /** Speech that cannot be sent yet: the old turn is still ending, or the press is still short. */
  #kept: Frame[] | null = null;
  /** The last sound of the kept speech, once the user has finished it. */
  #keptEnd: number | null = null;
  #press: { long: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(options: LiveOptions) {
    this.#options = options;
    this.#driver = new LabDriver({ openSocket: options.openSocket, onEvent: (event) => this.#receive(event) });
    this.#watcher =
      options.watch?.({
        onStart: (at) => {
          if (this.#listening) this.#userStarts(this.#before.filter((frame) => frame.at > at - LEAD_MS), at);
        },
        onEnd: (lastSoundAt) => this.#userStops(lastSoundAt),
      }) ?? null;
  }

  async open(message: Omit<OpenMessage, "type">): Promise<Extract<RelayMessage, { type: "ready" }>> {
    const ready = await this.#driver.open(message);
    this.#open = true;
    return ready;
  }

  /** The user ends the conversation. A turn that has not finished is thrown away. */
  close(): void {
    if (!this.#open) return;
    this.#open = false;
    void this.#options.speaker.stop();
    if (this.#turn?.ended) this.#collect(this.#turn);
    clearTimeout(this.#turn?.limit);
    this.#driver.close();
  }

  /** Every frame from the microphone comes through here. What is not speech goes no further. */
  hear(samples: Int16Array, at: number): void {
    if (!this.#open) return;
    if (this.#kept && this.#keptEnd === null) this.#kept.push({ samples, at });
    else if (this.#turn?.phase === "user") {
      // Only the model that decides for itself still listens after listening was switched off.
      const paused = this.#watcher !== null && !this.#listening;
      this.#driver.pushAudio(paused ? new Int16Array(samples.length) : samples);
      if (this.#options.turns === "provider" && at - this.#watcher!.lastSoundAt > TAIL_LIMIT_MS) this.#handOver(this.#turn);
    } else {
      this.#before.push({ samples, at });
      while (this.#before[0]!.at < at - KEEP_MS) this.#before.shift();
    }
    if (this.#listening) this.#watcher?.push(samples, at);
  }

  /** Hands-free: switches listening on and off. */
  listen(on: boolean): void {
    if (!this.#watcher || on === this.#listening) return;
    this.#listening = on;
    if (on) return;
    this.#watcher.reset();
    this.#userStops(this.#watcher.lastSoundAt);
  }

  /** Hold-to-talk: the key or the button goes down. */
  press(): void {
    if (this.#press || !this.#open) return;
    const press = { long: false, timer: setTimeout(() => ((press.long = true), this.#begin()), SHORTEST_PRESS_MS) };
    this.#press = press;
    this.#userStarts([], performance.now());
  }

  /** Hold-to-talk: let go. False when the press was too short to hold any speech. */
  release(): boolean {
    const press = this.#press;
    if (!press) return true;
    this.#press = null;
    if (press.long) {
      this.#userStops(performance.now());
      return true;
    }
    clearTimeout(press.timer);
    this.#kept = null;
    if (!this.#turn) this.#options.onPhase("quiet");
    return false;
  }

  // -- The user ---------------------------------------------------------------------------------

  #userStarts(lead: Frame[], at: number): void {
    const old = this.#turn;
    this.#before = [];
    if (old && this.#options.turns === "provider" && !old.answered) {
      // The model decides and has not answered yet, so this still belongs to the same turn. It may
      // have been a cough that the model will never answer.
      if (old.phase === "waiting") {
        for (const { samples } of lead) this.#driver.pushAudio(samples);
        clearTimeout(old.limit);
        this.#setPhase(old, "user");
      }
      return;
    }
    this.#kept = [...(this.#kept ?? []), ...lead];
    this.#keptEnd = null;
    if (!old) this.#options.onPhase("user");
    else if (old.spokenOverAt === null && !old.collected) void this.#talkOver(old, at);
    this.#begin();
  }

  #userStops(lastSoundAt: number): void {
    if (this.#kept) {
      this.#keptEnd = lastSoundAt;
      return;
    }
    const turn = this.#turn;
    if (turn?.phase !== "user" || this.#options.turns === "provider") return;
    this.#driver.endTurn(lastSoundAt, "client");
    this.#wait(turn);
  }

  /** Sends the kept speech as a new turn, as soon as nothing stands in the way. */
  #begin(): void {
    if (!this.#open || !this.#kept || this.#turn || this.#press?.long === false) return;
    const kept = this.#kept;
    this.#kept = null;
    this.#turn = {
      phase: "user", sound: [], answered: false, ended: false, spokenOverAt: null, told: false, quietAfterMs: null, collected: false,
      limit: undefined,
    };
    this.#driver.startTurn(String(++this.#turns));
    for (const { samples } of kept) this.#driver.pushAudio(samples);
    this.#options.onTurnStart();
    this.#options.onPhase("user");
    if (this.#keptEnd !== null) this.#userStops(this.#keptEnd);
  }

  async #talkOver(turn: LiveTurn, at: number): Promise<void> {
    const playing = turn.phase === "assistant";
    turn.spokenOverAt = at;
    this.#setPhase(turn, "stopping");
    const { heard_ms, silent_at } = await this.#options.speaker.stop();
    if (turn.collected) return;
    // Before the first sound of this reply, the speaker still knows about the one before.
    this.#driver.interrupt(playing ? heard_ms : 0);
    turn.told = true;
    if (playing) turn.quietAfterMs = Math.round(silent_at - at);
    if (turn.ended) this.#collect(turn);
    else this.#giveUpAfter(turn, STOP_LIMIT_MS);
  }

  // -- The model --------------------------------------------------------------------------------

  #receive(event: DriverEvent): void {
    if (this.#turn && !this.#turn.collected) this.#follow(this.#turn, event);
    this.#options.onEvent(event);
    if (event.type === "closed") this.#over(event.reason);
    else if (event.type === "error" && event.error.fatal) this.#over(event.error.message);
  }

  #follow(turn: LiveTurn, event: DriverEvent): void {
    const { speaker, turns } = this.#options;
    // Some models send a long reply at once, and end the turn when it should have been heard.
    if (turn.phase === "waiting" || turn.phase === "assistant") this.#giveUpAfter(turn, this.#driver.playingMs + REPLY_LIMIT_MS);
    turn.answered ||=
      event.type === "audio" || event.type === "tool.call" || event.type === "turn.end" ||
      (event.type === "caption" && event.who === "assistant");
    if (turn.answered && turn.phase === "user" && turns === "provider") this.#handOver(turn);

    if (event.type === "audio" && turn.spokenOverAt === null) {
      turn.sound.push(event.bytes);
      speaker.play(event.bytes);
      this.#setPhase(turn, "assistant");
    } else if (event.type === "interrupted" && turn.phase !== "user" && turn.spokenOverAt === null) {
      // The model noticed by itself that the user was speaking.
      turn.spokenOverAt = performance.now();
      turn.told = true;
      void speaker.stop();
    } else if (event.type === "turn.end") {
      turn.ended = true;
      clearTimeout(turn.limit);
      if (turn.told) this.#collect(turn);
      else if (turn.spokenOverAt === null) {
        void speaker.end().then(() => (turn.spokenOverAt === null ? this.#collect(turn) : undefined));
      }
    }
  }

  /** The model decides that the user has finished: it has answered, or it has had silence for long enough. */
  #handOver(turn: LiveTurn): void {
    this.#driver.endTurn(this.#watcher!.lastSoundAt, "provider");
    // A user who is in fact still speaking now speaks over the reply.
    this.#watcher!.reset();
    this.#wait(turn);
  }

  #wait(turn: LiveTurn): void {
    this.#setPhase(turn, "waiting");
    this.#giveUpAfter(turn, REPLY_LIMIT_MS);
  }

  #giveUpAfter(turn: LiveTurn, ms: number): void {
    clearTimeout(turn.limit);
    turn.limit = setTimeout(() => this.#collect(turn), ms);
  }

  /** The turn has ended, or was given up. */
  #collect(turn: LiveTurn): void {
    if (turn.collected) return;
    turn.collected = true;
    clearTimeout(turn.limit);
    const record = this.#driver.takeTurn();
    record.timings.playback_stop_ms = turn.quietAfterMs;
    this.#turn = null;
    this.#options.onTurn(record, turn.sound);
    this.#options.onPhase(this.#kept ? "user" : "quiet");
    this.#begin();
  }

  /** The line is gone. What was said so far is kept. */
  #over(reason: string): void {
    if (!this.#open) return;
    this.#open = false;
    void this.#options.speaker.stop();
    if (this.#turn) this.#collect(this.#turn);
    this.#driver.close();
    this.#options.onClosed(reason);
  }

  #setPhase(turn: LiveTurn, phase: Phase): void {
    if (turn.phase === phase) return;
    turn.phase = phase;
    this.#options.onPhase(phase);
  }
}
