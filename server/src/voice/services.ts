import { type ProviderUsage, type ToolDefinition, VoiceFailure } from "./provider.ts";

/**
 * What the chain wants from outside: writing down, thinking and speaking. Each company has an implementation of its own, and
 * the chain knows nothing else about any of them.
 */

export interface Call {
  /** As the model gave it. It can be empty, or used before. */
  id: string;
  name: string;
  /** JSON as text, unchecked. */
  arguments: string;
}

export type Message =
  | { role: "system" | "user"; text: string }
  /** `thinking` goes back to the company as it came. Nobody else looks into it. */
  | { role: "assistant"; text: string | null; calls?: Call[]; thinking?: unknown }
  /** The result of an action, as JSON. */
  | { role: "tool"; callId: string; text: string };

export interface Question {
  /** The same for all requests of one conversation. */
  conversation: string;
  messages: Message[];
  /** The same in a whole conversation, because a list that changes throws away what the model's host remembers of it. */
  tools: ToolDefinition[];
  /** The model must not call any of them now. */
  wordsOnly?: boolean;
  /** The most tokens it may write. */
  most?: number;
}

/** A piece of what the text model writes. */
export type Part =
  | { type: "text"; text: string }
  /** No more text will come: the model has turned to its tools (`calls`), or it has finished. */
  | { type: "text-end"; calls: boolean }
  /** This call is complete, because the model has begun the next one. */
  | { type: "call"; call: Call }
  /** The model has finished properly. Only now is the last call safe to run. `calls` are all of them. With `cut`, there was more than fits, and the last one is missing. */
  | { type: "end"; calls: Call[]; thinking: unknown; cut?: true }
  /** Something came that is not complete yet. */
  | { type: "alive" };

/** The part of a voice's name that is for this language: "george~george_in_hindi". */
export const voiceFor = (voice: string, hindi: boolean): string => {
  const [english = "", other] = voice.split("~");
  return hindi && other ? other : english;
};

/** Of a Hindi voice that is a blend, the part that can speak Hindi alone: "hm_omega(1)+bm_george(9)" has "hm_omega". */
export const aloneInHindi = (blend: string): string => blend.split("+").map((part) => part.replace(/\(.*/, "")).find((name) => name.startsWith("h")) ?? blend;

/** One sentence. The text is written the way the voice reads it best. */
export interface Line {
  text: string;
  voice: string;
  /** By the rules of Hindi. English words in it are spoken by them as well. */
  hindi: boolean;
  /** Somebody waits for it in silence. Otherwise it is made ready while the sentences before it are still heard. */
  soon: boolean;
}

/** How something is asked. */
export interface Ask {
  signal: AbortSignal;
  /** For the second time, because the first try has brought nothing yet. It goes to another host if there is one. */
  again: boolean;
  /** And the first one was not only slow, but has failed. */
  failed?: boolean;
}

/** A request that is running. It begins when its pieces are read. Whatever goes wrong comes out of it as a `VoiceFailure`. */
export interface Job<T> extends AsyncIterable<T> {
  /**
   * What it has cost so far. Until the company has given its numbers, this is an estimate that is rather too high. Nothing if
   * it was never sent, or was turned down.
   */
  usage(): ProviderUsage | undefined;
}

export interface Services {
  /** Writes down a finished recording. The words come in one piece. */
  hear(recording: Uint8Array, ask: Ask): Job<string>;
  /** One reply of the text model. */
  think(question: Question, ask: Ask): Job<Part>;
  /** The sound of one sentence, in `OUTPUT_RATE`. */
  speak(line: Line, ask: Ask): Job<Uint8Array>;
  /** Whether the company takes the key and has money left. It costs nothing, and is not asked again when it has just been proven. */
  check(signal: AbortSignal): Promise<void>;
  /** Opens the connections of a turn before they are needed, unless they are still open. */
  warm(): void;
  /** The same after requests were broken off. That has closed their connections, and the next ones would have to wait for new ones. */
  openAgain(): void;
}

/** One question to a planner (9.1): a whole conversation with tools, for which nobody waits by the second. Each company has an implementation. */
export interface PlannerQuestion {
  model: string;
  hosts?: string[] | undefined;
  effort?: string | undefined;
  /** The same for all requests of one task, so that the host still knows the beginning. */
  session: string;
  messages: Message[];
  tools: ToolDefinition[];
  most: number;
}
export type AskPlanner = (asked: PlannerQuestion, signal: AbortSignal) => Job<Part>;

/** The company has refused a request before a model saw it, so nothing is charged. */
export class TurnedDown extends VoiceFailure {}
/** What a refusal of a company means. Never in its own words, because those can quote what the user has said (5.5). */
export type Refusal = (status: number, error: unknown) => VoiceFailure;

/** What a thrown error means. `signal` is the one that the request ran under. */
export const failureOf = (error: unknown, signal?: AbortSignal): VoiceFailure => {
  if (error instanceof VoiceFailure) return error;
  if (signal?.reason instanceof VoiceFailure) return signal.reason;
  if (error instanceof DOMException && error.name === "TimeoutError") return new VoiceFailure("timeout", "no_answer");
  if (error instanceof SyntaxError) return new VoiceFailure("protocol", "unreadable");
  // A connection that fails or breaks comes as a TypeError, with the error of the socket as its cause.
  if (error instanceof TypeError && error.cause) {
    const { code } = error.cause as { code?: unknown };
    return new VoiceFailure("network", typeof code === "string" && /^\w{1,40}$/.test(code) ? code : "connection_lost");
  }
  return Object.assign(new VoiceFailure("other", "internal"), { cause: error });
};

/** Makes a job of the work for one request. `tell` takes the numbers of the company. */
export const job = <T>(signal: AbortSignal, estimate: () => ProviderUsage, work: (tell: (usage: ProviderUsage) => void) => AsyncIterable<T>): Job<T> => {
  let charged = false;
  let told: ProviderUsage | undefined;
  return {
    usage: () => (charged ? (told ?? { ...estimate(), estimated: true }) : undefined),
    async *[Symbol.asyncIterator]() {
      try {
        signal.throwIfAborted();
        charged = true;
        yield* work((usage) => { told = usage; });
      } catch (error) {
        if (error instanceof TurnedDown) charged = false;
        throw failureOf(error, signal);
      }
    },
  };
};
