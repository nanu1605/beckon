/**
 * Stands in for OpenRouter in tests. It checks every request strictly and answers in the documented
 * shapes. Read on 25 December 2026:
 *   the requests        https://openrouter.ai/docs/openapi/openapi.yaml
 *   streams and errors  https://openrouter.ai/docs/api_reference/streaming.md, errors-and-debugging.md, limits.md
 *   the voice models    https://openrouter.ai/api/v1/audio/speech/models/{author}/{slug}
 * The stream lines follow OpenRouter's own recorded test data (OpenRouterTeam/ai-sdk-provider).
 */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { decodeWav, fromBase64, toBytes } from "../../src/audio/pcm.ts";

export const KEY = "sk-or-v1-0123456789abcdef";

// -- What a request may look like ---------------------------------------------------------------

type Rule = (value: unknown, at: string) => string[];

const rule = (what: string, fits: (value: unknown) => boolean): Rule => (value, at) => (fits(value) ? [] : [`${at} must be ${what}`]);
const like = (pattern: RegExp): Rule => rule(`like ${pattern}`, (v) => typeof v === "string" && pattern.test(v));
const oneOf = (...wanted: unknown[]): Rule => rule(wanted.map((w) => JSON.stringify(w)).join(" or "), (v) => wanted.includes(v));
const text = rule("text", (v) => typeof v === "string" && v.trim() !== "");
const flag = oneOf(true, false);
const object = (needed: Record<string, Rule>, allowed: Record<string, Rule> = {}): Rule => (value, at) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${at} must be an object`];
  const fields: Record<string, Rule> = { ...needed, ...allowed };
  return [
    ...Object.keys(needed).filter((name) => !(name in value)).map((name) => `${at}.${name} is missing`),
    ...Object.entries(value).flatMap(([name, v]) => fields[name]?.(v, `${at}.${name}`) ?? [`${at}.${name} is not a field here`]),
  ];
};
const list = (each: Rule): Rule => (value, at) =>
  Array.isArray(value) && value.length > 0 ? value.flatMap((v, i) => each(v, `${at}[${i}]`)) : [`${at} must be a list that is not empty`];
const json = rule("JSON as text", (v) => {
  try {
    return typeof v === "string" && typeof JSON.parse(v) === "object";
  } catch {
    return false;
  }
});

/** The lab's own rule: only hosts that keep nothing and train on nothing, on every call. */
const PRIVATE = { data_collection: oneOf("deny"), zdr: oneOf(true) };
/** All that speech in either direction takes under `provider`. There is no `sort` for it. */
const HOSTS = { only: list(text), order: list(text), ignore: list(text), allow_fallbacks: flag };

const recording = rule("a 16 kHz mono 16-bit WAV file in base64, not a data address", (v) => {
  try {
    if (typeof v !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return false;
    const { rate, samples } = decodeWav(fromBase64(v));
    return rate === 16_000 && samples.length > 0;
  } catch {
    return false;
  }
});
const hear = object(
  {
    model: oneOf("microsoft/mai-transcribe-2.5", "openai/whisper-large-v3-turbo", "elevenlabs/scribe-v3"),
    input_audio: object({ data: recording, format: oneOf("wav") }),
    provider: object(PRIVATE, HOSTS),
  },
  { language: like(/^[a-z]{2}$/), prompt: text, response_format: oneOf("json", "verbose_json") },
);

const name = like(/^[a-zA-Z0-9_-]{1,64}$/);
const tool = object({
  type: oneOf("function"),
  function: object({
    name,
    description: text,
    parameters: object({ type: oneOf("object"), properties: rule("an object", (v) => typeof v === "object" && v !== null) }, { required: list(text) }),
  }),
});
const role = text;
const MESSAGES: Record<string, Rule> = {
  system: object({ role, content: text }),
  user: object({ role, content: text }),
  assistant: object(
    { role, content: rule("text or null", (v) => v === null || (typeof v === "string" && v.trim() !== "")) },
    {
      tool_calls: list(object({ id: text, type: oneOf("function"), function: object({ name, arguments: json }) })),
      reasoning_details: rule("a list", Array.isArray),
    },
  ),
  tool: object({ role, tool_call_id: text, content: json }),
};
const message: Rule = (value, at) => {
  const kind = MESSAGES[(value as { role: string } | null)?.role ?? ""];
  return kind ? kind(value, at) : [`${at}.role must be system, user, assistant or tool`];
};
/** How hard each model can be told to think, from its page. */
const EFFORTS: Record<string, string[]> = {
  "deepseek/deepseek-v4.1-flash": ["none", "low", "high", "max"],
  "google/gemini-3.8-flash": ["low", "medium", "high"],
};
const think: Rule = (value, at) => {
  const { model, messages } = value as { model: string; messages: Message[] };
  const shape = object(
    {
      model: oneOf(...Object.keys(EFFORTS)),
      messages: list(message),
      tools: list(tool),
      stream: oneOf(true),
      max_completion_tokens: rule("a low whole number", (v) => Number.isInteger(v) && Number(v) >= 16 && Number(v) <= 2000),
      provider: object(PRIVATE, { ...HOSTS, sort: oneOf("price", "throughput", "latency") }),
    },
    {
      reasoning: object({ effort: oneOf(...(EFFORTS[model] ?? [])) }),
      session_id: rule("text of at most 256 letters", (v) => typeof v === "string" && v.length > 0 && v.length <= 256),
      tool_choice: oneOf("auto", "none", "required"),
      temperature: rule("a number", (v) => typeof v === "number"),
    },
  )(value, at);
  return shape.length > 0 ? shape : checkOrder(messages);
};

export interface Message {
  role: string;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  reasoning_details?: unknown[];
}

/** One or two system messages at the top; every tool call answered straight after it was made; then the next word is ours. */
function checkOrder(messages: Message[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  let owed: string[] = [];
  messages.forEach((m, i) => {
    const at = `messages[${i}]`;
    if (m.role === "system" ? i > 1 : i === 0) problems.push(`${at}: a system message must be at the top, and there may be two`);
    if (m.role === "tool") {
      if (!owed.includes(m.tool_call_id!)) problems.push(`${at} answers a call that was not made just before`);
      owed = owed.filter((id) => id !== m.tool_call_id);
      return;
    }
    if (owed.length > 0) problems.push(`${at} comes before every call has its answer`);
    owed = (m.tool_calls ?? []).map((c) => c.id);
    for (const id of owed) {
      if (seen.has(id)) problems.push(`${at} uses the call id ${id} again`);
      seen.add(id);
    }
    if (m.role === "assistant" && !m.content && !m.tool_calls) problems.push(`${at} is empty`);
  });
  if (owed.length > 0) problems.push("the last calls have no answer");
  if (!["user", "tool"].includes(messages.at(-1)!.role)) problems.push("the last message must be the user's or a tool's");
  return problems;
}

const GEMINI_VOICES =
  "Zephyr Puck Charon Kore Fenrir Leda Orus Aoede Callirrhoe Autonoe Enceladus Iapetus Umbriel Algieba Despina Erinome Algenib " +
  "Rasalgethi Laomedeia Achernar Alnilam Schedar Gacrux Pulcherrima Achird Zubenelgenubi Vindemiatrix Sadachbia Sadaltager Sulafat";
/** The British and the Hindi ones of its 54 voices. */
const KOKORO = "(bf_(alice|emma|isabella|lily)|bm_(daniel|fable|george|lewis)|hf_(alpha|beta)|hm_(omega|psi))";
const sentence = rule("one plain sentence to read aloud", (v) => typeof v === "string" && /[\p{L}\p{N}]/u.test(v) && !/[*`|#\n]|\]\(/.test(v));
const speakWith = (voice: Rule, allowed: Record<string, Rule>, provider = object(PRIVATE, HOSTS)): Rule =>
  object({ model: text, input: sentence, voice, response_format: oneOf("pcm"), provider }, allowed);
