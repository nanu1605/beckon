/**
 * Candidate A: Qwen3.8 Omni Flash Realtime, straight from Alibaba Cloud in Singapore.
 *
 * What may be sent follows the official pages "Client events", "WebSocket integration", "Function
 * calling" and "Error code", read on 25 December 2026. What really comes back follows recorded
 * traffic of this exact model, which does not always carry the ids the pages promise.
 */
import WebSocket from "ws";
import { fromBase64, toBase64 } from "../audio/pcm.ts";
import { need, type Env } from "../config.ts";
import type {
  Candidate, ErrorKind, ProviderError, ProviderHealth, ProviderUsage, ToolCall, ToolResult, VoiceProvider, VoiceSession,
  VoiceSessionEvents, VoiceSessionOptions,
} from "../contract.ts";
import { SessionEmitter } from "./emitter.ts";

/** A little less than the relay waits, so that the owner reads the reason given here. */
const CONNECT_LIMIT_MS = 14_000;
/** How long Alibaba may say nothing while it is its turn to act. */
const SILENCE_LIMIT_MS = 20_000;
/** How long Alibaba may take to confirm that it has stopped. */
const STOP_LIMIT_MS = 1_000;
const CLOSE_LIMIT_MS = 500;

const HEARD_BYTES_PER_SECOND = 32_000;
const SPOKEN_BYTES_PER_SECOND = 48_000;
/** Alibaba refuses to take an empty turn. Its own example asks for at least 100 ms. */
const SHORTEST_TURN_BYTES = HEARD_BYTES_PER_SECOND / 10;

// ---------------------------------------------------------------------------------------------
// What Alibaba sends. Any field can be missing or null.
// ---------------------------------------------------------------------------------------------

interface Fault {
  type?: string;
  code?: string;
  message?: string;
  param?: string;
  /** The id of our own message that was refused. */
  event_id?: string;
}
interface Tokens {
  text_tokens?: number;
  audio_tokens?: number;
}
interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: Tokens;
  output_tokens_details?: Tokens;
}
interface Ending {
  id?: string;
  status?: string;
  status_details?: { reason?: string; error?: Fault };
  usage?: Usage;
}
interface ServerEvent {
  type: string;
  response_id?: string;
  item_id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  delta?: string;
  text?: string;
  stash?: string;
  transcript?: string;
  error?: Fault;
  response?: Ending;
}

// ---------------------------------------------------------------------------------------------
// Faults in plain words
// ---------------------------------------------------------------------------------------------

/**
 * Alibaba's codes and messages, from its "Error code" page. The order matters: an unpaid account is
 * also called "Access denied", and "Allocated quota exceeded" is a limit per minute, not a bill.
 */
const FAULTS: [ErrorKind, RegExp, string][] = [
  ["quota", /arrearage|good standing|free.?tier|free allocated quota|budget|bill ?overdue|not ?purchased/i,
    "The Alibaba Cloud account has no credit left, or a spending limit is reached. Check its balance and budget in the Model Studio console."],
  ["rate_limit", /throttl|rate.?limit|limit_?requests|limit_burst|too many requests|resource.?exhausted|allocated quota|insufficient_quota|\b429\b/i,
    "Alibaba is holding this account back, because it was used too much in a short time. Wait a minute, then try again."],
  ["auth", /api.?key|access.?denied|unpurchased|authori[sz]ed|authentication|access token|workspace|\b40[13]\b/i,
    "Alibaba refused the key. DASHSCOPE_API_KEY must be a Singapore key of the workspace in DASHSCOPE_WORKSPACE_ID, and may use this model."],
  ["refused", /model.{0,40}(not (be )?found|not exist)/i,
    "Alibaba does not offer this model to the account. Open the Model Studio console for Singapore and switch the model on."],
  ["refused", /\bvoice\b/i, "Alibaba does not know this voice. Choose another one."],
  ["refused", /inspection|inappropriate|content_filter/i, "Alibaba's content check stopped the reply. Say it in another way."],
  ["timeout", /time.?out|timed out/i, "Alibaba took too long and gave up. Try again."],
  ["other", /internal|server_error|common_error|system ?error|unavailable|shutting down|model ?service|\b50\d\b/i,
    "Alibaba's service had a fault of its own. Try again, and wait a few minutes if it goes on."],
];

