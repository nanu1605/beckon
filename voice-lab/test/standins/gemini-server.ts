/**
 * Stands in for Google's Live API in tests.
 *
 * Whatever arrives is held against Google's reference (https://ai.google.dev/api/live and
 * /api/generate-content, read on 25 December 2026). A field that does not exist, a wrong type or a
 * wrong order is noted in `faults`, and the connection is closed as Google closes it.
 *
 * What it sends has the shape and the order of sessions recorded with gemini-live-1 on 20 December
 * 2026: github.com/zavora-ai/adk-rust (adk-realtime/tests/fixtures/gemini_interactions) and
 * github.com/emildee/max-os (docs/wire). There is no public recording of an interruption or of
 * spoken turns over this connection. Those follow the reference.
 */
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
// Imported by name, so that a test can stop the adapter's clock without stopping this one.
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer, type WebSocket } from "ws";

const MODEL = "gemini-live-1";
const PATH = "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
/** Google's own setting when the client gives none. */
const SILENCE_MS = 800;

// -- The reference, as far as this model and this lab use it --------------------------------------

/** Says what is wrong with a value, or nothing. */
type Check = (value: unknown, at: string) => string[];

const is = (what: string, test: (value: unknown) => boolean): Check => (value, at) => (test(value) ? [] : [`${at} is not ${what}`]);
const text = is("text", (v) => typeof v === "string");
const flag = is("true or false", (v) => typeof v === "boolean");
const number = is("a number", (v) => typeof v === "number");
const whole = is("a whole number", Number.isInteger);
/** 64-bit numbers travel as text. */
const big = is("a whole number written as text", (v) => typeof v === "string" && /^\d+$/.test(v));
const sound = is("16-bit sound in base64", (v) => typeof v === "string" && Buffer.from(v, "base64").toString("base64") === v && Buffer.from(v, "base64").length % 2 === 0);
const anyObject = is("an object", (v) => typeof v === "object" && v !== null && !Array.isArray(v));
const oneOf = (...allowed: string[]): Check => is(`one of ${allowed.join(", ")}`, (v) => allowed.includes(v as string));
const list = (item: Check): Check => (value, at) => (Array.isArray(value) ? value.flatMap((v, i) => item(v, `${at}[${i}]`)) : [`${at} is not a list`]);
const each = (item: Check): Check => (value, at) => [...anyObject(value, at), ...Object.entries(value ?? {}).flatMap(([name, v]) => item(v, `${at}.${name}`))];
const object = (fields: Record<string, Check>, needed: string[] = []): Check => (value, at) => {
  const wrong = anyObject(value, at);
  if (wrong.length > 0) return wrong;
  const given = value as Record<string, unknown>;
  return [
    ...needed.filter((name) => !(name in given)).map((name) => `${at}.${name} is missing`),
    ...Object.entries(given).flatMap(([name, v]) => fields[name]?.(v, `${at}.${name}`) ?? [`${at}.${name} does not exist`]),
  ];
};

const schema: Check = (value, at) => object({
  type: oneOf("STRING", "NUMBER", "INTEGER", "BOOLEAN", "ARRAY", "OBJECT"), format: text, title: text, description: text, nullable: flag,
  enum: list(text), items: schema, maxItems: big, minItems: big, properties: each(schema), required: list(text), minProperties: big,
  maxProperties: big, minimum: number, maximum: number, minLength: big, maxLength: big, pattern: text, anyOf: list(schema), propertyOrdering: list(text),
}, ["type"])(value, at);
const words = object({ role: oneOf("user"), parts: list(object({ text }, ["text"])) }, ["parts"]);
const transcription = object({ languageCodes: list(text), customVocabulary: list(text) });