const SPEAK: Record<string, Rule> = {
  "google/gemini-3.8-flash-lite-tts": speakWith(oneOf(...GEMINI_VOICES.split(" ")), { instructions: text, stream_format: oneOf("audio", "sse") }),
  // Lists no `instructions` and no events. Only one host blends voices: "hf_alpha(1)+bf_emma(9)".
  "hexgrad/kokoro-82m": (value, at) =>
    speakWith(
      like(new RegExp((value as { provider?: { only?: string[] } }).provider?.only?.[0] === "together" ? `^${KOKORO}(\\(\\d+\\)\\+${KOKORO}\\(\\d+\\))?$` : `^${KOKORO}$`)),
      { stream_format: oneOf("audio") },
    )(value, at),
  // Takes no directions but tags inside the text. Its only host does not promise to keep nothing, and a
  // request that asks for that is refused.
  "heygen/heygen-voice-1-turbo": speakWith(
    oneOf(..."nadine tabitha bram gareth noelle meredith sabrina lucian weston vincent soren elowen jocelyn marielle corinne kieran hugh ewan jonah iona cecily simon felicity rory".split(" ")),
    { stream_format: oneOf("audio") },
    // Told the language, it cannot take one for another. Seen on 25 December 2026: Hindi was refused as "not supported".
    object({ data_collection: oneOf("deny"), options: object({ heygen: object({ language: oneOf("en", "hi") }) }) }, HOSTS),
  ),
};
const speak: Rule = (value, at) => SPEAK[(value as { model: string }).model]?.(value, at) ?? [`${at}.model is not a voice model`];