/** Alibaba's own words are never passed on: they can repeat the key or what was said. */
function explain(fault: Fault, otherwise?: [ErrorKind, string]): ProviderError {
  const text = [fault.code, fault.type, fault.message, fault.param].join(" ");
  const known = FAULTS.find(([, pattern]) => pattern.test(text));
  const setting = /^[\w.[\]]{1,80}$/.test(fault.param ?? "") ? ` (${fault.param})` : "";
  const [kind, message] = known
    ? [known[0], known[2]]
    : (otherwise ?? ["protocol", `Alibaba did not accept something the lab sent${setting}. This is a fault in the lab. Please report it.`]);
  const code = [fault.code, fault.type].find((c) => typeof c === "string" && /^[\w.-]{1,60}$/.test(c)) ?? "unknown";
  // Without a valid key or credit, every later turn would fail as well.
  return { kind, code, message, fatal: kind === "auth" || kind === "quota" };
}

const NOT_READY: ProviderError = {
  kind: "timeout", code: "not_ready", message: "Alibaba was not ready in time. Try again in a moment.", fatal: true,
};
const NO_ANSWER: ProviderError = {
  kind: "timeout", code: "no_answer", message: "Alibaba said nothing for 20 seconds, so this turn was given up. Try again.", fatal: false,
};

// ---------------------------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------------------------

/** Opens the connection. `onEnd` is told, once or more, why it cannot be used or has ended. */
function dial(address: URL, key: string, onEvent: (event: ServerEvent) => void, onEnd: (why: ProviderError) => void): WebSocket {
  const socket = new WebSocket(address, {
    headers: { Authorization: `Bearer ${key}` },
    // Compressing every 20 ms of sound costs time. The Qwen team's own app turns it off too.
    perMessageDeflate: false,
  });
  socket.on("message", (data) => {
    let event: ServerEvent;
    try {
      event = JSON.parse(String(data)) as ServerEvent;
    } catch {
      return onEnd(explain({ code: "not_json" }, ["protocol", "Alibaba sent something the lab cannot read. Start again."]));
    }
    onEvent(event);
  });
  // The reason for a refused connection is in the body of the reply, which only this event shows.
  socket.on("unexpected-response", (_request, response) => {
    let body = "";
    response.setEncoding("utf8");
    response.on("data", (part: string) => {
      if (body.length < 10_000) body += part;
    });
    response.on("close", () => {
      const status = String(response.statusCode);
      let fault: Fault = {};
      try {
        const parsed = JSON.parse(body) as Fault & { error?: Fault };
        fault = parsed.error ?? parsed;
      } catch {
        // Not every refusal has a readable body. The status is enough then.
      }
      onEnd(explain(
        { code: fault.code ?? `http_${status}`, message: `${status} ${fault.message ?? ""}` },
        ["other", `Alibaba refused the connection (HTTP ${status}). Try again in a few minutes.`],
      ));
    });
  });
  socket.on("error", (error: NodeJS.ErrnoException) => {
    const code = error.code ?? "socket_error";
    onEnd({
      kind: "network", code, fatal: true,
      message: `The lab server could not reach Alibaba (${code}). Check its internet connection and DASHSCOPE_WORKSPACE_ID.`,
    });
  });
  socket.on("close", (code, reason) => {
    onEnd(explain(
      { code: `close_${code}`, message: String(reason) },
      ["network", `The connection to Alibaba ended (code ${code}). Start a new conversation.`],
    ));
  });
  return socket;
}

/** Says goodbye, and pulls the plug soon after: Alibaba can take 10 seconds to say it back. */
function hangUp(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    const limit = setTimeout(() => socket.terminate(), CLOSE_LIMIT_MS);
    socket.once("close", () => {
      clearTimeout(limit);
      resolve();
    });
    socket.close(1000);
  });
}

// ---------------------------------------------------------------------------------------------
// Counting tokens
// ---------------------------------------------------------------------------------------------

