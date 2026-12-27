import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Answer, checkOrder, Exchange, list, like, object, oneOf, type Rule, rule, speechFor, spoken, text, tool } from "./openrouter.ts";

/**
 * Stands in for Together AI in tests, as far as its own packages, its OpenAPI file and its guides describe it (together-ai 1.4.0,
 * together 3.7.0 and github.com/togethercomputer/skills, read on 26 December 2026). Nobody has tried the real one yet. So it is
 * strict about what is sent, and what is not described anywhere stands in the comments.
 */

export const KEY = "tgp_v1_0123456789abcdef";

const HINDI = /\p{Script=Devanagari}/u;
const number = (from: number, to: number): Rule => rule(`a whole number from ${from} to ${to}`, (v) => Number.isInteger(v) && Number(v) >= from && Number(v) <= to);
const think: Rule = (value, at) => {
  const { messages, tools } = value as { messages: never; tools?: unknown };
  const shape = object(
    { model: oneOf("deepseek-ai/DeepSeek-V4.1-Flash"), messages: list(rule("a message", (v) => typeof v === "object" && v !== null)), stream: oneOf(true), max_tokens: number(1, 2_000), reasoning: object({ enabled: oneOf(false) }) },
    { tools: list(tool), tool_choice: tools ? oneOf("auto", "none", "required") : () => ["tool_choice is only allowed with tools"] },
  )(value, at);
  return shape.length > 0 ? shape : checkOrder(messages);
};
/** Its Kokoro blends voices with weights. "raw" without `stream` is plain sound, 16 bits, always with 24 kHz. A missing language means English. */
const speak: Rule = (value, at) => {
  const { input, language = "en" } = value as { input: string; language?: string };
  const shape = object({
    model: oneOf("hexgrad/Kokoro-82M"), input: text, voice: like(/^[a-z]{2}_[a-z]+(\(\d+\)\+[a-z]{2}_[a-z]+\(\d+\))?$/), response_format: oneOf("raw"), response_encoding: oneOf("pcm_s16le"),
  }, { language: oneOf("en", "hi") })(value, at);
  return HINDI.test(input) && language !== "hi" ? [...shape, `${at} is Hindi, and would be read as English`] : shape;
};

type Path = "whoami" | "hear" | "think" | "speak";
const PATHS: Record<string, Path> = { "GET /v3/whoami": "whoami", "POST /v1/audio/transcriptions": "hear", "POST /v1/chat/completions": "think", "POST /v1/audio/speech": "speak" };

export interface Script {
  whoami?: Answer;
  hear?: Answer[];
  think?: Answer[];
  speak?: Record<string, Answer>;
}

/** Errors have a type and often a code. The 402 is described only in words, so its body is a guess. */
export const refused = (status: number, message: string, type: string, code?: string): Answer => (call) => call.json(status, { error: { message, type, ...(code ? { code } : {}) } });
/** What it does with Hindi when it is not told to find out the language: it takes it for English, and writes that. */
export const AS_ENGLISH = "Do it for me, please.";
export const heard = (words: string): Answer => (call) => call.json(200, { text: HINDI.test(words) && (call.body.language ?? "en") === "en" ? AS_ENGLISH : words });

/** The parts of a form, in the order in which they were sent. */
const partsOf = (type: string, body: Buffer): { name: string; file: boolean; type: string | undefined; value: Buffer }[] => {
  const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(type)?.[1];
  if (!boundary) throw new Error("this is no form");
  const parts = [];
  for (let at = body.indexOf(`--${boundary}\r\n`); at >= 0;) {
    const from = at + boundary.length + 4;
    const next = body.indexOf(`\r\n--${boundary}`, from);
    const head = body.indexOf("\r\n\r\n", from);
    const lines = body.toString("latin1", from, head);
    parts.push({ name: /name="([^"]*)"/.exec(lines)![1]!, file: /filename="/.test(lines), type: /content-type: (.+)/i.exec(lines)?.[1]?.trim(), value: body.subarray(head + 4, next) });
    at = body.indexOf(`--${boundary}\r\n`, next);
  }
  return parts;
};

export interface TogetherStandIn {
  url: string;
  problems: string[];
  calls: { path: Path; body: any }[];
  of(path: Path): any[];
  close(): Promise<void>;
}

export const startTogether = async (script: Script): Promise<TogetherStandIn> => {
  const problems: string[] = [];
  const calls: { path: Path; body: any }[] = [];
  const left = { hear: [...(script.hear ?? [])], think: [...(script.think ?? [])] };
  const server = createServer(async (request, response) => {
    const pieces: Buffer[] = [];
    try { for await (const piece of request) pieces.push(piece as Buffer); } catch { return; }
    const sent = Buffer.concat(pieces);
    const path = PATHS[`${request.method} ${request.url}`];
    const answer = (given: Answer, body: unknown): unknown => given(new Exchange("think", body, response));
    if (!path) {
      problems.push(`${request.method} ${request.url} is not a request that should be made`);
      return void answer(refused(404, "Not found", "not_found_error"), null);
    }
    if (request.headers.authorization !== `Bearer ${KEY}`) return void answer(refused(401, "Invalid API key provided.", "invalid_request_error", "invalid_api_key"), null);
    if (/beckon/i.test(JSON.stringify(request.headers))) problems.push("a header names the product");

    const wrong: string[] = [];
    let body: any = null;
    if (path === "hear") {
      const parts = partsOf(request.headers["content-type"] ?? "", sent);
      body = Object.fromEntries(parts.map((part) => [part.name, part.file ? part.value : part.value.toString("utf8")]));
      const names = parts.map((part) => part.name);
      if (names[0] !== "model" || names.at(-1) !== "file" || names.some((name, i) => names.indexOf(name) !== i || !["model", "language", "prompt", "response_format", "file"].includes(name))) wrong.push(`the parts are ${names.join()}`);
      if (body.model !== "openai/whisper-large-v3" || (body.response_format ?? "json") !== "json") wrong.push("the model or the format is not known");
      if (!/^(auto|[a-z]{2})$/.test(body.language ?? "en")) wrong.push("the language is not known");
      if (parts.at(-1)!.type !== "audio/wav" || body.file.toString("latin1", 0, 4) !== "RIFF" || body.file.readUInt32LE(24) !== 16_000) wrong.push("the file is no WAV file with 16 kHz");
    } else if (path !== "whoami") {
      if (request.headers["content-type"] !== "application/json") wrong.push("the content type must be application/json");
      body = JSON.parse(sent.toString("utf8"));
      wrong.push(...(path === "think" ? think : speak)(body, "body"));
    }
    calls.push({ path, body });
    if (wrong.length > 0) {
      problems.push(...wrong.map((what) => `${path}: ${what}`));
      return void answer(refused(400, "Invalid request parameters", "invalid_request_error", "invalid_params"), body);
    }
    if (path === "whoami") return void answer(script.whoami ?? ((call) => call.json(200, { type: "project_api_key" })), body);
    // What the header says about raw sound is not described. Its packages ask for "application/octet-stream".
    if (path === "speak") return void answer(script.speak?.[body.input] ?? spoken({ type: "application/octet-stream", sound: speechFor(body.input) }), body);
    const next = left[path].shift();
    if (!next) problems.push(`${path}: one request more than expected`);
    return void answer(next ?? refused(500, "Internal error", "server_error"), body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, problems, calls, of: (path) => calls.filter((call) => call.path === path).map((call) => call.body),
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};