/** Each of these makes, or changes, a public page about the app at OpenRouter. */
const NAMING_HEADERS = ["http-referer", "referer", "x-title", "x-openrouter-title", "x-openrouter-categories", "x-openrouter-app-visibility"];

function checkHeaders(headers: IncomingHttpHeaders, hasBody: boolean): string[] {
  return [
    ...NAMING_HEADERS.filter((h) => h in headers).map((h) => `the header ${h} names the app`),
    ...(/beckon/i.test(JSON.stringify(headers)) ? ["a header names the product"] : []),
    ...(hasBody && headers["content-type"] !== "application/json" ? ["the content type must be application/json"] : []),
  ];
}

// -- Answers ------------------------------------------------------------------------------------

type Path = "key" | "hear" | "think" | "speak";
const PATHS: Record<string, { path: Path; check: Rule | null }> = {
  "GET /key": { path: "key", check: null },
  "POST /audio/transcriptions": { path: "hear", check: hear },
  "POST /chat/completions": { path: "think", check: think },
  "POST /audio/speech": { path: "speak", check: speak },
};

/** One request and its answer. */
export class Exchange {
  readonly path: Path;
  // Checked above, so the tests may read it freely.
  readonly body: any;
  /** The answer is complete. */
  ended = false;
  /** The client went away before that. */
  dropped = false;
  readonly #response: ServerResponse;

  constructor(path: Path, body: unknown, response: ServerResponse) {
    this.path = path;
    this.body = body;
    this.#response = response;
    response.on("close", () => (this.dropped = !this.ended));
  }
  get running(): boolean {
    return !this.ended && !this.dropped;
  }
  begin(status: number, headers: Record<string, string>): void {
    // The real one does not say how long it keeps a connection. Without this line, Node would add it.
    this.#response.writeHead(status, { Connection: "keep-alive", ...headers });
    this.#response.flushHeaders();
  }
  /** Sent in two parts, because a network cuts wherever it likes. */
  async write(data: string | Uint8Array): Promise<void> {
    const bytes = Buffer.from(data);
    const cut = Math.floor(bytes.length * 0.6);
    for (const part of [bytes.subarray(0, cut), bytes.subarray(cut)]) {
      if (!this.running || part.length === 0) continue;
      this.#response.write(part);
      await sleep(0);
    }
  }
  end(data?: string): void {
    this.ended = true;
    this.#response.end(data);
  }
  json(status: number, body: unknown, headers: Record<string, string> = {}): void {
    this.begin(status, { "Content-Type": "application/json", ...headers });
    this.end(JSON.stringify(body));
  }
  /** The connection breaks. */
  drop(): void {
    this.ended = true;
    this.#response.destroy();
  }
}

export type Answer = (call: Exchange) => unknown;

/** What `GET /key` says about a key with a spending cap. */
export const keyInfo = (left: number | null): Answer => (call) =>
  call.json(200, {
    data: {
      label: "sk-or-v1-012...def", limit: left === null ? null : 25, limit_remaining: left, limit_reset: null, include_byok_in_limit: false,
      budgets: [], effective_budget: left === null ? null : { scope: "key_limit", limit_usd: 25, spend_usd: 25 - left, remaining_usd: left },
      usage: 1.5, usage_daily: 1.5, usage_weekly: 1.5, usage_monthly: 1.5, is_free_tier: false, is_management_key: false, expires_at: null,
    },
  });

/** Every refusal has this shape, and its code repeats the status. */
export const refused = (status: number, words: string, metadata?: object, headers: Record<string, string> = {}): Answer => (call) =>
  call.json(status, { error: { code: status, message: words, ...(metadata ? { metadata } : {}) } }, headers);

