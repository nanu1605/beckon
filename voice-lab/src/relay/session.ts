/** One conversation on /lab: the page on one side, the model being tested on the other. */
import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import { candidateStatus, type Env } from "../config.ts";
import type { Catalogue, CommandSet, TestCommand } from "../content/types.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../contract.ts";
import type {
  AudioFormat, Candidate, ClientMessage, ErrorKind, OpenMessage, PriceTable, ProviderError, ProviderUsage, RelayMessage,
  ToolCall, VoiceChoice, VoiceProvider, VoiceSession, VoiceSessionEvents,
} from "../contract.ts";
import { costUsd } from "../cost.ts";
import { buildPrompt } from "../prompt.ts";
import { toolDefinitions } from "../tools.ts";
import { PretendActions } from "./actions.ts";

/** `command`: the test command that is being played now. Only the stand-in looks at it. */
export type ProviderFactory = (candidate: Candidate, env: Env, command: () => TestCommand | undefined) => VoiceProvider;

/** What every session shares. */
export interface LabContext {
  candidates: Candidate[];
  prices: PriceTable;
  catalogue: Catalogue;
  commands: CommandSet;
  env: Env;
  createProvider: ProviderFactory;
  actionDelayMs: () => number;
  /** Milliseconds since 1970. */
  now: () => number;
  log: (line: Record<string, unknown>) => void;
}

const MINUTE = 60_000;
const OPEN_WITHIN_MS = 10_000;
/** A little less than the page waits, so that the owner reads the reason and not just "no answer". */
const CONNECT_WITHIN_MS = 15_000;
/** A forgotten tab must not go on spending money. */
const IDLE_LIMIT_MS = 5 * MINUTE;
/** What lies between the page and the relay may close a connection on which nothing has moved for a minute or two. */
const SIGN_OF_LIFE_MS = MINUTE / 2;
const SESSION_LIMIT_MS = 45 * MINUTE;
/** A model that never stops calling actions would never stop costing money. */
const MOST_CALLS = 20;
/** About a minute of speech: far more than a model needs to connect. */
const EARLY_LIMIT_BYTES = 2_000_000;
const TEXT_LIMIT = 4_000;

/** What the relay knows about one turn, most of it for the log. Times are on `performance.now()`. */
interface Turn {
  n: number;
  userBytes: number;
  replyBytes: number;
  /** The user has finished. Stays null when the model decides that for itself. */
  askedAt: number | null;
  callAt: number | null;
  audioAt: number | null;
  /** The user talked over the reply, and the model said that it has stopped. */
  cutAt: number | null;
  stoppedAt: number | null;
  called: number;
  calls: string[];
  errors: string[];
  costUsd: number;
}

const beingAnswered = (turn: Turn): boolean => turn.askedAt !== null || turn.callAt !== null || turn.audioAt !== null;
const between = (from: number | null, to: number | null): number | null =>
  from === null || to === null ? null : Math.round(to - from);
const audioMs = (bytes: number, format: AudioFormat): number => Math.round((bytes / 2 / format.sampleRate) * 1000);
/** Codes come from outside. In the log they may be nothing more than a code. */
const plainCode = (code: string): string => code.replace(/[^\w.:-]+/g, "_").slice(0, 60);

export class LabSession {
  readonly #id = randomUUID().slice(0, 8);
  readonly #socket: WebSocket;
  readonly #context: LabContext;
  readonly #watch: NodeJS.Timeout;
  readonly #signs: NodeJS.Timeout;
  readonly #actionsUnderWay = new Set<NodeJS.Timeout>();
  /** When the page connected, and later when it asked for a model. */
  #startedAt: number;
  #lastTurnAt = 0;
  #opened: { message: OpenMessage; candidate: Candidate } | null = null;
  #command: TestCommand | undefined;
  #actions: PretendActions;
  #voice: VoiceSession | null = null;
  #connectMs: number | null = null;
  readonly #early: { data: Buffer; binary: boolean }[] = [];
  #earlyBytes = 0;
  /** The turn being answered comes first. While the user talks over a reply, the new turn waits behind it. */
  #turns: Turn[] = [];
  #turnCount = 0;
  #totals = { userBytes: 0, replyBytes: 0, costUsd: 0, errors: [] as string[] };
  #ended = false;

