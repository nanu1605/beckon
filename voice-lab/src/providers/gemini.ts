/**
 * Candidate B: Gemini Live 1, through Google's own package.
 *
 * Four things about this API explain most of what is below. They come from Google's reference
 * (https://ai.google.dev/api/live) and from recorded sessions with this model.
 *   - Nothing Google sends names the turn it belongs to. Only the order tells.
 *   - There is no message that cancels a reply. The start of new activity from the user stops it.
 *   - `turnComplete` comes when the reply should have been heard to its end, not when the last sound
 *     was sent. A long silence before it is normal.
 *   - Usage is reported once a turn, for that turn alone. With a tool call it is still one report,
 *     which counts the whole conversation twice because the model read it twice.
 */
import {
  Behavior, GoogleGenAI, InteractionStatus, Live, MediaModality, Modality, ThinkingLevel, TurnCompleteReason,
  type FunctionCall, type LiveConnectConfig, type LiveServerContent, type LiveServerMessage, type ModalityTokenCount,
  type Schema, type Session, type UsageMetadata,
} from "@google/genai";
import { WebSocket, type ClientOptions } from "ws";
import { fromBase64, toBase64 } from "../audio/pcm.ts";
import { need, type Env } from "../config.ts";
import type {
  AudioFormat, Candidate, ErrorKind, ProviderError, ProviderHealth, ProviderUsage, ToolResult, VoiceProvider, VoiceSession,
  VoiceSessionEvents, VoiceSessionOptions,
} from "../contract.ts";
import { noUsage, SessionEmitter } from "./emitter.ts";

/** A little less than the 15 seconds the relay waits, so that the owner reads the reason. */
const CONNECT_MS = 14_000;
const SILENCE_MS = 20_000;
/** How long a stopped reply may take to be confirmed. */
const STOP_MS = 1_000;
const GOODBYE_MS = 1_000;
/** What Google counts for a second of sound, in either direction. */
const TOKENS_PER_SECOND = 25;
/** Silent thinking in recorded turns came to between 32 and 258 tokens. */
const THINKING_TOKENS = 250;

/**
 * Asked for in words and not with a language code, because the assistant moves between English and
 * Hindi. Google warns that its voices may then lean towards American English all the same.
 */
const ACCENT = "ACCENT: Speak English with a British accent, as heard in London, and Hindi as a native speaker of Hindi would.";

const LEVELS: Record<string, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL, low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH,
};

/**
 * `candidate.options` may hold `thinking_level` (minimal, low, medium or high; Google's default is
 * minimal) and `address`, which tests use to put a stand-in in Google's place.
 */
export function createGeminiProvider(candidate: Candidate, env: Env): VoiceProvider {
  const { thinking_level, address } = candidate.options as { thinking_level?: string; address?: string };
  const newClient = (): Client => new Client({
    apiKey: need(env, "GEMINI_API_KEY"),
    // Said outright, so that a stray variable on the server cannot switch to another Google service.
    enterprise: false,
    httpOptions: { apiVersion: "v1beta", ...(address ? { baseUrl: address } : {}) },
  });

  return {
    id: candidate.id,

    async connect(options: VoiceSessionOptions): Promise<VoiceSession> {
      const level = thinking_level ? LEVELS[String(thinking_level).toLowerCase()] : undefined;
      if (thinking_level && !level) throw new Error("thinking_level in candidates.json must be minimal, low, medium or high.");
      // Above the lowest level Google only takes tools that do not hold up the conversation.
      const blocking = !level || level === ThinkingLevel.MINIMAL;

      const client = newClient();
      let session: GeminiSession | undefined;
      const failed = Promise.withResolvers<never>();
      const fail = (problem: ProviderError): void => failed.reject(asError(problem));
      const timer = setTimeout(() => fail(NOT_READY), CONNECT_MS);
      try {
        const live = await Promise.race([
          failed.promise,
          client.live.connect({
            model: candidate.model,
            config: setup(options, level, blocking),
            callbacks: {
              onmessage: (message) => session?.receive(message),
              onerror: (event) => fail(explainFault(event.error)),
              onclose: (event) => {
                fail(explain(event.code, event.reason));
                session?.lost(event.code, event.reason);
              },
            },
          }),
        ]);
        session = new GeminiSession(live, client.socket!, candidate.model, options, blocking);
        return session;
      } catch (error) {
        client.socket?.terminate();
        throw asError(explainFault(error));
      } finally {
        clearTimeout(timer);
      }
    },

    /** Asks for the model's description, which needs a working key and costs nothing. */
    async health(): Promise<ProviderHealth> {
      try {
        await newClient().models.get({ model: candidate.model, config: { httpOptions: { timeout: CONNECT_MS } } });
        return { ok: true, detail: `The key works and Google offers ${candidate.model}.` };
      } catch (error) {
        return { ok: false, detail: explainFault(error).message };
      }
    },
  };
}

