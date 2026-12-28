import type { Response } from "undici";
import { readJson } from "./connection.ts";
import { noUsage, type ProviderUsage, type ToolDefinition, VoiceFailure } from "./provider.ts";
import { type Call, type Job, job, type Message, type Part, type Refusal } from "./services.ts";

/**
 * How companies with addresses like those of OpenAI take a conversation and stream an answer. Nearly all of them do, with
 * small differences, and the hosts behind them differ as well.
 */

/** The model's record of its own thinking. Some models refuse the result of an action unless it comes back. */
interface Thinking {
  type: string;
  text?: string | null;
  summary?: string | null;
  signature?: string | null;
  format?: string | null;
}

interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number | null;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

interface Piece {
  index?: number;
  id?: string | null;
  function?: { name?: string | null; arguments?: string | null };
}
interface Chunk {
  error?: { code?: number };
  usage?: ChatUsage | null;
  choices?: {
    delta?: { content?: string | null; tool_calls?: Piece[] | null; reasoning_details?: Thinking[] | null; reasoning_content?: string | null };
    finish_reason?: string | null;
  }[];
}
type Growing = Call & { index: number | undefined };

const inDialect = (message: Message): object => {
  switch (message.role) {
    case "tool": return { role: "tool", tool_call_id: message.callId, content: message.text };
    case "assistant": return {
      role: "assistant", content: message.text,
      ...(message.calls ? { tool_calls: message.calls.map(({ id, name, arguments: args }) => ({ id, type: "function", function: { name, arguments: args } })) } : {}),
      ...(message.thinking ? { reasoning_details: message.thinking } : {}),
    };
    default: return { role: message.role, content: message.text };
  }
};

/** The part of a question that all of these companies take. */
export const question = (messages: Message[], tools: ToolDefinition[], wordsOnly = false): object => ({
  messages: messages.map(inDialect), stream: true,
  ...(tools.length > 0 ? { tools: tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })) } : {}),
  ...(tools.length > 0 && wordsOnly ? { tool_choice: "none" } : {}),
});

/**
 * The `data:` lines of an event stream. Lines that begin with a colon only keep the connection open. A last line without its
 * line break was cut off, and is dropped.
 */
export async function* dataLines(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const bytes of body) {
    const lines = (rest + decoder.decode(bytes, { stream: true })).split(/\r?\n/);
    rest = lines.pop()!;
    for (const line of lines) if (line.startsWith("data:")) yield line.slice(5).trim();
  }
}

interface Reading {
  refusal: Refusal;
  /** So many letters were written. */
  wrote(letters: number): void;
  /** The numbers of the company, which come at the end. */
  usage(numbers: ChatUsage): void;
}

/** So long an answer that is complete waits for the numbers of its company. They come at once, or the estimate has to do. */
const NUMBERS_MS = 1_000;
/** On the low side, so that an estimated cost is too high rather than too low. */
const LETTERS_PER_TOKEN = 3;
/** What a company can have counted. Everything else is a mistake, and would make a broken-off request cost a fortune. */
const POSSIBLE = { least: 1, most: 8 };

/** Asks the text model of one company. Its requests count themselves. */
export const createAsker = (send: (signal: AbortSignal, body: object) => Promise<Response>, refusal: Refusal) => {
  /** Learned from the company's own count. */
  let lettersPerToken = LETTERS_PER_TOKEN;
  return (price: string, body: object, signal: AbortSignal): Job<Part> => {
    const sent = JSON.stringify(body).length;
    let written = 0;
    const estimate = (): ProviderUsage => ({ ...noUsage(price), input: { ...noUsage(price).input, text: Math.ceil(sent / lettersPerToken) }, output: { text: Math.ceil(written / LETTERS_PER_TOKEN), audio: 0 } });
    return job(signal, estimate, async function* (tell) {
      // Nobody reads on after the end, whatever the host still does.
      const reading = new AbortController();
      try {
        const response = await send(AbortSignal.any([signal, reading.signal]), body);
        if (response.headers.get("content-type")?.includes("json")) {
          await readJson(response, refusal);
          throw new VoiceFailure("protocol", "no_stream");
        }
        yield* readReply(response.body!, {
          refusal, wrote: (letters) => { written += letters; },
          usage({ prompt_tokens: read, completion_tokens, cost, prompt_tokens_details }) {
            // A number that is missing is not zero. The estimate is better.
            if (read === undefined || completion_tokens === undefined) return;
            const cached = prompt_tokens_details?.cached_tokens ?? 0;
            if (read > 0) lettersPerToken = Math.min(POSSIBLE.most, Math.max(POSSIBLE.least, sent / read));
            tell({
              ...noUsage(price), input: { ...noUsage(price).input, text: read - cached, cached_text: cached }, output: { text: completion_tokens, audio: 0 },
              ...(typeof cost === "number" ? { reported_cost_usd: cost } : {}),
            });
          },
        });
      } finally {
        reading.abort();
      }
    });
  };
};

