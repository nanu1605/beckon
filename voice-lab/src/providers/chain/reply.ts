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
  /** No more text will come: the model has turned to its tools, or it has finished. */
  | { type: "text-end" }
  /** The model has finished properly. Only now is a tool call safe to run. `thinking` is to go back with it. */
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
      if (calls.length === 0) yield { type: "text-end" };
      for (const piece of pieces) add(calls, piece);
    }
    // The reason comes twice: the second time on the chunk that brings the usage.
    if (choice?.finish_reason && !finished) {
      finished = true;
      yield { type: "text-end" };
      yield end(choice.finish_reason, calls, thinking, model);
    }
    if (chunk.usage) {
      complete = true;
      yield { type: "usage", usage: chunk.usage };
    }
  }
  if (finished) return;
  if (!complete) throw new ChainError("network", "cut_off", "The text model's answer broke off, so no action from it was run. Try again.");
  // Some hosts finish without giving a reason.
  yield { type: "text-end" };
  yield end("stop", calls, thinking, model);
}

/** The calls decide, not the reason: some models say "stop" although they called a tool. */
function end(reason: string, calls: Growing[], thinking: Thinking[] | null, model: string): Part {
  if (reason === "error") throw refusal(502, null, model);
  if (reason === "content_filter") {
    throw new ChainError("refused", reason, `The model's host blocked the answer (${model}). Try other words.`);
  }
  if (calls.length > 0 && reason !== "stop" && reason !== "tool_calls") {
    throw new ChainError("other", reason, "The text model's answer was cut off at its length limit, so no action from it was run. Ask for less at once.");
  }
  return {
    type: "end",
    calls: calls.map(({ index: _, ...call }) => call),
    // Google and Anthropic refuse a thought in plain text that has lost its signature.
    thinking: thinking && thinking.filter((t) => t.type !== "reasoning.text" || t.signature || !/gemini|claude/.test(t.format ?? "")),
  };
}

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