  constructor(socket: WebSocket, context: LabContext) {
    this.#socket = socket;
    this.#context = context;
    this.#actions = new PretendActions(context.catalogue, context.commands, undefined);
    this.#startedAt = context.now();
    this.#watch = setInterval(() => this.#checkLimits(), 250);
    this.#signs = setInterval(() => socket.ping(), SIGN_OF_LIFE_MS);
    socket.on("message", (data, binary) => this.#receive(data as Buffer, binary));
    socket.on("close", () => this.end("page_left"));
    // The close that always follows does the work. Without a listener, a fault here would stop the relay.
    socket.on("error", () => {});
  }

  /** Ends the session on both sides. The page is told the reason, if there is one. */
  end(code: string, reason?: string): void {
    if (this.#ended) return;
    if (reason !== undefined) this.#send({ type: "closed", reason });
    this.#ended = true;
    clearInterval(this.#watch);
    clearInterval(this.#signs);
    for (const timer of this.#actionsUnderWay) clearTimeout(timer);
    if (this.#voice) closeQuietly(this.#voice);
    this.#socket.close();
    for (const turn of [...this.#turns]) this.#finishTurn(turn);
    const { message, candidate } = this.#opened ?? {};
    this.#context.log({
      event: "session", session: this.#id, ended: plainCode(code), candidate: candidate?.id, voice: message?.voice,
      character: message?.character, turn_detection: message?.turns, test: message?.test_id, connect_ms: this.#connectMs,
      seconds: Math.round((this.#context.now() - this.#startedAt) / 1000), turns: this.#turnCount,
      user_ms: audioMs(this.#totals.userBytes, INPUT_FORMAT), reply_ms: audioMs(this.#totals.replyBytes, OUTPUT_FORMAT),
      cost_usd: this.#totals.costUsd, errors: this.#totals.errors,
    });
  }

  #checkLimits(): void {
    const now = this.#context.now();
    const waited = now - this.#startedAt;
    if (!this.#opened) {
      if (waited >= OPEN_WITHIN_MS) this.end("no_open", "The page did not say what to test. Load it again.");
    } else if (!this.#voice) {
      const { name } = this.#opened.candidate;
      const message = `${name} did not answer within ${CONNECT_WITHIN_MS / 1000} seconds. Try again in a moment.`;
      if (waited >= CONNECT_WITHIN_MS) this.#fail({ kind: "timeout", code: "connect_timeout", message, fatal: true });
    } else if (now - this.#lastTurnAt >= IDLE_LIMIT_MS) {
      this.end("idle", "Nobody has spoken for 5 minutes, so the session was ended to save money. Start again when you are ready.");
    } else if (waited >= SESSION_LIMIT_MS) {
      this.end("session_limit", "A session may last 45 minutes, to keep the cost down. Start a new one to go on.");
    }
  }

  // -- From the page --------------------------------------------------------------------------

  #receive(data: Buffer, binary: boolean): void {
    if (this.#ended) return;
    if (this.#opened && !this.#voice) {
      // Speech from the moment before the model is ready is kept and passed on in order (spec 8.4).
      this.#early.push({ data, binary });
      this.#earlyBytes += data.length;
      if (this.#earlyBytes > EARLY_LIMIT_BYTES) this.#refuse("too_early", "Too much was said before the model was ready. Try again.");
      return;
    }
    if (binary && this.#voice) {
      const turn = this.#turns.at(-1);
      if (turn) turn.userBytes += data.length;
      this.#totals.userBytes += data.length;
      this.#tellModel((voice) => voice.sendAudio(data));
      return;
    }
    const message = binary ? null : parse(data);
    if (!this.#voice) {
      if (message?.type === "open") void this.#open(message);
      else this.#refuse("bad_message", "The page has to say what to test before anything else. Load it again.");
      return;
    }
    switch (message?.type) {
      case "speech.start":
        this.#lastTurnAt = this.#context.now();
        this.#play(this.#find(message.test_id) ?? this.#command);
        this.#beginTurn();
        break;
      case "speech.end":
        if (this.#opened?.message.turns === "provider") {
          return this.#complain("The model decides when the user has finished, so speech.end is not used.");
        }
        this.#asked();
        this.#tellModel((voice) => voice.commitUserTurn());
        break;
      case "text": {
        const { text } = message;
        if (typeof text !== "string" || text.trim() === "" || text.length > TEXT_LIMIT) {
          return this.#complain(`Type between 1 and ${TEXT_LIMIT} characters.`);
        }
        this.#asked();
        this.#tellModel((voice) => voice.sendText(text));
        break;
      }
      case "interrupt": {
        const heardMs = Number.isFinite(message.heard_ms) ? Math.max(0, message.heard_ms) : 0;
        const turn = this.#turns[0];
        // A reply that has fully arrived and is only still playing has nothing left to hold back.
        if (turn && beingAnswered(turn)) turn.cutAt ??= performance.now();
        this.#tellModel((voice) => voice.cancelReply(heardMs));
        break;
      }
      case "close":
        this.end("page_closed");
        break;
      case "open":
        this.#complain("This session is already open.");
        break;
      default:
        this.#complain("The lab server did not understand a message from the page. Load the page again.");
    }
  }

  async #open(message: OpenMessage): Promise<void> {
    const { candidates, catalogue, commands, env, createProvider, now } = this.#context;
    const candidate = candidates.find((c) => c.id === message.candidate);
    const command = this.#find(message.test_id);
    if (!candidate) return this.#refuse("unknown_candidate", "The lab server does not know this model. Load the page again.");
    const { missing } = candidateStatus(candidate, env);
    if (missing.length > 0) {
      const needed = missing.join(" and ");
      return this.#refuse("missing_key", `${candidate.name} needs ${needed}. Set it on the server, then start the lab again.`, "auth");
    }
    const chosen = candidate.voices.find((v) => v.id === message.voice);
    if (!chosen) {
      return this.#refuse("unknown_voice", `${candidate.name} has no voice with this name. Choose one from the list.`);
    }
    if (message.test_id !== undefined && !command) {
      return this.#refuse("unknown_test", "commands.yaml has no command with this id. Load the page again.");
    }
    if (
      (message.character !== "sterling" && message.character !== "vesper") || (message.turns !== "client" && message.turns !== "provider") ||
      !Number.isFinite(message.silence_ms) || message.silence_ms < 0 || message.silence_ms > 10_000 ||
      typeof message.address !== "string" || message.address.length > 60
    ) {
      return this.#refuse("bad_message", "The page sent settings that the lab server cannot use. Load the page again.");
    }

    // Only now, because the log repeats these and may hold nothing but known names.
    this.#opened = { message, candidate };
    this.#play(command);
    this.#startedAt = now();
    const startedAt = performance.now();
    try {
      const voice = await createProvider(candidate, env, () => this.#command).connect({
        ...promptFor(message, chosen, commands, command, new Date(now()), candidate.options["first_words"] !== undefined),
        voice: message.voice,
        tools: toolDefinitions(catalogue),
        inputFormat: INPUT_FORMAT,
        outputFormat: OUTPUT_FORMAT,
        turnDetection: message.turns,
        address: message.address.trim(),
        ...(message.turns === "provider" ? { silenceMs: message.silence_ms } : {}),
      });
      // The page may have left, or lost patience, in the meantime.
      if (this.#ended) return closeQuietly(voice);
      this.#voice = voice;
      this.#connectMs = Math.round(performance.now() - startedAt);
      this.#lastTurnAt = now();
      this.#listen(voice);
      this.#send({ type: "ready", candidate: candidate.id, model: candidate.model, voice: message.voice, connect_ms: this.#connectMs });
      for (const { data, binary } of this.#early.splice(0)) this.#receive(data, binary);
    } catch (error) {
      this.#fail(asProviderError(error));
    }
  }

  #find(test_id: string | undefined): TestCommand | undefined {
    return this.#context.commands.commands.find((c) => c.id === test_id);
  }

  /** From here on the pretend PC gives this command's prepared answers, from the first one on. */
  #play(command: TestCommand | undefined): void {
    this.#command = command;
    this.#actions = new PretendActions(this.#context.catalogue, this.#context.commands, command);
  }

  /** Adapters talk over a network that can be gone at any moment. A fault there ends this session, not the relay. */
  #tellModel(what: (voice: VoiceSession) => void): void {
    if (!this.#voice || this.#ended) return;
    try {
      what(this.#voice);
    } catch (error) {
      this.#fail(asProviderError(error));
    }
  }

  // -- From the model -------------------------------------------------------------------------

  #listen(voice: VoiceSession): void {
    const on = <E extends keyof VoiceSessionEvents>(event: E, run: (...args: VoiceSessionEvents[E]) => void): void =>
      voice.on(event, (...args) => {
        if (!this.#ended) run(...args);
      });

    on("audio", (frame) => {
      const turn = this.#turns[0] ?? this.#beginTurn();
      // The page went quiet when the user spoke. What is still arriving of that reply must not start it again.
      if (turn.cutAt !== null && turn.stoppedAt === null) return;
      turn.audioAt ??= performance.now();
      turn.replyBytes += frame.byteLength;
      this.#totals.replyBytes += frame.byteLength;
      this.#sendAudio(frame);
    });
    on("user-transcript", (text, final) => this.#send({ type: "caption", who: "user", text, final }));
    on("assistant-transcript", (text, final) => this.#send({ type: "caption", who: "assistant", text, final }));
    on("first-words", (ms) => this.#send({ type: "first.words", ms }));
    on("tool-call", (call) => this.#runAction(call));
    on("usage", (usage) => this.#countUsage(usage));
    on("interrupted", () => {
      const turn = this.#turns[0];
      if (turn && turn.cutAt !== null) turn.stoppedAt ??= performance.now();
      this.#send({ type: "interrupted" });
    });
    on("turn-end", () => {
      this.#lastTurnAt = this.#context.now();
      this.#send({ type: "turn.end" });
      const turn = this.#turns[0];
      if (turn) this.#finishTurn(turn);
    });
    on("error", (error) => (error.fatal ? this.#fail(error) : this.#report(error)));
    on("closed", (reason) => this.end("model_left", this.#withoutKeys(reason)));
  }

  #runAction(call: ToolCall): void {
    const startedAt = performance.now();
    const turn = this.#turns[0] ?? this.#beginTurn();
    turn.callAt ??= startedAt;
    if (++turn.called > MOST_CALLS) {
      const message = `The model called ${MOST_CALLS} actions for one request and went on, so it was stopped. Ask again in smaller steps.`;
      return this.#fail({ kind: "other", code: "too_many_steps", message, fatal: true });
    }
    const id = this.#actions.idFor(call.name);
    const action = id ?? call.name;
    this.#send({ type: "tool.call", call_id: call.callId, action, args: call.arguments });
    // Chosen now and not after the wait, because two calls at once must get their answers in order.
    const result = this.#actions.answer(call);
    const timer = setTimeout(() => {
      this.#actionsUnderWay.delete(timer);
      turn.calls.push(`${id ?? "unknown"}:${result.code}`);
      this.#send({ type: "tool.result", call_id: call.callId, action, result, took_ms: Math.round(performance.now() - startedAt) });
      this.#tellModel((voice) => voice.sendToolResult(call.callId, result));
    }, this.#context.actionDelayMs());
    this.#actionsUnderWay.add(timer);
  }

  #countUsage(usage: ProviderUsage): void {
    let cost = 0;
    try {
      cost = costUsd(usage, this.#context.prices);
      if (!Number.isFinite(cost)) throw new Error(`The usage reported for ${usage.model} cannot be added up.`);
    } catch (error) {
      // A cost that is silently too low would set the plan limits too high (spec 6.6).
      cost = 0;
      const message = `${(error as Error).message} The cost shown is too low until this is put right in prices.json.`;
      this.#report({ kind: "other", code: "no_price", message, fatal: false });
    }
    const turn = this.#turns[0];
    if (turn) turn.costUsd += cost;
    this.#totals.costUsd += cost;
    this.#send({ type: "usage", usage, cost_usd: cost });
  }

  // -- Turns, as the log counts them ----------------------------------------------------------

  #beginTurn(): Turn {
    // With the model's own turn detection, a cough gets no answer. That turn is over when the next one starts.
    for (const old of this.#turns.filter((t) => !beingAnswered(t))) this.#finishTurn(old);
    const turn: Turn = {
      n: ++this.#turnCount, userBytes: 0, replyBytes: 0, askedAt: null, callAt: null, audioAt: null, cutAt: null, stoppedAt: null,
      called: 0, calls: [], errors: [], costUsd: 0,
    };
    this.#turns.push(turn);
    return turn;
  }

  /** The user has finished, so the model works on this turn now. Whatever came before is over. */
  #asked(): void {
    this.#lastTurnAt = this.#context.now();
    const turn = this.#turns.at(-1) ?? this.#beginTurn();
    for (const old of this.#turns.filter((t) => t !== turn)) this.#finishTurn(old);
    turn.askedAt = performance.now();
  }

  #finishTurn(turn: Turn): void {
    this.#turns = this.#turns.filter((t) => t !== turn);
    this.#context.log({
      event: "turn", session: this.#id, turn: turn.n, user_ms: audioMs(turn.userBytes, INPUT_FORMAT),
      first_call_ms: between(turn.askedAt, turn.callAt), first_audio_ms: between(turn.askedAt, turn.audioAt),
      reply_ms: audioMs(turn.replyBytes, OUTPUT_FORMAT), stop_ms: between(turn.cutAt, turn.stoppedAt),
      calls: turn.calls, cost_usd: turn.costUsd, errors: turn.errors,
    });
  }

  // -- Faults ---------------------------------------------------------------------------------

  #report({ kind, code, message, fatal }: ProviderError): void {
    if (this.#ended) return;
    const error = { kind, code: this.#withoutKeys(code), message: this.#withoutKeys(message), fatal };
    this.#turns[0]?.errors.push(plainCode(error.code));
    this.#totals.errors.push(plainCode(error.code));
    this.#send({ type: "error", error });
  }

  #fail(error: ProviderError): void {
    this.#report({ ...error, fatal: true });
    this.end(this.#withoutKeys(error.code), this.#withoutKeys(error.message));
  }

  #refuse(code: string, message: string, kind: ErrorKind = "other"): void {
    this.#fail({ kind, code, message, fatal: true });
  }

  /** A fault of the page that the session survives. */
  #complain(message: string): void {
    this.#report({ kind: "protocol", code: "bad_message", message, fatal: false });
  }

  /** A provider's own message may repeat the key or the workspace it was given. */
  #withoutKeys(text: string): string {
    for (const name of this.#opened?.candidate.needs ?? []) {
      const secret = this.#context.env[name]?.trim();
      if (secret) text = text.replaceAll(secret, "(hidden)");
    }
    return text;
  }

  #send(message: RelayMessage): void {
    if (this.#socket.readyState === this.#socket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  #sendAudio(frame: Uint8Array): void {
    if (this.#socket.readyState === this.#socket.OPEN) this.#socket.send(frame);
  }
}

function parse(data: Buffer): ClientMessage | null {
  try {
    const message = JSON.parse(data.toString("utf8")) as ClientMessage | null;
    return typeof message === "object" ? message : null;
  } catch {
    return null;
  }
}

/** Closing can fail when the connection is already gone, and then there is nothing left to do. */
function closeQuietly(voice: VoiceSession): void {
  void (async (): Promise<void> => voice.close())().catch(() => {});
}

/** Adapters throw either a finished `ProviderError` or an ordinary `Error`. */
function asProviderError(error: unknown): ProviderError {
  const { kind, code, message } = (error ?? {}) as Partial<Record<keyof ProviderError, unknown>>;
  return {
    kind: typeof kind === "string" ? (kind as ErrorKind) : "other",
    code: typeof code === "string" ? code : "adapter_fault",
    message: typeof message === "string" && message !== "" ? message : "The model could not be reached. Try again in a moment.",
    fatal: true,
  };
}

/**
 * The full prompt a user would get, with an invented user and PC. A test happens at the fixed moment
 * of `commands.yaml`, so that "today" and "at four" have one right answer. Live talk happens now.
 */
function promptFor(
  open: OpenMessage, voice: VoiceChoice, commands: CommandSet, command: TestCommand | undefined, now: Date, acknowledged: boolean,
): ReturnType<typeof buildPrompt> {
  const { time_zone, city } = commands.now;
  const [date = "", time = ""] = now.toLocaleString("sv-SE", { timeZone: time_zone, dateStyle: "short", timeStyle: "short" }).split(" ");
  const live = { date, time, weekday: now.toLocaleDateString("en-GB", { timeZone: time_zone, weekday: "long" }) };
  const moment = command ? commands.now : live;
  return buildPrompt({
    character: open.character,
    address: open.address.trim(),
    user_name: "Kiran",
    humour: "Light",
    hindi_script: voice.hindi_script ?? "Roman letters",
    date: `${moment.weekday}, ${moment.date}`,
    time: moment.time,
    time_zone,
    city,
    pc_name: "Office-PC",
    pc_online: true,
    foreground_app: "",
    plan: "Standard",
    minutes_left: 14,
    memory: [],
    summary: command?.before ?? "",
    task: "",
    acknowledged,
  });
}