/** Reads one streamed answer of the text model. */
async function* readReply(body: AsyncIterable<Uint8Array>, { refusal, wrote, usage }: Reading): AsyncGenerator<Part> {
  const calls: Growing[] = [];
  let given = 0;
  let thinking: Thinking[] | undefined;
  let said = false;
  let finished = false;
  let complete = false;
  const finish = function* (reason: string): Generator<Part> {
    const last = end(reason, calls, thinking, refusal);
    // The user would wait for an answer that never comes.
    if (!said && calls.length === 0) throw new VoiceFailure("protocol", "empty");
    yield { type: "text-end", calls: calls.length > 0 };
    yield last;
  };
  for await (const data of untilComplete(dataLines(body), () => finished)) {
    if (data === "[DONE]") {
      complete = true;
      continue;
    }
    const chunk = JSON.parse(data) as Chunk;
    // The status is still 200 when the answer fails half-way, or at once.
    if (chunk.error && !finished) throw refusal(chunk.error.code ?? 502, chunk.error);
    const choice = chunk.choices?.[0];
    const { content, tool_calls: pieces, reasoning_details: thoughts, reasoning_content: thought } = choice?.delta ?? {};
    wrote((content?.length ?? 0) + (pieces ?? []).reduce((sum, piece) => sum + (piece.function?.arguments?.length ?? 0), 0));
    if (content) {
      said ||= /\S/.test(content);
      yield { type: "text", text: content };
    }
    if (thoughts?.length) thinking = join(thinking ?? [], thoughts);
    if (thoughts?.length || thought) yield { type: "alive" };
    if (pieces?.length) {
      if (calls.length === 0) yield { type: "text-end", calls: true };
      for (const piece of pieces) add(calls, piece);
      // In order. The pieces of several calls can arrive mixed, so one counts as complete only when its JSON is.
      for (; given < calls.length - 1 && isJson(calls[given]!.arguments); given += 1) yield { type: "call", call: plain(calls[given]!) };
      yield { type: "alive" };
    }
    // The reason comes twice: the second time on the chunk that brings the usage.
    if (choice?.finish_reason && !finished) {
      finished = true;
      yield* finish(choice.finish_reason);
    }
    if (chunk.usage) {
      complete = true;
      usage(chunk.usage);
    }
  }
  if (finished) return;
  if (!complete) throw new VoiceFailure("network", "cut_off");
  yield* finish("stop"); // some hosts give no reason
}

/** Once all is said, a host that does not hang up and a connection that breaks spoil nothing any more. */
async function* untilComplete(lines: AsyncGenerator<string>, said: () => boolean): AsyncGenerator<string> {
  let timer: NodeJS.Timeout | undefined;
  try {
    for (;;) {
      const next = lines.next();
      const waits = said() ? new Promise<void>((resolve) => { timer = setTimeout(resolve, NUMBERS_MS); }) : undefined;
      const line = await (waits ? Promise.race([next.catch(() => undefined), waits]) : next);
      clearTimeout(timer);
      if (!line || line.done) return;
      yield line.value;
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Not cut off. The calls decide the rest: some models say "stop" although they have called something. */
const PROPER: ReadonlySet<string> = new Set(["stop", "eos", "tool_calls", "function_call"]);
const TOO_LONG: ReadonlySet<string> = new Set(["length", "max_tokens"]);

/**
 * The most tokens of a reply. A spoken one needs about 60. With actions, it can hold a document of about four pages, or a list of files that
 * are to be moved. OpenRouter holds back credit for the whole allowance of every request, so it is no higher.
 */
export const mostTokens = (withTools: boolean): number => (withTools ? 6_000 : 1_500);

const end = (reason: string, calls: Growing[], thinking: Thinking[] | undefined, refusal: Reading["refusal"]): Part => {
  if (reason === "error") throw refusal(502, null);
  if (reason === "content_filter") throw new VoiceFailure("refused", reason);
  // It was longer than a reply may be, which is no fault of the host. Its last call is cut off as well.
  const cut = calls.length > 0 && TOO_LONG.has(reason);
  if (calls.length > 0 && !cut && !PROPER.has(reason)) throw new VoiceFailure("other", /^\w{1,40}$/.test(reason) ? reason : "cut_off");
  return {
    type: "end", calls: (cut ? calls.slice(0, -1) : calls).map(plain), ...(cut ? { cut } : {}),
    // Google and Anthropic refuse a thought in plain text that has lost its signature.
    thinking: thinking?.filter((t) => t.type !== "reasoning.text" || t.signature || !/gemini|claude/.test(t.format ?? "")),
  };
};

const plain = ({ index: _, ...call }: Growing): Call => call;

/** The pieces of several calls can arrive mixed, and hosts differ in how they mark them. */
const add = (calls: Growing[], piece: Piece): void => {
  const { index, id } = piece;
  const name = piece.function?.name ?? "";
  const text = piece.function?.arguments ?? "";
  const known = index === undefined ? calls.at(-1) : calls.findLast((call) => call.index === index);
  // A different id is a new call, even under a number that was used before.
  const other = known && (id ? known.id !== "" && id !== known.id : index === undefined && name !== "" && name !== known.name);
  if (!known || other) {
    calls.push({ index, id: id ?? "", name, arguments: text });
    return;
  }
  known.id ||= id ?? "";
  known.name ||= name;
  // Some hosts send the whole arguments once more at the end.
  if (text !== known.arguments || !isJson(text)) known.arguments += text;
};

/** Neighbouring pieces of text are one thought. Encrypted ones stay apart and unchanged. */
const join = (all: Thinking[], pieces: Thinking[]): Thinking[] => {
  for (const piece of pieces) {
    const last = all.at(-1);
    const field = piece.type === "reasoning.text" ? "text" : piece.type === "reasoning.summary" ? "summary" : undefined;
    if (!field || last?.type !== piece.type || last.signature) {
      all.push({ ...piece });
      continue;
    }
    last[field] = (last[field] ?? "") + (piece[field] ?? "");
    if (piece.signature) last.signature = piece.signature;
    if (piece.format) last.format ??= piece.format;
  }
  return all;
};

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};
