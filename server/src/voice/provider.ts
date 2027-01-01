import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";

/**
 * The voice models behind one interface (spec 8.6), so that another model is a change of a setting. What a provider may ever
 * say about a failure is a kind and a code, never a text: the texts of the services can quote what the user said (5.5).
 */

/** Samples a second of what the user says, as the apps send it. 16 bits, mono, little-endian. */
export const INPUT_RATE = 16_000;
/** Samples a second of what the assistant says, as every provider hands it over. 16 bits, mono, little-endian. */
export const OUTPUT_RATE = 24_000;

/** Whoever speaks this soon after a turn was stopped has only paused in the middle of a sentence. The app sends both in the same moment. */
export const SPEAKS_ON_MS = 150;

export interface ToolDefinition {
  /** With underscores: `app_open`. */
  name: string;
  description: string;
  parameters: object;
  /** It only finds something out: with all of its uses, or with these. After it nothing is "done", and doing it twice harms nobody (7.6). */
  looks?: true | string[];
  /** It only finds something in a list. So its result says nothing about how things are on the PC. */
  searches?: true;
}

export interface ToolCall {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
  /** The model wrote something that is no JSON. `arguments` is empty then. */
  unreadable?: true;
}

export type ErrorKind =
  /** The service refuses the key. */
  | "auth"
  /** The money or a spending limit is used up. */
  | "quota"
  | "rate_limit"
  /** Nothing came for too long. */
  | "timeout"
  | "network"
  /** The service is down or overloaded. */
  | "outage"
  /** The service has turned down this one request, for example because of its content. */
  | "refused"
  | "protocol"
  /** No words were in what the user said. */
  | "nothing_heard"
  | "other";

export interface ProviderError {
  kind: ErrorKind;
  /** One word for the log. */
  code: string;
  /** The session cannot go on: every later turn would fail in the same way. */
  fatal: boolean;
}

/** What one paid request to a model has used, in the numbers of the service. */
export interface ProviderUsage {
  /** The key in the table of prices. */
  model: string;
  /** Tokens. Text and sound are counted apart, because their prices differ. */
  input: { text: number; audio: number; cached_text: number; cached_audio: number };
  output: { text: number; audio: number };
  /** Where writing down is paid by time. */
  audio_seconds?: number;
  /** Where speaking is paid by letters. */
  characters?: number;
  /** What the service itself says that it costs. It counts more than the table. */
  reported_cost_usd?: number;
  /** The service gave no numbers, for example after a reply that was broken off. */
  estimated?: true;
}

export interface Said {
  who: "user" | "assistant";
  text: string;
}

export interface VoiceSessionOptions {
  /** The rules and the character (Appendix A). The same for every conversation of a character. */
  instructions: string;
  /** What changes from one conversation to the next: the time, the plan, a summary of what was said earlier. */
  context: string;
  /** What was said just before, word by word, the oldest first. */
  history: Said[];
  /** The provider's own voice id. */
  voice: string;
  /** How the assistant addresses the user. Empty for not at all. */
  address: string;
  tools: ToolDefinition[];
  /** What the user's clock shows now, such as 2026-12-28T16:15. "In ten minutes" counts from there, however long the conversation has gone on. */
  clock?: () => string;
}

export interface VoiceSessionEvents {
  /** The assistant speaks. `ready` is true for the few words that were spoken beforehand. */
  audio: [sound: Uint8Array, ready: boolean];
  /** All words of this turn so far, not only the newest. `final` comes once, when they will not change again. */
  "user-transcript": [text: string, final: boolean];
  /**
   * The same for the reply. When a reply was broken off, the final text is what the user can have heard of it. Without
   * anything heard, it is empty.
   */
  "assistant-transcript": [text: string, final: boolean];
  "tool-call": [call: ToolCall];
  /** The turn is over, whatever its reason. It comes exactly once for each turn, after everything else but `usage`. */
  "turn-end": [];
  /** Once for each paid request. It can come after `turn-end`. */
  usage: [usage: ProviderUsage];
  /** Something failed. `turn-end` follows if it was during a turn. */
  error: [error: ProviderError];
}

export interface VoiceSession {
  /** A piece of what the user says. `quiet`: nobody speaks in it as far as the app can tell, so the user may have finished. */
  sendAudio(sound: Uint8Array, quiet: boolean): void;
  /** The user has finished: answer now. `held` if they have held a key for exactly as long as they spoke. Then a low voice at the end counts as well. */
  commitUserTurn(held?: boolean): void;
  /** Something typed. The reply is spoken, or only written. */
  sendText(text: string, spoken: boolean): void;
  /** Lets the assistant say something by itself, such as a greeting (A.5). The instruction is the server's, not the user's. */
  prompt(instruction: string, spoken: boolean): void;
  /**
   * Also after an interruption, because the action was still done, and the model should know. If the user has to approve it first, the
   * result for now is "waiting_for_user" with `approval` in its data. The assistant says so, and the turn ends. The real result comes
   * later for the same call, and takes its place.
   */
  /** `say` is the answer in finished words. If nothing else was called, it is spoken as it is, and the model is not asked again. */
  sendToolResult(callId: string, result: ActionResult, say?: string): void;
  /** The words of the turn that has just begun have stopped what an earlier call wanted, perhaps one of another session. So it is true if the reply says that it is cancelled. */
  stopped(callId: string, result: ActionResult): void;
  /**
   * The user has talked over the reply, or stopped it, after hearing this much of it. The conversation is cut back to that. If
   * it was nothing, what the user had said is forgotten as well, unless more sound follows within `SPEAKS_ON_MS`.
   * If the turn is already over here and the app was only still playing it, there is nothing to stop. Then the final
   * `assistant-transcript` comes once more if it has become shorter, and no `turn-end`.
   */
  cancelReply(heardMs: number): void;
  /** Something has happened that was not said in any turn. It stands in the conversation in front of the next one. */
  happened(what: string): void;
  /** Adds to what the model knows, from the next turn on. */
  updateContext(text: string): void;
  close(): Promise<void>;
  on<E extends keyof VoiceSessionEvents>(event: E, hear: (...args: VoiceSessionEvents[E]) => void): void;
}

export interface VoiceProvider {
  /** Such as "openrouter". It stands in the database and in the log. */
  id: string;
  /** Fails with a `VoiceFailure`. */
  connect(options: VoiceSessionOptions): Promise<VoiceSession>;
  /** Asks whether the service would answer, for as little money as possible. Fails with a `VoiceFailure`. */
  check(signal: AbortSignal): Promise<void>;
  /** A text by the low-cost text model, for summaries. Fails with a `VoiceFailure`. */
  write(instructions: string, text: string, signal: AbortSignal): Promise<{ text: string; usage: ProviderUsage }>;
}

/** A failure that says only what kind it is. */
export class VoiceFailure extends Error implements ProviderError {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly fatal: boolean;

  constructor(kind: ErrorKind, code: string, fatal = kind === "auth" || kind === "quota") {
    super(`${kind}: ${code}`);
    this.kind = kind;
    this.code = code;
    this.fatal = fatal;
  }
}

export const noUsage = (model: string): ProviderUsage => ({ model, input: { text: 0, audio: 0, cached_text: 0, cached_audio: 0 }, output: { text: 0, audio: 0 } });
