/**
 * A stand-in for Alibaba's realtime service. Every message it gets is held against the official
 * pages "Client events", "WebSocket integration" and "Function calling", read on 25 December 2026.
 * It answers in the shape, the order and the words of recorded traffic of this model.
 *
 * It can also stand in for OpenRouter's realtime service, which passes the same model on. That one is
 * held against OpenRouter's page "Realtime", read on the same day.
 *
 * Nothing here waits for a clock: sound counts by its length, so tests need not run in real time.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { WebSocketServer, type WebSocket } from "ws";
import { fromBase64, toBase64, toSamples } from "../../src/audio/pcm.ts";
import { KEY as OPENROUTER_KEY } from "./openrouter-server.ts";

// ---------------------------------------------------------------------------------------------
// What the documentation allows
// ---------------------------------------------------------------------------------------------

/** Lists what is wrong with a value. */
type Check = (value: unknown, path: string) => string[];

const right = (yes: boolean, problem: string): string[] => (yes ? [] : [problem]);
const anything: Check = () => [];
const text: Check = (value, path) => right(typeof value === "string" && value !== "", `${path} is not a text`);
const is = (...allowed: unknown[]): Check => (value, path) =>
  right(allowed.some((a) => isDeepStrictEqual(a, value)), `${path} is ${JSON.stringify(value)}`);
const between = (low: number, high: number): Check => (value, path) =>
  right(typeof value === "number" && value >= low && value <= high, `${path} is not between ${low} and ${high}`);
const listOf = (item: Check): Check => (value, path) =>
  Array.isArray(value) ? value.flatMap((v, i) => item(v, `${path}[${i}]`)) : [`${path} is not a list`];
