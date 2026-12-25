/** Reads one streamed answer of the text model. */
import { ChainError, refusal } from "./openrouter.ts";

export interface Call {
  /** As the model gave it. It can be empty, or used before. */
  id: string;
  name: string;
  /** JSON as text, unchecked. */
  arguments: string;
}

/** The model's record of its own thinking. Some models refuse a tool result unless it comes back. */
export interface Thinking {
  type: string;
  text?: string | null;
  summary?: string | null;
  signature?: string | null;
  format?: string | null;
}

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  cost?: number | null;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

export type Part =
  | { type: "text"; text: string }
  /** No more text will come: the model has turned to its tools (`calls`), or it has finished. */
  | { type: "text-end"; calls: boolean }
  /** This call is complete, because the model has begun the next one. */
  | { type: "call"; call: Call }
  /** The model has finished properly. Only now is the last tool call safe to run. `calls` are all of them. `thinking` is to go back with them. */
  | { type: "end"; calls: Call[]; thinking: Thinking[] | null }
  | { type: "usage"; usage: ChatUsage };

interface Piece {
  index?: number;
  id?: string | null;
  function?: { name?: string | null; arguments?: string | null };
}
interface Chunk {
  error?: { code?: number };
  usage?: ChatUsage | null;
  choices?: {
    delta?: { content?: string | null; tool_calls?: Piece[] | null; reasoning_details?: Thinking[] | null };
    finish_reason?: string | null;
  }[];
}
type Growing = Call & { index: number | undefined };

/**
 * The `data:` lines of an event stream. Lines that start with a colon only keep the connection open.
 * A last line without its line break was cut off, and is dropped.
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

/** `alive` is told about every sign of life, with the number of letters the model wrote. */
export async function* readReply(body: AsyncIterable<Uint8Array>, model: string, alive: (letters: number) => void): AsyncGenerator<Part> {
  const calls: Growing[] = [];
  let given = 0;
  let thinking: Thinking[] | null = null;
  let finished = false;
  let complete = false;
  for await (const data of dataLines(body)) {
    if (data === "[DONE]") {
      complete = true;
      continue;
    }
    const chunk = JSON.parse(data) as Chunk;
    // The status is still 200 when the answer fails half-way, or at once.
    if (chunk.error) throw refusal(chunk.error.code ?? 502, chunk.error, model);
    const choice = chunk.choices?.[0];
    const { content, tool_calls: pieces, reasoning_details: thoughts } = choice?.delta ?? {};
    alive((content?.length ?? 0) + (pieces ?? []).reduce((sum, p) => sum + (p.function?.arguments?.length ?? 0), 0));
    if (content) yield { type: "text", text: content };
    if (thoughts) thinking = join(thinking ?? [], thoughts);
    if (pieces?.length) {
      if (calls.length === 0) yield { type: "text-end", calls: true };
      for (const piece of pieces) add(calls, piece);
      // In order. Pieces of several calls can arrive mixed, so one counts as complete only when its JSON is.
      for (; given < calls.length - 1 && isJson(calls[given]!.arguments); given++) {
        yield { type: "call", call: plain(calls[given]!) };
      }
    }
    // The reason comes twice: the second time on the chunk that brings the usage.
    if (choice?.finish_reason && !finished) {
      finished = true;
      yield { type: "text-end", calls: calls.length > 0 };
      yield end(choice.finish_reason, calls, thinking, model, given);
    }
    if (chunk.usage) {
      complete = true;
      yield { type: "usage", usage: chunk.usage };
    }
  }
  if (finished) return;
  if (!complete) throw new ChainError("network", "cut_off", broken("broke off", given, "Try again."));
  // Some hosts finish without giving a reason.
  yield { type: "text-end", calls: calls.length > 0 };
  yield end("stop", calls, thinking, model, given);
}

/** An action goes out as soon as the model has begun the next one, so some can have been run by then. */
const broken = (how: string, given: number, advice: string): string =>
  `The text model's answer ${how}, so ${given > 0 ? "its last action was not run. Check what was done before that, then ask again." : `no action from it was run. ${advice}`}`;

/** The calls decide, not the reason: some models say "stop" although they called a tool. */
function end(reason: string, calls: Growing[], thinking: Thinking[] | null, model: string, given: number): Part {
  if (reason === "error") throw refusal(502, null, model);
  if (reason === "content_filter") {
    throw new ChainError("refused", reason, `The model's host blocked the answer (${model}). Try other words.`);
  }
  if (calls.length > 0 && reason !== "stop" && reason !== "tool_calls") {
    throw new ChainError("other", reason, broken("was cut off at its length limit", given, "Ask for less at once."));
  }
  return {
    type: "end",
    calls: calls.map(plain),
    // Google and Anthropic refuse a thought in plain text that has lost its signature.
    thinking: thinking && thinking.filter((t) => t.type !== "reasoning.text" || t.signature || !/gemini|claude/.test(t.format ?? "")),
  };
}

const plain = ({ index: _, ...call }: Growing): Call => call;

/** The pieces of several calls can arrive mixed, and hosts differ in how they mark them. */
function add(calls: Growing[], piece: Piece): void {
  const { index, id } = piece;
  const name = piece.function?.name ?? "";
  const text = piece.function?.arguments ?? "";
  const known = index === undefined ? calls.at(-1) : calls.findLast((c) => c.index === index);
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
}

/** Neighbouring pieces of text are one thought. Encrypted ones stay apart and unchanged. */
function join(all: Thinking[], pieces: Thinking[]): Thinking[] {
  for (const piece of pieces) {
    const last = all.at(-1);
    const field = piece.type === "reasoning.text" ? "text" : piece.type === "reasoning.summary" ? "summary" : null;
    if (!field || last?.type !== piece.type || last.signature) {
      all.push({ ...piece });
      continue;
    }
    last[field] = (last[field] ?? "") + (piece[field] ?? "");
    if (piece.signature) last.signature = piece.signature;
    if (piece.format) last.format ??= piece.format;
  }
  return all;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