/** Tokens for a second of sound, from the official billing rules. */
const HEARD_TOKENS_PER_SECOND = 7;
const SPOKEN_TOKENS_PER_SECOND = 12.5;
/** What Alibaba adds to every request by itself, as seen in a recording. */
const PROVIDER_PROMPT_TOKENS = 900;
/** A rough count: one token for four bytes. Hindi letters take three bytes each, so they count for more. */
const textTokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 4);
const heardTokens = (bytes: number): number => Math.ceil((bytes / HEARD_BYTES_PER_SECOND) * HEARD_TOKENS_PER_SECOND);

interface Size {
  text: number;
  audio: number;
}
/** Alibaba lists no discount for what it has read before, so nothing counts as cached. */
const usageOf = (model: string, input: Size, output: Size): ProviderUsage => ({
  model, input: { ...input, image: 0, cached_text: 0, cached_audio: 0 }, output,
});
/** Alibaba's own numbers. The split into text and sound can be missing, and so can a kind that is zero. */
function counted(model: string, usage: Usage): ProviderUsage {
  const size = (all: number | undefined, split: Tokens | undefined): Size => {
    const audio = split?.audio_tokens ?? 0;
    return { text: split?.text_tokens ?? (all ?? 0) - audio, audio };
  };
  return usageOf(model, size(usage.input_tokens, usage.input_tokens_details), size(usage.output_tokens, usage.output_tokens_details));
}

/** Without an id on one of the sides, it can only be about the one reply that is running. */
const sameId = (a: string | undefined, b: string): boolean => !a || !b || a === b;

function toolCall(callId: string, name: string, text: string): ToolCall {
  try {
    const value: unknown = JSON.parse(text.trim() || "{}");
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return { callId, name, arguments: value as Record<string, unknown> };
    }
  } catch {
    // Reported below, like valid JSON of the wrong shape.
  }
  return { callId, name, arguments: {}, invalidArguments: text };
}

// ---------------------------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------------------------

type Phase =
  /** Nobody is saying anything. */
  | "idle"
  /** The user is speaking. */
  | "listening"
  /** A reply is due, but Alibaba has to confirm the end of the turn first, or an older reply is still ending. */
  | "queued"
  /** The reply has been asked for, or Alibaba starts it by itself. */
  | "waiting"
  /** The reply is coming in. */
  | "answering"
  /** The reply has ended, and results of its tool calls are missing. */
  | "acting"
  /** The user has spoken over the reply, and Alibaba has not confirmed yet that it stopped. */
  | "stopping";

/** One reply, from `response.created` to `response.done`. */
interface Reply {
  id: string;
  /** False from the moment nothing of it may be passed on. */
  wanted: boolean;
  /** Something came out of it. Alibaba charges for a reply from that point on. */
  begun: boolean;
  /** How much it had to read, as far as that can be known here. */
  read: Size;
  saying: string;
  saidTokens: number;
  soundBytes: number;
}

class QwenSession extends SessionEmitter implements VoiceSession {
  readonly #candidate: Candidate;
  readonly #options: VoiceSessionOptions;
  readonly #byClient: boolean;
  /** The character prompt, and whatever was added to it since. */
  #instructions: string;
  #socket!: WebSocket;
  /** Settles `open`. Null once the session is ready. */
  #ready: ((why?: ProviderError) => void) | null = null;
  #over = false;
  #sent = 0;

  #phase: Phase = "idle";
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** How the next turn begins, when it came before this one had ended. */
  #next: "listening" | "queued" | "waiting" | null = null;
  /** Turns that were spoken over before they could begin. */
  #skipped = 0;
  /** The assistant has said or done something in this turn. */
  #answered = false;
  /** Alibaba has noticed speech in this turn. Only with its own turn detection. */
  #noticed = false;
  /** Sound since the user last finished. */
  #heardBytes = 0;
  /** What was said in this turn and in the one before, by Alibaba's id for each sentence. */
  #sentences = new Map<string, string>();
  #earlier = new Map<string, string>();
  /** The turns whose end Alibaba has not confirmed yet. */
  #unconfirmed: Map<string, string>[] = [];