/**
 * With a low balance, the next request has to wait until the last ones are paid for. Recorded on 25
 * December 2026, with $9.47 left. The two minutes are not true: the next request was accepted as soon
 * as the one before it was complete.
 */
export const unsettled: Answer = refused(
  402,
  "This request would exceed your available credits given your current in-flight requests. Retry after in-flight requests settle, or add credits.",
  { reason: "in_flight_budget_exhausted", limit_source: "openrouter_in_flight_budget", remedy_hint: "Retry after your in-flight requests settle (see the Retry-After header)." },
  { "Retry-After": "120" },
);

/** A different answer each time, for a request that is made again. */
export function inTurn(...answers: Answer[]): Answer {
  return (call) => answers.shift()!(call);
}

/** Takes the request and never answers. */
export const silent: Answer = () => {};

export const heard = (words: string, usage: object | null = { seconds: 1.6, cost: 0.0000444 }): Answer => (call) =>
  call.json(200, { text: words, ...(usage ? { usage } : {}) }, { "X-Generation-Id": "gen-stt-1798170000-9dKq2mZt7LwXb4Rc" });

/** A piece of text, any other change to the message, or something to do or to wait for. */
export type Step = string | { tool_calls: object[] } | { reasoning_details: object[] } | ((call: Exchange) => unknown);

export const USAGE = {
  prompt_tokens: 8200, completion_tokens: 21, total_tokens: 8221, cost: 0.00041, is_byok: false,
  cost_details: { upstream_inference_cost: null, upstream_inference_prompt_cost: 0.0003978, upstream_inference_completions_cost: 0.0000122 },
  prompt_tokens_details: { cached_tokens: 7900 }, completion_tokens_details: { reasoning_tokens: 0 },
};

/** One line of a stream. */
export const chunk = (delta: object, reason: string | null, more: object = {}): string =>
  `data: ${JSON.stringify({
    id: "gen-1798170001-Vq3XbT0nKcYw8RmE", object: "chat.completion.chunk", created: 1798170001, model: "deepseek/deepseek-v4.1-flash", provider: "DeepInfra",
    choices: [{ index: 0, delta, logprobs: null, finish_reason: reason, native_finish_reason: reason }], ...more,
  })}\n\n`;

interface Ending {
  /** Null: the stream says nothing about how it finished. */
  reason?: string | null;
  usage?: object | null;
  /** The documentation repeats the reason on the last chunk; recorded streams have an empty list there. */
  usageForm?: "repeated" | "empty";
  done?: boolean;
}

/** A streamed answer of the text model. */
export function answered(steps: Step[], ending: Ending = {}): Answer {
  const called = steps.some((s) => typeof s === "object" && "tool_calls" in s);
  const { reason = called ? "tool_calls" : "stop", usage = USAGE, usageForm = "repeated", done = true } = ending;
  return async (call) => {
    call.begin(200, { "Content-Type": "text/event-stream", "X-Generation-Id": "gen-1798170001-Vq3XbT0nKcYw8RmE" });
    await call.write(": OPENROUTER PROCESSING\n\n");
    for (const step of steps) {
      if (typeof step === "function") await step(call);
      else await call.write(chunk({ role: "assistant", content: null, ...(typeof step === "string" ? { content: step } : step) }, null));
      if (!call.running) return;
    }
    if (reason) await call.write(chunk({ content: "", role: "assistant" }, reason));
    if (usage) await call.write(usageForm === "repeated" ? chunk({ content: "", role: "assistant" }, reason, { usage }) : chunk({}, null, { choices: [], usage }));
    if (done) await call.write("data: [DONE]\n\n");
    if (call.running) call.end();
  };
}

/** The calls of one answer, each whole in one piece. */
export const toolCalls = (...calls: { id: string; name: string; args: object | string }[]): Step => ({
  tool_calls: calls.map(({ id, name, args }, index) => ({
    index, id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
  })),
});

/** The sound of a sentence: 20 ms for each letter, and different for every sentence. */
export function speechFor(words: string, rate = 24_000): Int16Array {
  const start = [...words].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 30_011, 7);
  return Int16Array.from({ length: (words.length * rate) / 50 }, (_, i) => ((start + i * 7) % 60_000) - 30_000);
}

interface Speaking {
  /** Null: the header leaves the rate out. */
  rate?: number | null;
  sound?: Int16Array;
  /** Runs after the first piece of sound. */
  halfway?: (call: Exchange) => unknown;
}