const CLIENT_MESSAGES: Record<string, Check> = {
  setup: object({
    model: oneOf(`models/${MODEL}`),
    generationConfig: object({
      responseModalities: list(oneOf("AUDIO")),
      speechConfig: object({ voiceConfig: object({ prebuiltVoiceConfig: object({ voiceName: text }, ["voiceName"]) }), languageCode: text }),
      thinkingConfig: object({ thinkingLevel: oneOf("MINIMAL", "LOW", "MEDIUM", "HIGH") }),
    }),
    systemInstruction: words,
    tools: list(object({
      functionDeclarations: list(object({ name: text, description: text, behavior: oneOf("BLOCKING", "NON_BLOCKING"), parameters: schema }, ["name", "description"])),
    })),
    realtimeInputConfig: object({
      automaticActivityDetection: object({
        disabled: flag, startOfSpeechSensitivity: oneOf("START_SENSITIVITY_HIGH", "START_SENSITIVITY_LOW"), prefixPaddingMs: whole,
        endOfSpeechSensitivity: oneOf("END_SENSITIVITY_HIGH", "END_SENSITIVITY_LOW"), silenceDurationMs: whole,
      }),
      activityHandling: oneOf("START_OF_ACTIVITY_INTERRUPTS", "NO_INTERRUPTION"),
    }),
    sessionResumption: object({ handle: text }),
    contextWindowCompression: object({ slidingWindow: object({ targetTokens: big }), triggerTokens: big }, ["slidingWindow"]),
    inputAudioTranscription: transcription,
    outputAudioTranscription: transcription,
  }, ["model"]),
  clientContent: object({ turns: list(words), turnComplete: flag }),
  realtimeInput: object({
    audio: object({ data: sound, mimeType: oneOf("audio/pcm;rate=16000") }, ["data", "mimeType"]), audioStreamEnd: flag, text,
    activityStart: object({}), activityEnd: object({}),
  }),
  toolResponse: object({
    functionResponses: list(object({ id: text, name: text, response: anyObject, scheduling: oneOf("SILENT", "WHEN_IDLE", "INTERRUPT") }, ["id", "name", "response"])),
  }, ["functionResponses"]),
};

interface Setup {
  generationConfig: { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } }; thinkingConfig?: { thinkingLevel: string } };
  systemInstruction: { parts: { text: string }[] };
  tools?: { functionDeclarations: { name: string; behavior?: string; parameters?: { type: string } }[] }[];
  realtimeInputConfig?: { automaticActivityDetection: { disabled?: boolean; silenceDurationMs?: number } };
  contextWindowCompression?: { slidingWindow: object };
  inputAudioTranscription?: object;
  outputAudioTranscription?: object;
}
interface ToolAnswer {
  id: string;
  name: string;
  response: Record<string, unknown>;
}
interface ClientMessage {
  setup?: Setup;
  clientContent?: { turns?: { parts: { text: string }[] }[]; turnComplete?: boolean };
  realtimeInput?: { audio?: { data: string }; activityStart?: object; activityEnd?: object; audioStreamEnd?: boolean };
  toolResponse?: { functionResponses: ToolAnswer[] };
}

// -- What a test decides ----------------------------------------------------------------------------

export interface Question {
  /** 1 for the first question of a connection. */
  number: number;
  /** How much speech there was in it. */
  speechMs: number;
  /** What was typed, or sent as a note since the last question. */
  typed: string[];
}

/** What a reply is made of. Every step stops the reply when the user has interrupted it. */
export interface Speaker {
  words(text: string): Promise<void>;
  /** Sound in which every sample is the number of the question, so that a test can tell replies apart. */
  sound(ms: number): Promise<void>;
  call(...calls: { name: string; args?: Record<string, unknown> }[]): Promise<ToolAnswer[]>;
  end(usage?: object, content?: object): Promise<void>;
  send(message: object): Promise<void>;
}
export type Answer = (say: Speaker, question: Question) => Promise<void>;

export interface Behaviour {
  answer?: Answer;
  /** The only key that is accepted. Without it, any. */
  key?: string;
  /** Closes the connection in answer to the setup. */
  refuse?: { code: number; reason: string };
  /** Refuses with this HTTP status before there is a connection. */
  status?: number;
  /** Answers neither the setup nor the health check. */
  deaf?: boolean;
  /**
   * After an interruption: `apart` sends `interrupted` and then `turnComplete`, as the reference has
   * it. `together` sends only `interrupted`, and the next answer goes on in the same turn, which was
   * seen with Google's own turn detection. `never` confirms nothing.
   */
  stops?: "apart" | "together" | "never";
}

/** Two turns as they were recorded: a plain reply, and one with a tool call. */
export const RECORDED = {
  plain: {
    promptTokenCount: 71, responseTokenCount: 29, totalTokenCount: 132, promptTokensDetails: [{ modality: "TEXT", tokenCount: 71 }],
    responseTokensDetails: [{ modality: "AUDIO", tokenCount: 29 }], thoughtsTokenCount: 32,
  },
  tool: {
    promptTokenCount: 316, responseTokenCount: 76, totalTokenCount: 650, promptTokensDetails: [{ modality: "TEXT", tokenCount: 316 }],
    responseTokensDetails: [{ modality: "TEXT", tokenCount: 12 }, { modality: "AUDIO", tokenCount: 64 }], thoughtsTokenCount: 258,
  },
} as const;
/** What the stand-in reports for a reply that was interrupted. */
export const CUT_SHORT = {
  promptTokenCount: 120, responseTokenCount: 50, totalTokenCount: 379, promptTokensDetails: [{ modality: "TEXT", tokenCount: 120 }],
  responseTokensDetails: [{ modality: "AUDIO", tokenCount: 50 }], thoughtsTokenCount: 209,
} as const;