/**
 * Google's client, except that its socket can be reached. The package keeps it to itself, so a
 * connection whose setup is never answered, or a goodbye that is not returned, would stay open.
 */
class Client extends GoogleGenAI {
  socket: WebSocket | null = null;

  override readonly live: Live = new Live(this.apiClient, { addAuthHeaders: () => Promise.resolve() }, {
    create: (url, headers, on) => {
      const options: ClientOptions & { closeTimeout: number } = { headers, closeTimeout: GOODBYE_MS };
      const socket = new WebSocket(url, options);
      socket.onopen = on.onopen;
      socket.onmessage = on.onmessage;
      socket.onerror = on.onerror;
      socket.onclose = on.onclose;
      this.socket = socket;
      return { connect: () => {}, send: (text) => socket.send(text), close: () => socket.close(1000) };
    },
  });
}

function setup(options: VoiceSessionOptions, level: ThinkingLevel | undefined, blocking: boolean): LiveConnectConfig {
  const functionDeclarations = options.tools.map(({ name, description, parameters }) => ({
    name,
    description,
    // A blocking tool holds the model back until the result is in, so that it cannot speak of success before (spec 7.6).
    behavior: blocking ? Behavior.BLOCKING : Behavior.NON_BLOCKING,
    // Google wants the field left out when there is nothing in it. The package turns `object` into `OBJECT`.
    ...(Object.keys(parameters.properties ?? {}).length > 0 ? { parameters: parameters as unknown as Schema } : {}),
  }));
  // `disabled` has to stand alone: Google refuses it together with a silence length.
  const detection =
    options.turnDetection === "client" ? { disabled: true } : options.silenceMs === undefined ? null : { silenceDurationMs: options.silenceMs };
  return {
    responseModalities: [Modality.AUDIO],
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voice } } },
    systemInstruction: { parts: [{ text: `${options.instructions}\n\n${ACCENT}` }] },
    ...(level ? { thinkingConfig: { thinkingLevel: level } } : {}),
    ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
    ...(detection ? { realtimeInputConfig: { automaticActivityDetection: detection } } : {}),
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // Without this Google ends a session after 15 minutes. With it, a connection lasts about an hour.
    // Its own settings drop nothing before about 100,000 tokens, so every turn pays for the whole talk.
    contextWindowCompression: { slidingWindow: {} },
  };
}

interface Turn {
  /** How often the model was asked to go on: for the question, and again after each round of tool results. */
  asks: number;
  /** Something of the answer has arrived. */
  answered: boolean;
  /** What the user said. The second part is a guess that Google still replaces. */
  heard: string;
  hearing: string;
  /** What the assistant has said since its last finished sentence. */
  saying: string;
  audioBytes: number;
  /** What it cost: not known yet, reported by Google, or estimated because Google's numbers did not come. */
  bill: "open" | "reported" | "estimated";
  /** "turn-end" has been sent. */
  ended: boolean;
}

/** A reply that was given up. Its last messages can still arrive, and must not pass for the next reply. */
interface GivenUp {
  /** The turn it answered. Null when Google dropped an answer that had not begun. */
  turn: Turn | null;
  /** Google has said that it stopped. */
  confirmed: boolean;
  /** On `performance.now()`. Google ends a stopped reply right after stopping it, so what comes later is about something newer. */
  until: number;
}

class GeminiSession extends SessionEmitter implements VoiceSession {
  readonly #live: Session;
  readonly #socket: WebSocket;
  readonly #model: string;
  readonly #input: AudioFormat;
  readonly #output: AudioFormat;
  /** The app says when the user has finished, not Google. */
  readonly #manual: boolean;
  readonly #blocking: boolean;
  /** About four characters to a token. The model reads all of it again every time it is asked. */
  readonly #promptTokens: number;

