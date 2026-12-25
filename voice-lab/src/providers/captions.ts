/**
 * Writes down what the user says, for a voice model whose connection does not do it. The sound goes to
 * a speech-to-text model at the same time, so nothing ever waits for the words. They come about a
 * second after the user has finished, and not while they are speaking.
 */
import { toSamples } from "../audio/pcm.ts";
import type { Env } from "../config.ts";
import type { Candidate, ProviderUsage, ToolResult, VoiceSession, VoiceSessionEvents, VoiceSessionOptions } from "../contract.ts";
import { secondsOf, unmeasured, writeDown, type Hear } from "./chain/hear.ts";
import { ChainError, explain, OpenRouter } from "./chain/openrouter.ts";
import { SessionEmitter } from "./emitter.ts";

export const captioned = (
  voice: VoiceSession, options: VoiceSessionOptions, candidate: Candidate, env: Env, giveUpMs = 15_000,
): VoiceSession =>
  new CaptionedSession(voice, options.turnDetection === "client", candidate.options["hear"] as Hear, new OpenRouter(env), giveUpMs);

class CaptionedSession extends SessionEmitter implements VoiceSession {
  readonly #voice: VoiceSession;
  readonly #byClient: boolean;
  readonly #hear: Hear;
  readonly #api: OpenRouter;
  readonly #giveUpMs: number;
  readonly #closing = new AbortController();
  /** Sound since the user last finished. */
  #speech: Uint8Array[] = [];
  /** The latest turn, until the next one begins. Later words would be taken for those of the next. */
  #turn: { ended: boolean } | null = null;
  /** The model has begun to answer. */
  #answered = false;

  constructor(voice: VoiceSession, byClient: boolean, hear: Hear, api: OpenRouter, giveUpMs: number) {
    super();
    this.#voice = voice;
    this.#byClient = byClient;
    this.#hear = hear;
    this.#api = api;
    this.#giveUpMs = giveUpMs;
    voice.on("audio", (frame) => this.#answer("audio", frame));
    voice.on("tool-call", (call) => this.#answer("tool-call", call));
    voice.on("assistant-transcript", (text, final) => this.#answer("assistant-transcript", text, final));
    voice.on("usage", (usage) => this.emit("usage", usage));
    voice.on("error", (error) => this.emit("error", error));
    voice.on("interrupted", () => this.emit("interrupted"));
    voice.on("closed", (reason) => this.emit("closed", reason));
    voice.on("turn-end", () => {
      this.#answered = false;
      if (this.#turn) this.#turn.ended = true;
      this.emit("turn-end");
    });
  }

  sendAudio(frame: Uint8Array): void {
    if (this.#turn?.ended) this.#turn = null;
    this.#speech.push(new Uint8Array(frame));
    this.#voice.sendAudio(frame);
  }

  commitUserTurn(): void {
    // An end without new sound belongs to the turn that is running, and the model ignores it.
    if (this.#byClient && this.#speech.length > 0) this.#finished();
    this.#voice.commitUserTurn();
  }

  sendText(text: string): void {
    this.#turn = null;
    this.#voice.sendText(text);
  }

  sendToolResult(callId: string, result: ToolResult): void {
    this.#voice.sendToolResult(callId, result);
  }

  cancelReply(heardMs: number): void {
    this.#voice.cancelReply(heardMs);
  }

  updateContext(text: string): void {
    this.#voice.updateContext(text);
  }

  close(): Promise<void> {
    this.#closing.abort();
    return this.#voice.close();
  }

  protected override emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    if (!this.#closing.signal.aborted) super.emit(event, ...args);
  }

  // ---------------------------------------------------------------------------------------------

  /** When the model decides about turns, its answer is the first sign that the user has finished. */
  #answer<E extends "audio" | "tool-call" | "assistant-transcript">(event: E, ...args: VoiceSessionEvents[E]): void {
    if (!this.#byClient && !this.#answered) this.#finished();
    this.#answered = true;
    this.emit(event, ...args);
  }

  /** The user has finished, so a turn begins. */
  #finished(): void {
    const recording = toSamples(Buffer.concat(this.#speech));
    this.#speech = [];
    const turn = (this.#turn = { ended: false });
    // Less than a tenth of a second is a key that was only tapped.
    if (secondsOf(recording) >= 0.1) void this.#write(turn, recording);
  }

  async #write(turn: { ended: boolean }, recording: Int16Array): Promise<void> {
    const signal = AbortSignal.any([this.#closing.signal, AbortSignal.timeout(this.#giveUpMs)]);
    let usage: ProviderUsage | null = null;
    try {
      const written = await writeDown(this.#api, this.#hear, recording, signal);
      usage = written.usage ?? unmeasured(this.#hear, recording);
      if (this.#turn === turn && written.words) this.emit("user-transcript", written.words, true);
    } catch (error) {
      const { code } = explain(error, signal);
      if (!(error instanceof ChainError && error.unbilled)) usage = unmeasured(this.#hear, recording);
      if (this.#turn === turn) {
        this.emit("error", { kind: "other", code, message: "What you said could not be written down. The reply is not affected.", fatal: false });
      }
    }
    // The money was spent, whether or not the words still matter.
    if (usage) this.emit("usage", usage);
  }
}