const plainAnswer: Answer = async (say) => {
  await say.words("Hello to ");
  await say.sound(1160);
  await say.words("you.");
  await say.end(RECORDED.plain);
};

// -- The server -------------------------------------------------------------------------------------

const STOPPED = Symbol("the user interrupted");

interface Reply {
  number: number;
  /** Something of it has been sent. */
  begun: boolean;
  stopped: boolean;
  /** Calls that wait for their result. */
  calls: { id: string; name: string }[];
  answered: (answers: ToolAnswer[]) => void;
}

export class GeminiLine {
  setup: Setup | null = null;
  /** What arrived, in order. Frames of sound in a row are one entry. */
  readonly got: string[] = [];
  readonly toolAnswers: ToolAnswer[][] = [];
  /** The code of the goodbye, once the connection is closed. */
  readonly closed: Promise<number>;
  readonly #socket: WebSocket;
  readonly #behaviour: Behaviour;
  readonly #fault: (what: string) => void;
  #ready = false;
  #questions = 0;
  #lastCall = 0;
  #speechMs = 0;
  #quietMs = 0;
  #typed: string[] = [];
  #activity = false;
  /** The reply under way. */
  #reply: Reply | null = null;
  /** Calls that were taken back, and until when an answer to them may still arrive. */
  readonly #withdrawn = new Map<string, number>();
  #stopping: Promise<void> = Promise.resolve();

  constructor(socket: WebSocket, key: string | null, behaviour: Behaviour, fault: (what: string) => void) {
    this.#socket = socket;
    this.#behaviour = behaviour;
    this.#fault = (what) => {
      fault(what);
      this.close(1007, what);
    };
    this.closed = once(socket, "close").then(([code]) => {
      if (this.#reply) this.#reply.stopped = true;
      return code as number;
    });
    socket.on("message", (data: Buffer) => this.#receive(data, key));
  }

  get #manual(): boolean {
    return this.setup?.realtimeInputConfig?.automaticActivityDetection.disabled === true;
  }

  /** Google sends its JSON in binary messages. */
  send(message: object): void {
    if (this.#socket.readyState === this.#socket.OPEN) this.#socket.send(Buffer.from(JSON.stringify(message)));
  }

  close(code: number, reason: string): void {
    this.#socket.close(code, reason.slice(0, 120));
  }

  /** The network fails, and nobody says goodbye. */
  cut(): void {
    this.#socket.terminate();
  }

  /** The connection stands, but nothing is read any more. */
  freeze(): void {
    this.#socket.pause();
  }

  #receive(data: Buffer, key: string | null): void {
    const message = JSON.parse(data.toString()) as ClientMessage;
    const kinds = Object.keys(message);
    if (kinds.length !== 1) return this.#fault(`a message carries ${kinds.join(" and ") || "nothing"} instead of exactly one thing`);
    const kind = kinds[0]!;
    const wrong = CLIENT_MESSAGES[kind]?.(message[kind as keyof ClientMessage], kind) ?? [`${kind} does not exist`];
    if (wrong.length > 0) return this.#fault(wrong.join("; "));
    if ((kind === "setup") !== (this.setup === null)) return this.#fault(`${kind} came ${this.setup ? "a second time" : "before the setup"}`);
    if (kind !== "setup" && !this.#ready) return this.#fault(`${kind} came before the setup was confirmed`);
    if (message.setup) this.#onSetup(message.setup, key);
    else if (message.realtimeInput) this.#onRealtime(message.realtimeInput);
    else if (message.clientContent) this.#onClientContent(message.clientContent);
    else if (message.toolResponse) this.#onToolAnswers(message.toolResponse.functionResponses);
  }

  #onSetup(setup: Setup, key: string | null): void {
    this.setup = setup;
    const { refuse, deaf, key: right } = this.#behaviour;
    const detection = setup.realtimeInputConfig?.automaticActivityDetection;
    const thinks = !["MINIMAL", undefined].includes(setup.generationConfig.thinkingConfig?.thinkingLevel);
    const tools = (setup.tools ?? []).flatMap((t) => t.functionDeclarations);
    if (refuse) return this.close(refuse.code, refuse.reason);
    if (right !== undefined && key !== right) return this.close(1007, "API key not valid. Please pass a valid API key.");
    if (detection?.disabled && Object.keys(detection).length > 1) return this.#fault("automatic detection is off and tuned at the same time");
    if (thinks && tools.some((t) => t.behavior === "BLOCKING")) return this.#fault("BLOCKING function calls are not supported for this model.");
    if (deaf) return;
    void sleep(2).then(() => {
      this.#ready = true;
      this.send({ setupComplete: {} });
    });
  }