  /** The one reply Alibaba is working on, wanted or not. */
  #reply: Reply | null = null;
  /** Replies that were given up. Whatever still comes of them has been counted. */
  readonly #givenUp = new Set<string>();
  /** A cancellation that has not been answered. */
  #cancelling = false;
  /** The calls of this turn. Null until the result is there. */
  readonly #calls = new Map<string, ToolResult | null>();
  /** Calls whose turn was over before their result came. */
  readonly #lateCalls = new Set<string>();
  /** What the next reply will be charged for reading. Only used for estimates. */
  #context: Size;

  constructor(candidate: Candidate, options: VoiceSessionOptions) {
    super();
    this.#candidate = candidate;
    this.#options = options;
    this.#byClient = options.turnDetection === "client";
    this.#instructions = options.instructions;
    this.#context = { text: PROVIDER_PROMPT_TOKENS + textTokens(options.instructions + JSON.stringify(options.tools)), audio: 0 };
  }

  /** Resolves when the model can take sound. */
  open(address: URL, key: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#socket = dial(address, key, (event) => this.#receive(event), (why) => this.#lost(why));
      const limit = setTimeout(() => this.#lost(NOT_READY), CONNECT_LIMIT_MS);
      this.#ready = (why): void => {
        clearTimeout(limit);
        this.#ready = null;
        if (why) reject(Object.assign(new Error(why.message), why));
        else resolve();
      };
    });
  }

  close(): Promise<void> {
    this.#over = true;
    clearTimeout(this.#timer);
    return hangUp(this.#socket);
  }

  // -- What the relay asks for ------------------------------------------------------------------
  // What the user says or types goes out at once. Only the request for a reply has to wait.

  sendAudio(frame: Uint8Array): void {
    this.#send("input_audio_buffer.append", { audio: toBase64(frame) });
    const free = this.#phase === "idle" || this.#phase === "listening";
    if (free) this.#enter("listening");
    // During a reply, Alibaba's own detection only listens for an interruption.
    if (free || this.#byClient) this.#heardBytes += frame.byteLength;
  }

  commitUserTurn(): void {
    if (!this.#byClient) return;
    // A second end without new sound must not cut off the reply to the first.
    if (this.#heardBytes === 0 && this.#phase !== "idle") return;
    this.#stop();
    const missing = Math.max(0, SHORTEST_TURN_BYTES - this.#heardBytes);
    if (missing > 0) this.#send("input_audio_buffer.append", { audio: toBase64(new Uint8Array(missing)) });
    this.#send("input_audio_buffer.commit");
    this.#unconfirmed.push(this.#sentences);
    this.#context.audio += heardTokens(this.#heardBytes + missing);
    this.#heardBytes = 0;
    this.#begin("queued");
  }

  sendText(text: string): void {
    this.#stop();
    // The official page lists this message for tool results only. The Qwen team's own app sends typed
    // words with it, and this model was recorded accepting and answering them.
    const item = { type: "message", role: "user", content: [{ type: "input_text", text }] };
    this.#send("conversation.item.create", { item });
    this.#context.text += textTokens(text);
    this.#begin("queued");
  }

  sendToolResult(callId: string, result: ToolResult): void {
    // The user spoke over it, but it was done all the same. The model is told, and not asked to reply.
    if (this.#lateCalls.delete(callId)) return this.#returnResult(callId, result);
    if (this.#calls.get(callId) !== null) return;
    this.#calls.set(callId, result);
    if (this.#phase === "acting") this.#returnResults();
  }

  /** Alibaba cannot trim a reply to what was heard. The model goes on believing it said all of it. */
  cancelReply(_heardMs: number): void {
    this.#stop();
  }

  updateContext(text: string): void {
    // New instructions replace the old ones completely, so everything so far goes along each time.
    this.#instructions += `\n\n${text}`;
    this.#context.text += textTokens(text);
    this.#send("session.update", { session: { instructions: this.#instructions } });
  }

  // -- The course of a turn ---------------------------------------------------------------------

  /** Begins a turn, or puts it in line until the one before has ended. */
  #begin(how: "listening" | "queued" | "waiting"): void {
    if (this.#phase === "idle" || this.#phase === "listening") {
      this.#noticed = true;
      if (how === "queued") this.#askForReply();
      else this.#enter(how);
      return;
    }
    if (this.#next) this.#skipped++;
    this.#next = how;
  }

  #askForReply(): void {
    // The documentation waits until the end of the turn is confirmed. The option leaves that out, to
    // measure whether it is needed.
    const early = this.#candidate.options["reply_without_waiting"] === true;
    if (this.#reply || (this.#unconfirmed.length > 0 && !early)) return this.#enter("queued");
    this.#send("response.create");
    this.#enter("waiting");
  }

  /** The results of one reply go back together, and only after that reply has ended. */
  #returnResults(): void {
    if ([...this.#calls.values()].includes(null)) return;
    for (const [callId, result] of this.#calls) this.#returnResult(callId, result!);
    this.#calls.clear();
    this.#askForReply();
  }

  #returnResult(callId: string, result: ToolResult): void {
    const output = JSON.stringify(result);
    this.#send("conversation.item.create", { item: { type: "function_call_output", call_id: callId, output } });
    this.#context.text += textTokens(output);
  }

  /** The user speaks or types over this turn. Nothing more of its reply is passed on. */
  #stop(byProvider = false): void {
    if (this.#phase === "idle" || this.#phase === "listening" || this.#phase === "stopping") return;
    const reply = this.#reply?.wanted ? this.#reply : null;
    const running = reply !== null || this.#phase === "waiting";
    if (this.#phase === "acting") {
      for (const [callId, result] of this.#calls) {
        if (result) this.#returnResult(callId, result);
        else this.#lateCalls.add(callId);
      }
    }
    this.#calls.clear();
    this.#enter("stopping");
    // Whatever is said from here belongs to the next turn.
    this.#turnPage();
    if (reply) {
      reply.wanted = false;
      if (!byProvider) this.#cancel();
      if (reply.saying) this.emit("assistant-transcript", reply.saying, true);
    }
    // A reply that was asked for but has not begun is cancelled as soon as it does.
    if (!running) this.#endTurn();
  }

  #cancel(): void {
    this.#cancelling = true;
    this.#send("response.cancel");
  }

  #endTurn(): void {
    const stopped = this.#phase === "stopping";
    const [next, skipped] = [this.#next, this.#skipped];
    this.#next = null;
    this.#skipped = 0;
    this.#calls.clear();
    this.#answered = false;
    this.#noticed = false;
    if (!stopped) this.#turnPage();
    // With the app deciding, sound of the next turn can have come in already.
    if (!this.#byClient) this.#heardBytes = 0;
    this.#enter(this.#heardBytes > 0 ? "listening" : "idle");
    // Before anybody is told, because they may answer by starting a turn as well.
    if (next) this.#begin(next);
    if (stopped) this.emit("interrupted");
    for (let ended = 0; ended <= skipped; ended++) this.emit("turn-end");
  }

  #turnPage(): void {
    this.#earlier = this.#sentences;
    this.#sentences = new Map();
  }

  #enter(phase: Phase): void {
    this.#phase = phase;
    this.#watch();
  }

  /** Starts the clock again whenever it is Alibaba's turn to act. */
  #watch(): void {
    clearTimeout(this.#timer);
    const ours = this.#phase === "idle" || this.#phase === "acting" || (this.#phase === "listening" && this.#byClient);
    if (ours || this.#over) return;
    this.#timer = setTimeout(() => this.#tooLate(), this.#phase === "stopping" ? STOP_LIMIT_MS : SILENCE_LIMIT_MS);
  }

  #tooLate(): void {
    if (this.#phase === "listening" && !this.#noticed && this.#heardBytes < HEARD_BYTES_PER_SECOND / 2) {
      // Only frames that were still on their way when the last turn ended. Nobody spoke.
      this.#heardBytes = 0;
      return this.#enter("idle");
    }
    const stopping = this.#phase === "stopping";
    if (this.#reply) {
      if (!stopping) this.#cancel();
      this.#giveUp(this.#reply);
    }
    if (!stopping) {
      this.#unconfirmed = [];
      this.emit("error", NO_ANSWER);
    }
    this.#endTurn();
  }

  /** Stops waiting for the end of a reply. */
  #giveUp(reply: Reply): void {
    this.#reply = null;
    this.#givenUp.add(reply.id);
    if (reply.begun || !reply.wanted) this.#bill(reply);
  }

  /** The connection is gone, or of no more use. */
  #lost(why: ProviderError): void {
    if (this.#over) return;
    const final = { ...why, fatal: true };
    if (this.#ready) {
      this.#ready(final);
    } else {
      if (this.#reply) this.#giveUp(this.#reply);
      this.emit("error", final);
      if (this.#next) this.#skipped++;
      this.#next = null;
      if (this.#phase !== "idle") this.#endTurn();
      this.emit("closed", why.message);
    }
    void this.close();
  }

  // -- What Alibaba sends -----------------------------------------------------------------------

  #receive(event: ServerEvent): void {
    if (this.#over) return;
    if (this.#phase !== "stopping") this.#watch();
    switch (event.type) {
      case "session.created":
        this.#send("session.update", { session: this.#settings() });
        break;
      case "session.updated":
        this.#ready?.();
        break;
      case "input_audio_buffer.speech_started":
        this.#speechStarted();
        break;
      case "input_audio_buffer.committed":
        this.#committed(event.item_id);
        break;
      case "conversation.item.input_audio_transcription.delta":
        this.#transcript(event.item_id, (event.text ?? "") + (event.stash ?? ""), false);
        break;
      case "conversation.item.input_audio_transcription.completed":
        this.#transcript(event.item_id, event.transcript ?? "", true);
        break;
      case "conversation.item.input_audio_transcription.failed":
        this.emit("error", {
          ...explain(event.error ?? {}), kind: "other", fatal: false,
          message: "Alibaba could not write down what was said. The reply is not affected.",
        });
        break;
      case "response.created":
        this.#created(event.response?.id ?? "");
        break;
      case "response.audio_transcript.delta":
      case "response.audio_transcript.done":
      case "response.audio.delta":
      case "response.function_call_arguments.done":
        if (this.#reply && sameId(event.response_id, this.#reply.id)) this.#output(this.#reply, event);
        break;
      case "response.done":
        this.#done(event.response ?? {});
        break;
      case "error":
        this.#refused(event.error ?? {});
        break;
    }
  }

  /** Alibaba's own detection hears the user. It cancels a running reply by itself. */
  #speechStarted(): void {
    const replying = this.#phase === "queued" || this.#phase === "waiting" || this.#phase === "answering";
    if (replying && !this.#answered) {
      // A pause in the middle of a sentence. The assistant has not said anything, so the turn goes on.
      if (this.#reply) this.#reply.wanted = false;
      return this.#enter("listening");
    }
    this.#stop(true);
    this.#begin("listening");
  }

  #committed(item = ""): void {
    const turn = this.#unconfirmed.shift() ?? this.#sentences;
    turn.set(item, turn.get(item) ?? "");
    if (this.#byClient) {
      if (this.#phase === "queued") this.#askForReply();
      return;
    }
    // Alibaba now replies by itself.
    this.#context.audio += heardTokens(this.#heardBytes);
    this.#heardBytes = 0;
    if (this.#phase === "idle" || this.#phase === "listening") this.#begin("waiting");
    else if (this.#next) this.#next = "waiting";
  }

  /** A transcript can come later than the reply. It must not end up in the turn after it. */
  #transcript(item = "", text: string, final: boolean): void {
    const late = this.#earlier.has(item);
    const turn = late ? this.#earlier : this.#sentences;
    turn.set(item, text);
    if (late && this.#phase !== "idle" && this.#phase !== "stopping") return;
    this.emit("user-transcript", [...turn.values()].filter(Boolean).join(" "), final);
  }

  #created(id: string): void {
    // There is one reply at a time, so an old one that was cancelled is over now, confirmed or not.
    if (this.#reply && !this.#reply.wanted) {
      this.#giveUp(this.#reply);
      if (this.#phase === "stopping") this.#endTurn();
    }
    const wanted = this.#phase === "waiting" || this.#phase === "answering";
    this.#reply = { id, wanted, begun: false, read: { ...this.#context }, saying: "", saidTokens: 0, soundBytes: 0 };
    if (!wanted) return this.#cancel();
    // Messages are answered in order, so nothing can still come about an earlier cancellation.
    this.#cancelling = false;
    this.#enter("answering");
  }

  /** Everything is counted, because it is charged. Only what is still wanted is passed on. */
  #output(reply: Reply, event: ServerEvent): void {
    switch (event.type) {
      case "response.audio_transcript.delta":
        reply.saying += event.delta ?? "";
        if (reply.saying) reply.begun = true;
        if (reply.wanted && event.delta) this.emit("assistant-transcript", reply.saying, false);
        break;
      case "response.audio_transcript.done": {
        const said = event.transcript ?? reply.saying;
        reply.saying = "";
        reply.saidTokens += textTokens(said);
        if (reply.wanted && said) this.emit("assistant-transcript", said, true);
        break;
      }
      case "response.audio.delta": {
        const sound = fromBase64(event.delta ?? "");
        if (sound.byteLength === 0) break;
        reply.begun = true;
        reply.soundBytes += sound.byteLength;
        if (!reply.wanted) break;
        this.#answered = true;
        this.emit("audio", sound);
        break;
      }
      case "response.function_call_arguments.done": {
        const id = event.call_id ?? "";
        reply.begun = true;
        if (!reply.wanted || this.#calls.has(id)) break;
        this.#answered = true;
        this.#calls.set(id, null);
        this.emit("tool-call", toolCall(id, event.name ?? "", event.arguments ?? ""));
        break;
      }
    }
  }

  #done(ending: Ending): void {
    const { id, status, usage } = ending;
    const reply = this.#reply;
    const cancelled = status === "cancelled";
    if (cancelled) this.#cancelling = false;
    // A cancellation without an id is about a reply that never began, because the user went on
    // speaking. It must not end the reply that is running now.
    const running = reply !== null && sameId(id, reply.id) && (Boolean(id) || !cancelled || !reply.wanted);
    if (running) this.#reply = null;
    if (running && (usage || cancelled || reply.begun)) this.#bill(reply, usage);
    else if (!running && usage && !(id && this.#givenUp.has(id))) this.emit("usage", counted(this.#candidate.model, usage));

    if (running || (!id && !reply)) this.#replyEnded(ending);
    if (this.#phase === "queued") this.#askForReply();
  }

  #replyEnded({ status, status_details: details }: Ending): void {
    if (this.#phase === "stopping") return this.#endTurn();
    if (this.#phase !== "waiting" && this.#phase !== "answering") return;
    if (status === "completed") {
      if (this.#calls.size === 0) return this.#endTurn();
      this.#enter("acting");
      this.#returnResults();
    } else if (status === "cancelled") {
      // Only Alibaba's own detection cancels unasked. Before the first word, the turn simply goes on.
      if (!this.#byClient && !this.#answered) this.#enter("listening");
      else this.#stop(true);
    } else {
      const why = explain(details?.error ?? { code: details?.reason ?? "reply_failed" }, ["other", "Alibaba broke off the reply. Try again."]);
      if (why.fatal) return this.#lost(why);
      this.emit("error", why);
      this.#endTurn();
    }
  }

  #refused(fault: Fault): void {
    const why = explain(fault);
    if (this.#ready) return this.#lost(why);
    if (/already has an active response/i.test(fault.message ?? "")) {
      if (this.#phase === "waiting") this.#enter("queued");
      return;
    }
    // Our message ids start with the type of the message. Many errors name no message at all.
    const about = fault.event_id?.replace(/_\d+$/, "");
    if (about ? about === "response.cancel" : this.#cancelling) {
      // The reply had ended before the cancellation arrived. Alibaba calls that an error.
      this.#cancelling = false;
      if (this.#reply && !this.#reply.wanted) {
        this.#giveUp(this.#reply);
        if (this.#phase === "stopping") this.#endTurn();
      }
      return;
    }
    // The official SDK ends the session on every other kind of error.
    if (why.fatal || fault.type !== "invalid_request_error") return this.#lost(why);
    // Whatever it was, there will be no confirmation of it, and no reply to it.
    this.#unconfirmed.shift();
    this.emit("error", why);
    if (this.#phase === "queued" || this.#phase === "waiting") this.#endTurn();
  }

  /** Reports what a reply has cost. Alibaba gives no numbers for one that was cut off. */
  #bill(reply: Reply, numbers?: Usage): void {
    const usage = numbers
      ? counted(this.#candidate.model, numbers)
      : {
        ...usageOf(this.#candidate.model, reply.read, {
          text: reply.saidTokens + textTokens(reply.saying),
          audio: Math.ceil((reply.soundBytes / SPOKEN_BYTES_PER_SECOND) * SPOKEN_TOKENS_PER_SECOND),
        }),
        estimated: true,
      };
    // The next reply reads all of this again, except the sound of the assistant's own voice, and
    // whatever has been added in the meantime.
    this.#context = {
      text: usage.input.text + usage.output.text + this.#context.text - reply.read.text,
      audio: usage.input.audio + this.#context.audio - reply.read.audio,
    };
    this.emit("usage", usage);
  }

  // -- Sending ----------------------------------------------------------------------------------

  #settings(): Record<string, unknown> {
    const { voice, tools, inputFormat, outputFormat, silenceMs } = this.#options;
    return {
      modalities: ["text", "audio"],
      instructions: this.#instructions,
      audio: {
        input: { format: { type: "pcm", sample_rate: inputFormat.sampleRate } },
        output: { voice, format: { type: "pcm", sample_rate: outputFormat.sampleRate } },
      },
      input_audio_transcription: { model: this.#candidate.options["transcription_model"] },
      // Null, not left out: without the field, Alibaba decides when a turn ends.
      turn_detection: this.#byClient
        ? null
        : { type: "server_vad", silence_duration_ms: Math.min(6_000, Math.max(200, Math.round(silenceMs ?? 800))) },
      // Web search is never switched on, because it excludes tools. This model has no `tool_choice`.
      tools: tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })),
    };
  }

  #send(type: string, fields: Record<string, unknown> = {}): void {
    if (this.#over) return;
    this.#socket.send(JSON.stringify({ event_id: `${type}_${++this.#sent}`, type, ...fields }));
  }

  protected override emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    if (!this.#over) super.emit(event, ...args);
  }
}

// ---------------------------------------------------------------------------------------------

/**
 * `candidate.options` holds the `address`, the `transcription_model` and, only to measure whether it
 * is faster, `reply_without_waiting`. DASHSCOPE_REALTIME_URL replaces the whole address, for tests.
 */
export function createQwenProvider(candidate: Candidate, env: Env): VoiceProvider {
  const key = (): string => need(env, "DASHSCOPE_API_KEY");
  const address = (): URL => {
    let text = env["DASHSCOPE_REALTIME_URL"]?.trim();
    if (!text) {
      const workspace = need(env, "DASHSCOPE_WORKSPACE_ID");
      // The key is sent to this address, so a slip in the id must not lead it somewhere else.
      if (!/^[\w-]+$/.test(workspace)) {
        throw new Error("DASHSCOPE_WORKSPACE_ID may only hold letters, digits and hyphens. Copy it again from the workspace details in the Model Studio console.");
      }
      text = String(candidate.options["address"]).replace("{workspace}", workspace);
    }
    const url = new URL(text);
    url.searchParams.set("model", candidate.model);
    return url;
  };

  return {
    id: candidate.id,

    async connect(options: VoiceSessionOptions): Promise<VoiceSession> {
      const session = new QwenSession(candidate, options);
      await session.open(address(), key());
      return session;
    },

    /** Connecting costs nothing, and proves the address, the key and the model. */
    async health(): Promise<ProviderHealth> {
      let socket: WebSocket | null = null;
      let limit: ReturnType<typeof setTimeout> | undefined;
      try {
        const [where, secret] = [address(), key()];
        await new Promise<void>((resolve, reject) => {
          const fail = (why: ProviderError): void => reject(new Error(why.message));
          limit = setTimeout(() => fail(NOT_READY), CONNECT_LIMIT_MS);
          // The first message is a greeting, unless something is wrong.
          socket = dial(where, secret, (event) => (event.error ? fail(explain(event.error)) : resolve()), fail);
        });
        return { ok: true, detail: `The key works, and Alibaba offers ${candidate.model}.` };
      } catch (error) {
        return { ok: false, detail: (error as Error).message };
      } finally {
        clearTimeout(limit);
        if (socket) await hangUp(socket);
      }
    },
  };
}