  #turn: Turn | null = null;
  #givenUp: GivenUp | null = null;
  /** Google has been told that the user is speaking. */
  #activity = false;
  /** Tool calls the model is waiting for. */
  readonly #calls = new Map<string, { name: string; result: ToolResult | null }>();
  #notes: string[] = [];
  #sentBytes = 0;
  #receivedBytes = 0;
  /** On `performance.now()`: when the user will have heard everything that has arrived. */
  #playedUntil = 0;
  #silenceTimer: NodeJS.Timeout | undefined;
  #stopTimer: NodeJS.Timeout | undefined;
  #leaving = false;
  #closed = false;

  constructor(live: Session, socket: WebSocket, model: string, options: VoiceSessionOptions, blocking: boolean) {
    super();
    this.#live = live;
    this.#socket = socket;
    this.#model = model;
    this.#input = options.inputFormat;
    this.#output = options.outputFormat;
    this.#manual = options.turnDetection === "client";
    this.#blocking = blocking;
    this.#promptTokens = Math.ceil((options.instructions.length + JSON.stringify(options.tools).length) / 4);
  }

  // -- From the app ---------------------------------------------------------------------------

  sendAudio(frame: Uint8Array): void {
    if (this.#closed) return;
    if (this.#manual) {
      // The user goes on speaking before the answer is over.
      if (this.#turn?.asks) this.cancelReply(0);
      this.#startActivity();
    }
    this.#turn ??= newTurn();
    this.#sentBytes += frame.byteLength;
    this.#live.sendRealtimeInput({ audio: { data: toBase64(frame), mimeType: `audio/pcm;rate=${this.#input.sampleRate}` } });
    if (!this.#manual && !this.#turn.asks) this.#watch();
  }

  commitUserTurn(): void {
    if (this.#closed || !this.#manual || this.#turn?.asks) return;
    this.#endStopped();
    // Without a word from the user there is nothing to ask. An activity that only served to stop a
    // reply stays open for the next words, because closing it would ask the model to answer silence.
    if (!this.#turn) return this.emit("turn-end");
    this.#activity = false;
    this.#live.sendRealtimeInput({ activityEnd: {} });
    this.#asked(this.#turn);
  }

  sendText(text: string): void {
    if (this.#closed) return;
    // Google stops a reply for typed words too.
    if (this.#turn?.asks) this.#giveUp(false);
    this.#endStopped();
    if (this.#activity) {
      this.#activity = false;
      this.#live.sendRealtimeInput({ activityEnd: {} });
    }
    this.#turn ??= newTurn();
    this.#live.sendClientContent({ turns: [{ role: "user", parts: [{ text }] }], turnComplete: true });
    this.#asked(this.#turn);
  }

  sendToolResult(callId: string, result: ToolResult): void {
    const call = this.#calls.get(callId);
    // The user has interrupted in the meantime, and Google no longer wants the answer.
    if (this.#closed || !call) return;
    call.result = result;
    this.#answerCalls();
  }

  /**
   * Google cannot be told how much was heard: the model will believe that all it had sent was.
   * With Google's own turn detection there is nothing to send either. The user's voice stops the
   * reply there, and until it does, the rest of the reply is dropped here.
   */
  cancelReply(_heardMs: number): void {
    if (this.#closed || !this.#turn?.asks) return;
    if (this.#manual) this.#startActivity();
    this.#giveUp(false);
  }

  updateContext(text: string): void {
    this.#notes.push(text);
    this.#sendNotes();
  }

  close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#silenceTimer);
    clearTimeout(this.#stopTimer);
    return new Promise((resolve) => {
      if (this.#socket.readyState === WebSocket.CLOSED) return resolve();
      this.#socket.once("close", () => resolve());
      this.#live.close();
    });
  }

  /** One answer for all calls: Google starts speaking after the first answer and drops the others. */
  #answerCalls(): void {
    const calls = [...this.#calls];
    if (calls.length === 0 || calls.some(([, { result }]) => !result)) return;
    this.#calls.clear();
    this.#live.sendToolResponse({ functionResponses: calls.map(([id, { name, result }]) => ({ id, name, response: { ...result } })) });
    if (this.#turn?.asks) this.#asked(this.#turn);
  }

  /** The start of activity is also the only thing that stops a reply. */
  #startActivity(): void {
    if (this.#activity) return;
    this.#activity = true;
    this.#live.sendRealtimeInput({ activityStart: {} });
  }

  /** Only between turns, because words sent in this way stop a reply that is under way. */
  #sendNotes(): void {
    if (this.#closed || this.#notes.length === 0 || this.#turn || this.#givenUp?.turn?.ended === false) return;
    const turns = this.#notes.splice(0).map((text) => ({ role: "user", parts: [{ text }] }));
    this.#live.sendClientContent({ turns, turnComplete: false });
  }

  // -- From Google ----------------------------------------------------------------------------

  /** One message can carry several things at once, so each is looked for. */
  receive(message: LiveServerMessage): void {
    if (this.#closed) return;
    const content = message.serverContent ?? {};
    const calls = message.toolCall?.functionCalls ?? [];
    const sounds = (content.modelTurn?.parts ?? []).flatMap(({ inlineData }) => (inlineData?.data ? [fromBase64(inlineData.data)] : []));
    // The model writes this when it chooses not to answer. Nobody said it.
    const words = (content.outputTranscription?.text ?? "").replace(/^\s*<no speech>\s*$/, "");

    if (content.interrupted) this.#onInterrupted();
    this.#onUserWords(content);

    const output = calls.length > 0 || sounds.length > 0;
    if (this.#hasMovedOn(output, words)) this.#forget();
    if (!this.#manual && !this.#givenUp && (output || words)) {
      // Google alone knows when the user has finished. Its answer is the sign.
      this.#turn ??= newTurn();
      this.#turn.asks ||= 1;
    }
    const turn = this.#turn;
    if (turn?.asks && !this.#givenUp) {
      if (output || words) turn.answered = true;
      if (words) {
        turn.saying += words;
        this.emit("assistant-transcript", turn.saying.trim(), false);
      }
      for (const sound of sounds) this.#play(turn, sound);
      if (content.generationComplete || calls.length > 0) this.#endSentence(turn);
      this.#onCalls(calls);
    }

    if (message.toolCallCancellation) {
      for (const id of message.toolCallCancellation.ids ?? []) this.#calls.delete(id);
      this.#answerCalls();
    }
    if (message.usageMetadata) this.#onUsage(message.usageMetadata);
    // Above the lowest thinking level the model can finish a sentence and go on working.
    if (content.turnComplete && content.interactionStatus !== InteractionStatus.IN_PROGRESS) this.#onTurnComplete(content.turnCompleteReason);
    if (message.goAway) {
      this.#leaving = true;
      if (!this.#turn && this.#givenUp?.turn?.ended !== false) this.#leave(HOUR_IS_UP);
    }
    this.#watch();
  }

  /** The connection has ended, whoever ended it. */
  lost(code: number, words: string): void {
    if (this.#closed) return;
    this.#settle();
    const problem = explain(code, words);
    if (this.#turn) this.#endTurn(problem);
    else if (!isGoodbye(code, words)) this.emit("error", problem);
    this.#leave(problem.message);
  }

  #onUserWords({ inputTranscription, interimInputTranscription }: LiveServerContent): void {
    const turn = this.#turn ?? this.#givenUp?.turn;
    if (!turn || turn.ended || (!inputTranscription?.text && !interimInputTranscription?.text)) return;
    turn.heard += inputTranscription?.text ?? "";
    turn.hearing = interimInputTranscription?.text ?? "";
    this.emit("user-transcript", (turn.heard + turn.hearing).trim(), false);
  }

  #play(turn: Turn, sound: Uint8Array): void {
    // A reply can open with a few empty bytes, which would make the model look faster than it is.
    if (turn.audioBytes === 0 && sound.length <= 4 && sound.every((byte) => byte === 0)) return;
    if (this.#turn !== turn) return;
    turn.audioBytes += sound.length;
    this.#receivedBytes += sound.length;
    this.#playedUntil = Math.max(this.#playedUntil, performance.now()) + 1000 * seconds(sound.length, this.#output);
    this.emit("audio", sound);
  }

  #onCalls(calls: FunctionCall[]): void {
    // All are noted before any is announced, because a result can come back at once.
    for (const { id, name } of calls) this.#calls.set(id ?? "", { name: name ?? "", result: null });
    for (const { id = "", name = "", args = {} } of calls) {
      if (this.#calls.has(id)) this.emit("tool-call", { callId: id, name, arguments: args });
    }
  }

  #onUsage(usage: UsageMetadata): void {
    const turn = this.#givenUp ? this.#givenUp.turn : this.#turn;
    if (turn?.bill === "estimated") return;
    if (turn) turn.bill = "reported";
    this.emit("usage", toUsage(this.#model, usage));
  }

  #onInterrupted(): void {
    const givenUp = this.#givenUp;
    if (givenUp) {
      if (givenUp.turn?.ended === false && !givenUp.confirmed) this.emit("interrupted");
      givenUp.confirmed = true;
      givenUp.until = soon();
    } else if (this.#turn?.answered) {
      this.#giveUp(true); // Google has heard the user by itself.
    } else {
      // About a reply that had not begun, or that is over here while Google thought it was still playing.
      this.#givenUp = { turn: null, confirmed: true, until: soon() };
    }
  }

  #onTurnComplete(reason: TurnCompleteReason | undefined): void {
    if (this.#givenUp) return this.#forget();
    // Before the question is out, this is the end of something older. With calls open, the model will speak again.
    if (!this.#turn || (this.#manual && !this.#turn.asks) || this.#calls.size > 0) return;
    this.#endTurn(reason && !NOT_A_FAULT.has(reason) ? heldBack(reason) : undefined);
  }

  // -- Turns ----------------------------------------------------------------------------------

  #asked(turn: Turn): void {
    turn.asks++;
    this.#watch();
  }

  #endTurn(problem?: ProviderError): void {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = null;
    clearTimeout(this.#silenceTimer);
    // Should Google's numbers still come after an estimate, they are known by this.
    if (turn.bill === "open") this.#givenUp = { turn, confirmed: true, until: 0 };
    this.#estimate(turn);
    this.#end(turn, problem);
  }

  /** The reply under way is over for the user. Google gets a moment to confirm and to say what it cost. */
  #giveUp(confirmed: boolean): void {
    this.#settle();
    this.#givenUp = { turn: this.#turn, confirmed, until: soon() };
    this.#turn = null;
    this.#playedUntil = 0;
    // Google withdraws blocking calls when the user interrupts, and still wants the results of others.
    if (this.#blocking) this.#calls.clear();
    clearTimeout(this.#silenceTimer);
    this.#stopTimer = setTimeout(() => this.#settle(), STOP_MS);
    if (confirmed) this.emit("interrupted");
  }

  /** At the latest when the next question goes out, because turns end in the order in which they began. */
  #endStopped(givenUp = this.#givenUp): void {
    if (!givenUp?.turn || givenUp.turn.ended) return;
    // With its own turn detection Google was never told to stop, so its silence says nothing about how fast it is.
    if (!givenUp.confirmed && this.#manual) this.emit("interrupted");
    this.#end(givenUp.turn);
  }

  /** Google has said everything about the reply that was given up, or has had time enough. */
  #settle(givenUp = this.#givenUp): void {
    clearTimeout(this.#stopTimer);
    if (givenUp?.turn) this.#estimate(givenUp.turn);
    this.#endStopped(givenUp);
  }

  /** Whatever comes from now on is about something newer. */
  #forget(): void {
    const givenUp = this.#givenUp;
    this.#givenUp = null;
    this.#settle(givenUp);
  }

  /** Whether Google is done with the reply that was given up, and talks about something newer. */
  #hasMovedOn(output: boolean, words: string): boolean {
    if (!this.#givenUp) return false;
    const { turn, confirmed, until } = this.#givenUp;
    const late = turn?.ended !== false && performance.now() >= until;
    // Our own signal stops the model. What comes after the next question and after the wait is new.
    if (this.#manual) return Boolean(this.#turn?.asks) && (late || (confirmed && (output || words !== "")));
    // Here only the user's voice stops it. The last words of the old reply can trail in after that.
    return confirmed && (late || output);
  }

  #end(turn: Turn, problem?: ProviderError): void {
    turn.ended = true;
    this.#endSentence(turn);
    const heard = (turn.heard + turn.hearing).trim();
    if (heard) this.emit("user-transcript", heard, true);
    this.#sendNotes();
    if (problem) this.emit("error", problem);
    this.emit("turn-end");
    if (this.#leaving && !this.#turn && !this.#closed) this.#leave(HOUR_IS_UP);
  }

  #endSentence(turn: Turn): void {
    const text = turn.saying.trim();
    turn.saying = "";
    if (text) this.emit("assistant-transcript", text, true);
  }

  /** Gives a turn up when Google has the word and stays silent for too long. */
  #watch(): void {
    clearTimeout(this.#silenceTimer);
    const turn = this.#turn;
    if (this.#closed || !turn || (turn.asks ? this.#calls.size > 0 : this.#manual)) return;
    const stillPlaying = Math.max(0, this.#playedUntil - performance.now());
    this.#silenceTimer = setTimeout(() => this.#endTurn(NO_ANSWER), stillPlaying + SILENCE_MS);
  }

  /**
   * For a reply that ended without Google's numbers. High rather than low where it has to guess:
   * nothing counts as cached, though most of a long conversation would be.
   */
  #estimate(turn: Turn): void {
    if (turn.asks === 0 || turn.bill !== "open") return;
    turn.bill = "estimated";
    const before = seconds(this.#sentBytes, this.#input) + seconds(this.#receivedBytes - turn.audioBytes, this.#output);
    const usage = noUsage(this.#model);
    usage.input.text = this.#promptTokens * turn.asks;
    usage.input.audio = Math.ceil(before * TOKENS_PER_SECOND) * turn.asks;
    usage.output.text = THINKING_TOKENS;
    usage.output.audio = Math.ceil(seconds(turn.audioBytes, this.#output) * TOKENS_PER_SECOND);
    this.emit("usage", { ...usage, estimated: true });
  }

  #leave(reason: string): void {
    this.emit("closed", reason);
    void this.close();
  }

  /** Whoever closes a session wants to hear nothing more of it. */
  protected override emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    if (!this.#closed) super.emit(event, ...args);
  }
}

const newTurn = (): Turn => ({ asks: 0, answered: false, heard: "", hearing: "", saying: "", audioBytes: 0, bill: "open", ended: false });
const seconds = (bytes: number, format: AudioFormat): number => bytes / 2 / format.sampleRate;
const soon = (): number => performance.now() + STOP_MS;

// -- Usage --------------------------------------------------------------------------------------

function toUsage(model: string, usage: UsageMetadata): ProviderUsage {
  // What the lists leave unexplained goes where it costs more.
  const prompt = split(usage.promptTokensDetails, usage.promptTokenCount, "audio");
  const cached = split(usage.cacheTokensDetails, usage.cachedContentTokenCount, "text");
  const reply = split(usage.responseTokensDetails, usage.responseTokenCount, "audio");
  return {
    model,
    input: {
      // The prompt count includes the cached part.
      text: Math.max(0, prompt.text - cached.text) + (usage.toolUsePromptTokenCount ?? 0),
      audio: Math.max(0, prompt.audio - cached.audio),
      image: 0,
      cached_text: cached.text,
      cached_audio: cached.audio,
    },
    // Silent thinking is counted apart and billed as text.
    output: { text: reply.text + (usage.thoughtsTokenCount ?? 0), audio: reply.audio },
  };
}

function split(details: ModalityTokenCount[] = [], total = 0, rest: "text" | "audio"): { text: number; audio: number } {
  const count = (kind: MediaModality): number =>
    details.reduce((sum, { modality, tokenCount = 0 }) => sum + (modality === kind ? tokenCount : 0), 0);
  const tokens = { text: count(MediaModality.TEXT), audio: count(MediaModality.AUDIO) };
  tokens[rest] += Math.max(0, total - tokens.text - tokens.audio);
  return tokens;
}

// -- Faults, in words the owner can act on --------------------------------------------------------

const HOUR_IS_UP = "Google is closing this connection, as it does about once an hour. Start a new session to go on.";
const NOT_READY: ProviderError = {
  kind: "timeout", code: "not_ready", fatal: true,
  message: `Google was not ready within ${CONNECT_MS / 1000} seconds. Check the server's internet connection and try again.`,
};
const NO_ANSWER: ProviderError = {
  kind: "timeout", code: "no_answer", fatal: false,
  message: `Google sent nothing for ${SILENCE_MS / 1000} seconds, so this turn was given up. It also stays silent when it hears no speech. Check the microphone and try again.`,
};

const NOT_A_FAULT = new Set([TurnCompleteReason.TURN_COMPLETE_REASON_UNSPECIFIED, TurnCompleteReason.NEED_MORE_INPUT]);
const heldBack = (reason: TurnCompleteReason): ProviderError =>
  reason === TurnCompleteReason.MALFORMED_FUNCTION_CALL
    ? { kind: "protocol", code: reason, message: "The model asked for an action in a form nobody can read. Say it again.", fatal: false }
    : { kind: "refused", code: reason, message: `Google held this reply back (${reason}). Say it in other words.`, fatal: false };

/** Google closes a session that was finished or forgotten. Nothing is wrong then. */
const FORGOTTEN = /inactivity/i;
const isGoodbye = (code: number, words: string): boolean => code === 1000 || code === 1005 || FORGOTTEN.test(words);

/**
 * What a close code or an HTTP status means. Google uses one code for very different faults: 1007
 * for a wrong key and for an unknown voice, 1011 for a limit and for a fault of its own. So its
 * words decide first.
 */
function explain(code: number, words: string): ProviderError {
  const says = (pattern: RegExp): boolean => pattern.test(words);
  const problem = (kind: ErrorKind, message: string): ProviderError => ({ kind, code: String(code), message, fatal: true });

  if (says(FORGOTTEN)) return problem("other", "Google closed the session because nothing was said for two minutes. Start a new one to go on.");
  if (code === 402 || says(/credit|prepa[iy]|\bspend/i)) {
    return problem("quota", "The Google account has no credit left, or has reached its spending cap. Look at the billing page of Google AI Studio.");
  }
  if (code === 401 || code === 403 || says(/api.?key|credential|unauthenticated|permission|denied/i)) {
    return problem("auth", "Google refused the key. Check GEMINI_API_KEY on the server, and in Google AI Studio that its project is active.");
  }
  if (code === 429 || says(/quota|exhausted|rate.?limit|too many/i)) {
    return problem("rate_limit", "This key has reached one of Google's limits. Wait a minute and try again. A free key allows only a few sessions a day.");
  }
  switch (code) {
    case 1000:
    case 1005:
      return problem("other", "Google ended the session. Start a new one to go on.");
    case 1006:
      return problem("network", "The connection to Google was lost. Check the server's internet connection and try again.");
    case 400:
    case 404:
    case 1007:
    case 1008:
      return problem("protocol", `Google did not accept what the lab asked for. It said: ${withoutQuotes(words) || `code ${code}`}`);
    default:
      return problem("other", "Google's service has a fault. Try again in a few minutes.");
  }
}

/** For whatever the package or the network throws. */
function explainFault(fault: unknown): ProviderError {
  if (fault instanceof Error && "kind" in fault) return fault as Error & ProviderError;
  const { name, message = "", status, code, cause } =
    fault as { name?: string; message?: string; status?: number; code?: string; cause?: { code?: string } };
  const refused = status ?? Number(/server response: (\d{3})/.exec(message)?.[1]);
  if (refused) return explain(refused, wordsIn(message));
  if (name === "AbortError") return NOT_READY;
  const network = cause?.code ?? code;
  if (network) return { kind: "network", code: network, message: "The lab server could not reach Google. Check its internet connection and try again.", fatal: true };
  return { kind: "other", code: name ?? "unknown", message: message || "The connection to Google failed. Try again.", fatal: true };
}

/** The package puts Google's whole answer into the message of its error, as JSON. */
function wordsIn(message: string): string {
  try {
    return String((JSON.parse(message) as { error: { message: string } }).error.message);
  } catch {
    return "";
  }
}

/** Google quotes what it did not like, which could be the prompt or something that was said. The name of a field may stay. */
const withoutQuotes = (words: string): string =>
  words.slice(0, 300).replace(/(?<![a-z])(["'`])(.*?)(\1|$)/gi, (all, _open, inside: string, end) => (end && /^[a-z_]+([._][\w[\]]+)+$/i.test(inside) ? all : "(…)"));

/** The shape of the contract on a real `Error`. */
const asError = (problem: ProviderError): Error & ProviderError =>
  problem instanceof Error ? problem : Object.assign(new Error(problem.message), problem);