  #onRealtime({ audio, activityStart, activityEnd, audioStreamEnd }: NonNullable<ClientMessage["realtimeInput"]>): void {
    if ((activityStart || activityEnd) && !this.#manual) return this.#fault("activity signals are only allowed when automatic detection is off");
    if (audioStreamEnd && this.#manual) return this.#fault("audioStreamEnd is only allowed when automatic detection is on");
    if (activityStart) {
      this.#note("activityStart");
      if (this.#activity) return this.#fault("activityStart came twice without an end");
      this.#activity = true;
      this.#speechMs = 0;
      this.#interrupt();
    }
    if (audio) {
      if (this.got.at(-1) !== "audio") this.#note("audio");
      if (this.#manual && !this.#activity) return this.#fault("sound outside an activity is thrown away");
      this.#listen(Buffer.from(audio.data, "base64"));
    }
    if (activityEnd) {
      this.#note("activityEnd");
      if (!this.#activity) return this.#fault("activityEnd came without a start");
      this.#activity = false;
      // Without speech in it, an activity gets no answer at all: no error, no end.
      if (this.#speechMs > 0) this.#ask();
    }
  }

  #listen(pcm: Buffer): void {
    const ms = pcm.length / 32;
    if (ms < 20 || ms > 100) return this.#fault(`sound came in pieces of ${ms} ms, and Google asks for 20 to 100`);
    const loud = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length)).some((v) => Math.abs(v) > 1000);
    if (loud) {
      if (!this.#manual && this.#speechMs === 0) this.#interrupt();
      this.#speechMs += ms;
      this.#quietMs = 0;
    } else if (!this.#manual && this.#speechMs > 0) {
      this.#quietMs += ms;
      if (this.#quietMs >= (this.setup?.realtimeInputConfig?.automaticActivityDetection.silenceDurationMs ?? SILENCE_MS)) this.#ask();
    }
  }

  /** Any message of this kind stops a reply that is under way. */
  #onClientContent({ turns = [], turnComplete }: NonNullable<ClientMessage["clientContent"]>): void {
    this.#note(turnComplete ? "question" : "note");
    this.#interrupt();
    this.#typed.push(...turns.flatMap((t) => t.parts.map((p) => p.text)));
    if (turnComplete) this.#ask();
  }

  #onToolAnswers(answers: ToolAnswer[]): void {
    this.#note("toolResponse");
    this.toolAnswers.push(answers);
    const open = this.#reply?.calls ?? [];
    // An answer can cross the message that withdraws its call. Nobody is to blame for that.
    if (answers.every(({ id }) => performance.now() < (this.#withdrawn.get(id) ?? 0))) return;
    for (const { id, name } of answers) {
      if (!open.some((c) => c.id === id && c.name === name)) return this.#fault(`${name} was answered, but this call is not open`);
    }
    if (answers.length < open.length) return this.#fault("only some of the calls were answered: Google drops the rest");
    this.#reply!.calls = [];
    this.#reply!.answered(answers);
  }

  #note(what: string): void {
    this.got.push(what);
  }

  #ask(): void {
    const question = { number: ++this.#questions, speechMs: this.#speechMs, typed: this.#typed.splice(0) };
    this.#speechMs = 0;
    this.#quietMs = 0;
    const reply: Reply = { number: question.number, begun: false, stopped: false, calls: [], answered: () => {} };
    this.#reply = reply;
    void this.#stopping
      .then(() => (this.#behaviour.answer ?? plainAnswer)(this.#speaker(reply), question))
      .then(() => {
        if (this.#reply === reply) this.#reply = null;
      })
      .catch((error: unknown) => {
        if (error !== STOPPED) this.#fault(`the test's own answer failed: ${String(error)}`);
      });
  }

  #speaker(reply: Reply): Speaker {
    const send = async (message: object, calls: Reply["calls"] = []): Promise<void> => {
      await sleep(2);
      if (reply.stopped) throw STOPPED;
      reply.begun = true;
      reply.calls.push(...calls);
      this.send(message);
    };
    let sounded = false;
    return {
      send,
      words: (text) => send({ serverContent: { outputTranscription: { text } } }),
      sound: async (ms) => {
        // The first piece of a recorded reply is two empty bytes.
        if (!sounded) await send(soundOf(0, Buffer.alloc(2)));
        sounded = true;
        for (let left = ms; left > 0; left -= 440) await send(soundOf(Math.min(440, left), undefined, reply.number));
      },
      call: async (...calls) => {
        const functionCalls = calls.map(({ name, args = {} }) => ({ name, args, id: `fc_${++this.#lastCall}` }));
        const answers = new Promise<ToolAnswer[]>((resolve) => (reply.answered = resolve));
        await send({ toolCall: { functionCalls } }, functionCalls);
        return answers;
      },
      end: async (usage = RECORDED.plain, content = {}) => {
        await send({ serverContent: { generationComplete: true } });
        await send({ serverContent: { turnComplete: true, ...content }, usageMetadata: usage });
      },
    };
  }

  #interrupt(): void {
    const reply = this.#reply;
    const { stops = "apart" } = this.#behaviour;
    if (!reply) return;
    reply.stopped = true;
    this.#reply = null;
    this.#stopping = (async (): Promise<void> => {
      if (reply.begun) {
        // What was already on its way when the user spoke.
        this.send(soundOf(200, undefined, reply.number));
        this.send({ serverContent: { outputTranscription: { text: " and so on" } } });
      }
      if (stops === "never") return;
      const blocking = this.setup?.tools?.some((t) => t.functionDeclarations.some((f) => f.behavior === "BLOCKING"));
      if (reply.calls.length > 0 && blocking) {
        for (const { id } of reply.calls) this.#withdrawn.set(id, performance.now() + 100);
        this.send({ toolCallCancellation: { ids: reply.calls.map((c) => c.id) } });
      }
      await sleep(10);
      this.send({ serverContent: { interrupted: true } });
      if (stops === "together") return;
      await sleep(20);
      this.send({ serverContent: { turnComplete: true }, usageMetadata: CUT_SHORT });
    })();
  }
}

const soundOf = (ms: number, bytes = Buffer.alloc(ms * 48), sample = 0): object => {
  for (let i = 0; i + 1 < bytes.length; i += 2) bytes.writeInt16LE(sample, i);
  return { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: bytes.toString("base64") } }], role: "model" } } };
};