const orNull = (check: Check): Check => (value, path) => (value === null ? [] : check(value, path));
/** An object with these fields and no others. A name that ends in "?" may be left out. */
const object = (fields: Record<string, Check>): Check => (value, path) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path} is not an object`];
  const given = value as Record<string, unknown>;
  const problems = Object.keys(given)
    .filter((name) => !(name in fields) && !(`${name}?` in fields))
    .map((name) => `${path}.${name} is not documented`);
  for (const [field, check] of Object.entries(fields)) {
    const name = field.replace("?", "");
    if (name in given) problems.push(...check(given[name], `${path}.${name}`));
    else if (name === field) problems.push(`${path}.${name} is missing`);
  }
  return problems;
};
const sound: Check = (value, path) =>
  right(typeof value === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && fromBase64(value).length % 2 === 0, `${path} is not 16-bit sound in base64`);

const SESSION = object({
  "modalities?": is(["text"], ["text", "audio"]),
  "instructions?": text,
  "audio?": object({
    "input?": object({ "format?": object({ "type?": is("pcm"), "sample_rate?": is(16_000) }) }),
    "output?": object({ "voice?": text, "format?": object({ "type?": is("pcm"), "sample_rate?": is(24_000) }) }),
  }),
  "input_audio_transcription?": orNull(object({ model: is("qwen3-asr-flash-realtime") })),
  "turn_detection?": orNull(object({
    "type?": is("server_vad", "semantic_vad", "semantic_vad_ec"),
    "threshold?": between(-1, 1),
    "silence_duration_ms?": between(200, 6_000),
  })),
  // Web search and tools exclude each other, and the lab always has tools.
  "enable_search?": is(false),
  // `tool_choice` and `parallel_tool_calls` are left out: this series does not support them.
  "tools?": listOf(object({
    type: is("function"),
    function: object({
      name: text,
      "description?": text,
      "parameters?": object({ type: is("object"), "properties?": anything, "required?": listOf(text) }),
    }),
  })),
});
/**
 * The names of OpenAI's current interface. The page asks for these, and turns down a request to write
 * down what the user says. In real conversations it was written down all the same.
 */
const OPENROUTER_SESSION = object({
  type: is("realtime"),
  "instructions?": text,
  "output_modalities?": is(["audio"], ["text"]),
  "audio?": object({
    "input?": object({
      "format?": object({ type: is("audio/pcm"), rate: is(16_000) }),
      "turn_detection?": orNull(object({ type: is("server_vad", "semantic_vad"), "silence_duration_ms?": between(200, 6_000) })),
    }),
    "output?": object({ "voice?": text, "format?": object({ type: is("audio/pcm"), rate: is(24_000) }) }),
  }),
  "tools?": listOf(object({
    type: is("function"),
    name: text,
    "description?": text,
    "parameters?": object({ type: is("object"), "properties?": anything, "required?": listOf(text) }),
  })),
  "tool_choice?": is("auto"),
});
const TOOL_RESULT = object({ "id?": text, type: is("function_call_output"), call_id: text, output: text });
/** Not on the official page. This model was recorded accepting and answering it. */
const TYPED_WORDS = object({ type: is("message"), role: is("user"), content: listOf(object({ type: is("input_text"), text })) });
const item: Check = (value, path) => ((value as { type?: string } | null)?.type === "message" ? TYPED_WORDS : TOOL_RESULT)(value, path);

const message = (fields: Record<string, Check> = {}): Check => object({ type: text, "event_id?": text, ...fields });
const clientEvents = (session: Check): Record<string, Check> => ({
  "session.update": message({ session }),
  "input_audio_buffer.append": message({ audio: sound }),
  "input_audio_buffer.commit": message(),
  "response.create": message(),
  "response.cancel": message(),
  "conversation.item.create": message({ item }),
});
/** What the two services do not have in common. */
const SERVICES = {
  Alibaba: {
    path: "/api-ws/v1/realtime", key: "sk-stand-in-key", model: "qwen3.8-omni-flash-realtime", events: clientEvents(SESSION),
  },
  OpenRouter: {
    path: "/api/alpha/realtime", key: OPENROUTER_KEY, model: "qwen/qwen3.8-omni-flash-realtime", events: clientEvents(OPENROUTER_SESSION),
  },
};

// ---------------------------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------------------------

export const KEY = SERVICES.Alibaba.key;
export const MODEL = SERVICES.Alibaba.model;

export interface ClientMessage {
  type: string;
  event_id?: string;
  audio?: string;
  session?: Record<string, unknown>;
  item?: { type: string; call_id?: string; output?: string };
}

/** What the model does in one reply. */
export interface Reply {
  say?: string;
  /** How long the speech is. */
  ms?: number;
  calls?: [name: string, args: string][];
  /** Goes on speaking until it is cancelled. */
  endless?: boolean;
  /** Begins only after this. */
  after?: Promise<unknown>;
  /** Ends only after this. */
  until?: Promise<unknown>;
  /** Ends as failed, for this reason. */
  fault?: { code: string; message: string };
  /** Never begins, because the user goes on speaking. Only when the server decides about turns. */
  dropped?: boolean;
}

interface Running {
  stop(reason: string): void;
}

let made = 0;
/** The service makes its ids up, and ignores the ones a client proposes. */
const newId = (kind: string): string => `${kind}_${(++made).toString(36).padStart(21, "x")}`;
/** Lets everything that is on its way arrive first. */
const breath = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class QwenServer {
  /** The replies to come. After these, the model says something short. */
  readonly replies: Reply[] = [];
  /** What the user says in the turns to come. */
  readonly words: string[] = [];
  readonly got: ClientMessage[] = [];
  /** The types of everything that was sent, in order. */
  readonly sent: string[] = [];
  /** Every breach of the documentation. */
  readonly problems: string[] = [];
  /** Bytes of sound in each turn. */
  readonly turns: number[] = [];
  connections = 0;
  /** The id of the newest reply. */
  replyId = "";

  /** The connection is refused with this. */
  refusal: { status: number; body: unknown } | null = null;
  /** The connection is closed again as soon as it is there. */
  goodbye: [code: number, reason: string] | null = null;
  /** Hears everything and says nothing. */
  silent = false;
  /** Stops a cancelled reply without a word. One reseller of the model reports this. */
  stopsUnconfirmed = false;
  /** Accepts a request for a reply before it has confirmed the end of the turn. OpenRouter was seen to. */
  readonly allowsEarlyReply: boolean;
  /** Refuses the next request, because an older reply is still running, and ends that one after it. */
  busy = false;
  /** An interrupted reply ends before the server says that it heard speech. Seen in an official test. */
  endsBeforeSpeech = false;
  transcriptsAfter: Promise<unknown> = Promise.resolve();

  readonly #as: keyof typeof SERVICES;
  readonly #http: Server;
  readonly #sockets = new WebSocketServer({ noServer: true });
  // One session at a time. All of this starts again with each connection.
  #socket: WebSocket | null = null;
  #ready = false;
  /** Null: the client decides when a turn ends. */
  #silenceMs: number | null = null;
  #buffer = 0;
  #soundBegan = false;
  #confirming = false;
  /** Something the model has not answered: a result, or the user. */
  #unanswered: "result" | "user" | null = null;
  #running: Running | null = null;
  #dropped = false;
  /** Calls without a result, also those of replies the user has spoken over. */
  #openCalls = new Set<string>();
  #newCalls: string[] = [];
  #speaking: string | null = null;
  #quietMs = 0;

  #waiting: { yes: () => boolean; tell: () => void }[] = [];

  private constructor(as: keyof typeof SERVICES) {
    this.#as = as;
    this.allowsEarlyReply = as === "OpenRouter";
    const { path, key, model } = SERVICES[as];
    this.#http = createServer();
    this.#http.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "", "http://stand-in");
      if (url.pathname !== path) this.problems.push(`the path is ${url.pathname}`);
      if (url.searchParams.get("model") !== model) this.problems.push(`the model in the address is ${url.searchParams.get("model")}`);
      const refusal = this.refusal ?? (request.headers.authorization === `Bearer ${key}`
        ? null
        // The services repeat the key in their answer.
        : { status: 401, body: as === "Alibaba"
          ? { code: "InvalidApiKey", message: `API-key ${request.headers.authorization?.slice(7)} is blocked.` }
          : { error: { code: 401, message: `No cookie or key ${request.headers.authorization?.slice(7)} found` } } });
      if (refusal) {
        const body = JSON.stringify(refusal.body);
        socket.end(`HTTP/1.1 ${refusal.status} Refused\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
        return;
      }
      this.#sockets.handleUpgrade(request, socket, head, (ws) => this.#connected(ws));
    });
  }

  static async start(as: keyof typeof SERVICES = "Alibaba"): Promise<QwenServer> {
    const server = new QwenServer(as);
    await new Promise<void>((resolve) => server.#http.listen(0, "127.0.0.1", resolve));
    return server;
  }

  get url(): string {
    return `ws://127.0.0.1:${(this.#http.address() as AddressInfo).port}${SERVICES[this.#as].path}`;
  }
  /** Connections that are still there. */
  get open(): number {
    return this.#sockets.clients.size;
  }
  /** What was asked for, without the sound. */
  get asked(): string[] {
    return this.got.map((m) => m.type).filter((type) => type !== "input_audio_buffer.append");
  }

  /** Fails the test when any message broke the documentation. */
  check(): void {
    assert.deepEqual(this.problems, []);
  }
  close(): void {
    this.drop();
    this.#http.close();
  }
  /** The network fails. */
  drop(): void {
    for (const socket of this.#sockets.clients) socket.terminate();
  }
  /** The service ends the session. */
  end(code: number, reason: string): void {
    this.#socket?.close(code, reason);
  }

  /** Resolves at the very moment this becomes true: before the client has seen what was just sent. */
  until(yes: () => boolean): Promise<void> {
    if (yes()) return Promise.resolve();
    return new Promise((tell) => this.#waiting.push({ yes, tell }));
  }
  #look(): void {
    for (const { yes, tell } of this.#waiting) if (yes()) tell();
  }

  say(type: string, fields: Record<string, unknown> = {}): void {
    if (this.silent) return;
    // The same message, by its newer name.
    if (this.#as === "OpenRouter") type = type.replace("response.audio", "response.output_audio");
    this.sent.push(type);
    this.#socket?.send(JSON.stringify({ event_id: newId("event"), type, ...fields }));
    this.#look();
  }

  // -- What the client sends --------------------------------------------------------------------

  #connected(socket: WebSocket): void {
    this.connections++;
    this.#socket = socket;
    this.#ready = this.#soundBegan = this.#confirming = this.#dropped = false;
    this.#silenceMs = this.#unanswered = this.#running = this.#speaking = null;
    this.#buffer = this.#quietMs = 0;
    this.#openCalls = new Set();
    this.#newCalls = [];
    socket.on("close", () => this.#look());
    if (this.goodbye) return socket.close(...this.goodbye);
    socket.on("message", (data, isBinary) => {
      if (isBinary) this.problems.push("a binary message");
      else this.#receive(JSON.parse(String(data)) as ClientMessage);
      this.#look();
    });
    if (this.#as === "OpenRouter") this.say("openrouter.session.started", { session_id: newId("rt") });
    this.say("session.created", {
      session: {
        output_audio_format: "pcm", model: MODEL, id: newId("sess"), input_audio_transcription: { model: "qwen3-asr-flash-realtime" },
        object: "realtime.session", input_audio_format: "pcm", voice: "Tina", modalities: ["text", "audio"],
        turn_detection: { create_response: true, silence_duration_ms: 800, prefix_padding_ms: 300, threshold: 0.5, interrupt_response: true, type: "server_vad" },
      },
    });
    this.#look();
  }

  #receive(got: ClientMessage): void {
    this.got.push(got);
    const check = SERVICES[this.#as].events[got.type];
    const problems = check ? [...check(got, got.type), ...this.#outOfOrder(got)] : [`${got.type} is not documented`];
    if (problems.length > 0) {
      this.problems.push(...problems);
      return this.say("error", { error: { type: "invalid_request_error", code: "invalid_value", message: problems.join("; ") } });
    }
    switch (got.type) {
      case "session.update": {
        const settings = (this.#as === "Alibaba" ? got.session : (got.session!["audio"] as { input?: object } | undefined)?.input) ?? {};
        const detection = (settings as { turn_detection?: { silence_duration_ms?: number } | null }).turn_detection;
        if (detection !== undefined) this.#silenceMs = detection && (detection.silence_duration_ms ?? 800);
        this.#ready = true;
        // Tools come back flat, also when they were sent nested.
        const tools = ((got.session!["tools"] ?? []) as { function?: object }[]).map((t) => ({ ...(t.function ?? t), type: "function" }));
        this.say("session.updated", { session: { id: newId("sess"), object: "realtime.session", model: MODEL, ...got.session, tools } });
        break;
      }
      case "input_audio_buffer.append": {
        const bytes = fromBase64(got.audio!);
        this.#soundBegan = true;
        this.#buffer += bytes.length;
        if (this.#silenceMs !== null) this.#detect(bytes, this.#silenceMs);
        break;
      }
      case "input_audio_buffer.commit":
        void this.#commit(newId("item"));
        break;
      case "conversation.item.create": {
        if (got.item!.call_id) this.#openCalls.delete(got.item!.call_id);
        this.#unanswered = this.#unanswered === "user" || got.item!.type === "message" ? "user" : "result";
        this.say("conversation.item.created", { previous_item_id: newId("item"), item: { ...got.item, id: newId("item"), object: "realtime.item", status: "completed" } });
        break;
      }
      case "response.create":
        if (this.busy || this.#running) {
          this.say("error", { error: { type: "invalid_request_error", message: "Conversation already has an active response" } });
          if (this.busy) this.say("response.done", { response: { id: newId("resp"), object: "realtime.response", status: "cancelled", output: [] } });
          this.busy = false;
        } else void this.#answer(this.replies.shift() ?? {});
        break;
      case "response.cancel":
        // The page says that this is an error. Its words have not been recorded, and often there is no id.
        if (!this.#running) this.say("error", { error: { type: "invalid_request_error", message: "There is no response to cancel" } });
        else if (this.stopsUnconfirmed) this.#running = null;
        else this.#running.stop("client_cancelled");
        break;
    }
  }

  #outOfOrder({ type, session, item: given }: ClientMessage): string[] {
    if (type === "session.update") {
      return right(!(this.#soundBegan && session && ("audio" in session || "input_audio_transcription" in session)), "sound settings cannot change once sound was sent");
    }
    if (!this.#ready) return [`${type} came before session.updated`];
    switch (type) {
      case "input_audio_buffer.commit":
        return [
          ...right(this.#silenceMs === null, "the server commits by itself in this mode"),
          ...right(this.#buffer >= 3_200, `a commit of ${this.#buffer} bytes, less than 100 ms`),
        ];
      case "conversation.item.create":
        return right(given!.type === "message" || this.#openCalls.has(given!.call_id!), `a result for ${given!.call_id}, which is not waiting for one`);
      case "response.create": {
        // When the server decides about turns, a client cannot know that it has just begun something.
        const alone = this.#silenceMs === null;
        return [
          ...right(!alone || !this.#confirming || this.allowsEarlyReply, "response.create came before input_audio_buffer.committed"),
          ...right(!alone || !this.#running, "response.create came during a reply"),
          ...right(!alone || this.#unanswered === "user" || !this.#newCalls.some((id) => this.#openCalls.has(id)), "response.create came before all tool results"),
          ...right(!alone || this.#unanswered !== null, "response.create without anything to answer"),
        ];
      }
      default:
        return [];
    }
  }

  // -- The user's side of a turn ----------------------------------------------------------------

  async #commit(id: string): Promise<void> {
    this.#confirming = true;
    this.#unanswered = "user";
    this.turns.push(this.#buffer);
    this.#buffer = 0;
    // A request that was sent along with the commit arrives before this.
    await breath();
    await breath();
    this.#confirming = false;
    this.say("input_audio_buffer.committed", { previous_item_id: newId("item"), item_id: id });
    if (this.#silenceMs === null) this.#heard(id, "in_progress");
    void this.#transcribe(id);
  }

  #heard(id: string, status: string): void {
    const content = [{ type: "input_audio" }];
    this.say("conversation.item.created", { previous_item_id: newId("item"), item: { id, object: "realtime.item", type: "message", status, role: "user", content } });
  }

  async #transcribe(id: string): Promise<void> {
    const transcript = this.words.shift() ?? "Hello.";
    const about = { item_id: id, content_index: 0, language: "en", emotion: "neutral" };
    await this.transcriptsAfter;
    this.say("conversation.item.input_audio_transcription.delta", { ...about, text: "", stash: transcript.split(" ")[0], obfuscation: "S6HhdWV5gOG9dX" });
    this.say("conversation.item.input_audio_transcription.delta", { ...about, text: "", stash: transcript, obfuscation: "RD8VsbZI6fuHSS" });
    this.say("conversation.item.input_audio_transcription.completed", { ...about, transcript });
  }

  /** The server's own turn detection. */
  #detect(bytes: Uint8Array, silenceMs: number): void {
    const loud = toSamples(bytes).some((v) => Math.abs(v) > 1_000);
    if (loud) {
      this.#quietMs = 0;
      if (this.#speaking) return;
      const id = newId("item");
      this.#speaking = id;
      if (this.endsBeforeSpeech) this.#running?.stop("turn_detected");
      const tell = (): void => {
        this.say("input_audio_buffer.speech_started", { audio_start_ms: 0, item_id: id });
        this.#heard(id, "in_progress");
        this.#running?.stop("turn_detected");
        if (this.#dropped) {
          // A reply that never began has no id to name.
          this.say("response.done", {
            response: { object: "realtime.response", status: "cancelled", status_details: { type: "cancelled", reason: "turn_detected" }, usage: { input_tokens: 20, output_tokens: 0 } },
          });
        }
        this.#dropped = false;
      };
      if (this.endsBeforeSpeech) void this.#untilQuiet().then(tell);
      else tell();
    } else if (this.#speaking) {
      this.#quietMs += bytes.length / 32;
      if (this.#quietMs < silenceMs) return;
      const id = this.#speaking;
      this.#speaking = null;
      this.say("input_audio_buffer.speech_stopped", { audio_end_ms: 1_140, item_id: id });
      void this.#untilQuiet().then(() => this.#commit(id)).then(() => this.#untilQuiet()).then(() => {
        const reply = this.replies.shift() ?? {};
        if (reply.dropped) this.#dropped = true;
        else void this.#answer(reply);
      });
    }
  }

  async #untilQuiet(): Promise<void> {
    while (this.#running) await breath();
  }

  // -- The model's side -------------------------------------------------------------------------

  async #answer({ say = "Certainly.", ms = 200, calls = [], endless = false, after, until, fault }: Reply): Promise<void> {
    const response = {
      id: newId("resp"), object: "realtime.response", conversation_id: newId("conv"),
      modalities: ["text", "audio"], voice: "Tina", output_audio_format: "pcm",
    };
    const response_id = (this.replyId = response.id);
    let stopped: string | null = null;
    let wake = (): void => {};
    const stopping = new Promise<void>((resolve) => (wake = resolve));
    this.#running = {
      stop: (reason): void => {
        stopped ??= reason;
        wake();
      },
    };
    // It answers what was there when it was asked for.
    this.#unanswered = null;
    while (this.#confirming) await breath();
    await after;
    this.say("response.created", { response: { ...response, status: "in_progress", output: [] } });

    const output: Record<string, unknown>[] = [];
    if (calls.length > 0) {
      // The model does not speak in a reply that calls a tool.
      for (const [output_index, [name, args]] of calls.entries()) {
        const call = { id: newId("item"), object: "realtime.item", type: "function_call", call_id: newId("call"), name };
        const about = { response_id, item_id: call.id, output_index, call_id: call.call_id };
        this.say("response.output_item.added", { response_id, output_index, item: { ...call, status: "in_progress", arguments: "" } });
        this.say("conversation.item.created", { previous_item_id: newId("item"), item: { ...call, status: "in_progress", arguments: "" } });
        for (const delta of [args.slice(0, 9), args.slice(9)]) {
          this.say("response.function_call_arguments.delta", { ...about, delta, obfuscation: "NtVTZRBMiuCHC4" });
          await breath();
        }
        this.say("response.function_call_arguments.done", { ...about, name, arguments: args });
        output.push({ ...call, status: "completed", arguments: args });
        this.say("response.output_item.done", { response_id, output_index, item: output.at(-1) });
      }
    } else {
      const spoken = { id: newId("item"), object: "realtime.item", type: "message", role: "assistant" };
      const about = { response_id, item_id: spoken.id, output_index: 0, content_index: 0 };
      this.say("response.output_item.added", { response_id, output_index: 0, item: { ...spoken, status: "in_progress", content: [] } });
      this.say("conversation.item.created", { previous_item_id: newId("item"), item: { ...spoken, status: "in_progress", content: [] } });
      this.say("response.content_part.added", { ...about, part: { type: "audio", text: "" } });
      if (!fault) {
        for (const delta of say.match(/\S+\s*/g) ?? []) this.say("response.audio_transcript.delta", { ...about, delta });
        // 100 ms in each piece.
        for (let left = ms; left > 0 && !stopped; left -= 100) {
          this.say("response.audio.delta", { ...about, delta: toBase64(new Uint8Array(Math.min(left, 100) * 48).fill(7)) });
          await breath();
        }
        if (endless) await stopping;
        // One more piece arrives after a cancellation, and the endings hold everything that was generated.
        if (stopped) this.say("response.audio.delta", { ...about, delta: toBase64(new Uint8Array(4_800).fill(9)) });
        this.say("response.audio_transcript.done", { ...about, transcript: say });
        this.say("response.audio.done", about);
        this.say("response.content_part.done", { ...about, part: { type: "audio", text: say } });
        this.say("response.output_item.done", { response_id, output_index: 0, item: { ...spoken, status: "completed", content: [{ type: "audio" }] } });
        output.push({ ...spoken, status: stopped ? "incomplete" : "completed", content: [{ type: "audio", transcript: say }] });
      }
    }

    await until;
    this.#running = null;
    if (stopped) {
      // No usage: the service gives no numbers for a reply that was cut off.
      return this.say("response.done", { response: { ...response, status: "cancelled", status_details: { type: "cancelled", reason: stopped }, output } });
    }
    if (fault) {
      return this.say("response.done", { response: { ...response, status: "failed", status_details: { type: "failed", error: fault }, output } });
    }
    this.#newCalls = output.flatMap((made) => (made["call_id"] ? [String(made["call_id"])] : []));
    for (const id of this.#newCalls) this.#openCalls.add(id);
    const usage = calls.length > 0
      ? { total_tokens: 1_114, input_tokens: 1_066, output_tokens: 48, input_tokens_details: { text_tokens: 1_066 }, output_tokens_details: { text_tokens: 48 } }
      : { total_tokens: 377, input_tokens: 336, output_tokens: 41, input_tokens_details: { text_tokens: 228, audio_tokens: 108 }, output_tokens_details: { text_tokens: 9, audio_tokens: 32 } };
    this.say("response.done", { response: { ...response, status: "completed", output, usage } });
  }
}