/** Raw sound, in pieces that end in the middle of a sample. */
export function spoken({ rate = 24_000, sound, halfway }: Speaking = {}): Answer {
  return async (call) => {
    const bytes = toBytes(sound ?? speechFor(call.body.input));
    call.begin(200, {
      "Content-Type": rate === null ? "audio/pcm" : `audio/pcm;rate=${rate};channels=1`,
      "X-Generation-Id": "gen-tts-1791408882-gsi0JmqAdk574VPMDHMH",
    });
    for (let at = 0; at < bytes.length; at += 4801) {
      if (!call.running) return;
      await call.write(bytes.subarray(at, at + 4801));
      if (at === 0) await halfway?.(call);
    }
    if (call.running) call.end();
  };
}

// -- The server ---------------------------------------------------------------------------------

/** The answers in the order they are needed. One request more than that is a mistake. */
export interface Script {
  key?: Answer;
  hear?: Answer[];
  think?: Answer[];
  /** By sentence, because two of them can arrive in either order. The others are spoken normally. */
  speak?: Record<string, Answer>;
}

export interface OpenRouterStandIn {
  url: string;
  /** Everything that was wrong with a request. */
  problems: string[];
  calls: Exchange[];
  of(path: Path): Exchange[];
  /** How many connections have been opened to it. */
  opened(): number;
  /** Waits for a request and returns it. */
  arrived(path: Path, count: number): Promise<Exchange>;
  /** The most sentences that were being spoken at the same moment. */
  mostSpeaking(): number;
  close(): Promise<void>;
}

export async function startOpenRouter(script: Script): Promise<OpenRouterStandIn> {
  const problems: string[] = [];
  const calls: Exchange[] = [];
  const left = { hear: [...(script.hear ?? [])], think: [...(script.think ?? [])] };
  const tools = new Map<string, string>();
  let most = 0;
  let opened = 0;

  const answerTo = (call: Exchange): Answer => {
    if (call.path === "key") return script.key ?? keyInfo(null);
    if (call.path === "speak") return script.speak?.[call.body.input] ?? spoken();
    const next = left[call.path].shift();
    if (next) return next;
    problems.push(`${call.path}: one request more than expected`);
    return refused(500, "Internal Server Error");
  };

  const server = createServer(async (request, response) => {
    let sent = "";
    try {
      for await (const part of request.setEncoding("utf8")) sent += part;
    } catch {
      return; // The client went away while it was still sending.
    }
    const known = PATHS[`${request.method} ${request.url}`];
    if (!known) {
      problems.push(`${request.method} ${request.url} is not a request the lab should make`);
      response.writeHead(404).end();
      return;
    }
    const body: unknown = sent ? JSON.parse(sent) : null;
    const call = new Exchange(known.path, body, response);
    calls.push(call);
    most = Math.max(most, calls.filter((c) => c.path === "speak" && c.running).length);
    // The real answer to a key it does not know, seen on 25 December 2026.
    if (request.headers.authorization !== `Bearer ${KEY}`) return refused(401, "User not found.")(call);

    const wrong = [...checkHeaders(request.headers, body !== null), ...(known.check?.(body, "body") ?? [])];
    if (known.path === "think" && wrong.length === 0) {
      const { session_id: session, tools: list } = call.body as { session_id: string; tools: unknown };
      // A list that changes throws away what the host remembers of the long prompt.
      if (tools.has(session) && tools.get(session) !== JSON.stringify(list)) wrong.push("the tools changed during the conversation");
      tools.set(session, JSON.stringify(list));
    }
    if (wrong.length > 0) {
      problems.push(...wrong.map((w) => `${known.path}: ${w}`));
      return refused(400, "Invalid request parameters")(call);
    }
    await answerTo(call)(call);
  });
  // Longer than the client keeps a connection, as the real one does.
  server.keepAliveTimeout = 120_000;
  server.on("connection", () => opened++);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const of = (path: Path): Exchange[] => calls.filter((c) => c.path === path);
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    problems,
    calls,
    of,
    opened: () => opened,
    async arrived(path, count) {
      for (let waited = 0; waited < 5000; waited++) {
        const call = of(path)[count - 1];
        if (call) return call;
        await sleep(1);
      }
      throw new Error(`Request ${count} for "${path}" never came. So far: ${calls.map((c) => c.path).join(", ")}`);
    },
    mostSpeaking: () => most,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