export interface GeminiStandIn {
  address: string;
  /** Everything that was not as the reference has it. A test ends by checking that this is empty. */
  faults: string[];
  lines: GeminiLine[];
  close(): Promise<void>;
}

export async function startGemini(behaviour: Behaviour = {}): Promise<GeminiStandIn> {
  const faults: string[] = [];
  const lines: GeminiLine[] = [];
  const server = createServer((request, response) => describeModel(request, response, behaviour, faults));
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url!.replace(/^\/+/, "/"), "http://google");
    if (url.pathname !== PATH) faults.push(`${url.pathname} is not the address of the Live API`);
    if (behaviour.status) return socket.end(`HTTP/1.1 ${behaviour.status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    sockets.handleUpgrade(request, socket, head, (line) => {
      lines.push(new GeminiLine(line, url.searchParams.get("key"), behaviour, (what) => faults.push(what)));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    faults,
    lines,
    close: async () => {
      if (!server.listening) return;
      for (const line of sockets.clients) line.terminate();
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}

/** `models.get`, with the answers of the reference pages for models and for errors. */
function describeModel(request: IncomingMessage, response: ServerResponse, { key, status, deaf }: Behaviour, faults: string[]): void {
  if (request.method !== "GET" || request.url !== `/v1beta/models/${MODEL}`) faults.push(`${request.method} ${request.url} was not expected`);
  if (deaf) return;
  const right = key === undefined || request.headers["x-goog-api-key"] === key;
  const refusal = { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } };
  const model = { name: `models/${MODEL}`, displayName: "Gemini Live 1", inputTokenLimit: 131_072, outputTokenLimit: 65_536, supportedGenerationMethods: ["bidiGenerateContent"] };
  response.writeHead(right ? (status ?? 200) : 400, { "content-type": "application/json" }).end(JSON.stringify(right ? model : refusal));
}
