import { setTimeout as sleep } from "node:timers/promises";
import type { Response } from "undici";
import type { Log } from "../lib/log.ts";
import { type Access, Connection, readJson, readWords } from "./connection.ts";
import { createAsker, mostTokens, question } from "./dialect.ts";
import { inOurLetters } from "./letters.ts";
import { noUsage, type ProviderUsage, VoiceFailure } from "./provider.ts";
import { aloneInHindi, type AskPlanner, failureOf, job, type Question, type Services, TurnedDown, voiceFor } from "./services.ts";
import type { OpenRouterModels } from "./settings.ts";
import { INPUT_BYTES_PER_MS, readSound, wavOf } from "./sound.ts";

/**
 * Hears, thinks and speaks through OpenRouter. Its API is described at https://openrouter.ai/docs (read on 25 December 2026).
 * Much of what stands here was found out in Phase 0 with real conversations, and is written nowhere else.
 */

const ADDRESS = "https://openrouter.ai/api/v1";
/** Only hosts that neither keep what they are sent nor train on it. */
const PRIVATE = { data_collection: "deny", zdr: true };

/** OpenRouter's code for "the money for your last requests is still being settled". */
const UNSETTLED = "openrouter_in_flight_budget";
/** How a request waits for that: it is made again after `againMs`, and given up after `limitMs`. */
export interface Settling { againMs: number; limitMs: number }

/** After a host was silent, another one is asked first for a while. Otherwise every turn would wait for the silent one again. */
const AVOID_MS = 5 * 60_000;

/** What a refusal means. The status alone does not say it: a spent cap comes as 403, and by one page also as 402. */
const refusal = (status: number, error: unknown): VoiceFailure => {
  const details = (error as { metadata?: { limit_source?: unknown; error_type?: unknown } } | null)?.metadata;
  const word = (value: unknown): string | undefined => (typeof value === "string" && /^[a-z0-9_]{1,60}$/.test(value) ? value : undefined);
  const limit = word(details?.limit_source);
  const code = limit ?? word(details?.error_type) ?? String(status);
  if (limit === UNSETTLED) return new VoiceFailure("rate_limit", code);
  if (limit && /key_limit|_budget$/.test(limit)) return new VoiceFailure("quota", code);
  switch (status) {
    case 401: return new VoiceFailure("auth", code);
    case 402: return new VoiceFailure("quota", code);
    case 403: return new VoiceFailure("refused", code);
    // No host has this model and keeps no data. It is a wrong setting.
    case 404: return new VoiceFailure("other", code);
    case 408: case 504: case 524: return new VoiceFailure("timeout", code);
    case 429: return new VoiceFailure("rate_limit", code);
    case 400: case 413: case 422: return new VoiceFailure("protocol", code);
    default: return new VoiceFailure("outage", code);
  }
};

export const createOpenRouter = (access: Access, models: OpenRouterModels, { log, settling = { againMs: 300, limitMs: 6_000 } }: { log?: Log; settling?: Settling } = {}): Services => {
  const connection = new Connection(access, ADDRESS, "/key", refusal);
  /** Which host is asked first, and until when. */
  let first = { host: 0, until: 0 };
  /** Questions that a host has answered. Whoever answers the same one after it is not the better host. */
  const answered = new WeakSet<Question>();

  /** A low balance is not final: the next request only has to wait until the last ones are paid for. */
  const send = async (path: string, signal: AbortSignal, body: object): Promise<Response> => {
    for (const from = performance.now(); ; ) {
      try {
        return await connection.send(path, signal, body);
      } catch (error) {
        if (!(error instanceof TurnedDown) || error.code !== UNSETTLED || performance.now() - from > settling.limitMs) throw error;
        log?.warn({ code: UNSETTLED }, "voice.low_balance");
        await sleep(settling.againMs, undefined, { signal });
      }
    }
  };
  const askForReply = createAsker((signal, body) => send("/chat/completions", signal, body), refusal);

  return {
    hear(recording, { signal, again }) {
      const { model, hosts, language, phrases } = (again && models.hear.again) || models.hear;
      const seconds = recording.length / INPUT_BYTES_PER_MS / 1_000;
      const sound = { data: wavOf(recording).toString("base64"), format: "wav" };
      let asked = 0;
      // Some models charge for every second that has begun.
      return job(signal, () => ({ ...noUsage(model), audio_seconds: Math.ceil(seconds) * asked }), async function* (tell) {
        const paid: { seconds: number; cost: number }[] = [];
        const words = await inOurLetters(async (asHindi) => {
          asked += 1;
          const spoken = asHindi ? "hi" : language;
          const { text, usage } = await readWords<{ usage?: { seconds?: number; cost?: number } }>(await send("/audio/transcriptions", signal, {
            model, input_audio: sound, ...(spoken ? { language: spoken } : {}), provider: { ...PRIVATE, ...(hosts ? { only: hosts } : {}), ...(phrases ? { options: { azure: { phraseList: { phrases } } } } : {}) },
          }), refusal);
          if (usage?.cost !== undefined) paid.push({ seconds: usage.seconds ?? Math.ceil(seconds), cost: usage.cost });
          return text;
        }, language !== undefined);
        const sum = (of: "seconds" | "cost"): number => paid.reduce((all, one) => all + one[of], 0);
        if (paid.length === asked) tell({ ...noUsage(model), audio_seconds: sum("seconds"), reported_cost_usd: sum("cost") });
        yield words;
      });
    },

    think(asked, { signal, again }) {
      const { conversation, messages, tools, wordsOnly, most = mostTokens(tools.length > 0 && !wordsOnly) } = asked;
      const { model, hosts, effort } = models.think;
      if (performance.now() > first.until) first = { host: 0, until: 0 };
      // The host that is asked every time still has the beginning of the conversation in memory: quicker, and a fifth of the cost.
      const start = first.host + (again ? 1 : 0);
      const order = hosts?.map((_, i) => hosts[(start + i) % hosts.length]);
      const reply = askForReply(model, {
        model, ...question(messages, tools, wordsOnly), max_completion_tokens: most, ...(effort ? { reasoning: { effort } } : {}),
        // Says which requests are one conversation. Which host gets them is settled by the order.
        session_id: conversation,
        // Not `require_parameters`: hardly any host lists `max_completion_tokens`, so it could leave none.
        provider: { ...PRIVATE, ...(order ? { order, allow_fallbacks: false } : { sort: "latency" }) },
      }, signal);
      if (!hosts) return reply;
      return {
        usage: () => reply.usage(),
        async *[Symbol.asyncIterator]() {
          for await (const part of reply) {
            // The chain asks again only when a host brings nothing. Now this one is known to be better.
            if (again && !answered.has(asked) && first.host !== start % hosts.length) first = { host: start % hosts.length, until: performance.now() + AVOID_MS };
            answered.add(asked);
            yield part;
          }
        },
      };
    },

    speak({ text, voice, hindi, soon }, { signal, again, failed }) {
      const { model, host, hindi_host } = models.speak;
      // Only one host blends two voices. When it fails, the Hindi one speaks alone at the other: somebody else's voice is better than none (8.7).
      const alone = hindi && again && failed;
      // It is also the quicker one, for four times the price. So it speaks English where somebody waits, or after the other one has let them down.
      const at = !alone && (hindi || soon !== again) ? hindi_host : host;
      const name = voiceFor(voice, hindi);
      const body = { model, input: text, voice: alone ? aloneInHindi(name) : name, response_format: "pcm", provider: { ...PRIVATE, only: [at] } };
      // OpenRouter reports no cost for speech. The letters are what is paid for.
      return job(signal, () => ({ ...noUsage(at === host ? model : `${model}@${at}`), characters: text.length }), async function* () {
        const response = await send("/audio/speech", signal, body);
        const type = response.headers.get("content-type");
        if (type?.includes("json")) await readJson(response, refusal);
        yield* readSound(type, response.body!);
      });
    },

    async check(signal) {
      if (connection.proven) return;
      try {
        const { data } = await readJson<{ data?: { limit_remaining?: number | null; effective_budget?: { remaining_usd: number } | null } }>(await connection.send("/key", signal), refusal);
        if (!data) throw new VoiceFailure("protocol", "no_data");
        const left = data.effective_budget?.remaining_usd ?? data.limit_remaining;
        if (typeof left === "number" && left <= 0) throw new VoiceFailure("quota", "openrouter_key_limit");
      } catch (error) {
        throw failureOf(error, signal);
      }
    },

    warm: () => connection.warm(),
    openAgain: () => connection.openAgain(),
  };
};

/** Asks planners (9.1). Whoever asks decides how long to wait, and whom to ask next. */
export const createPlannerAsk = (access: Access): AskPlanner => {
  const connection = new Connection(access, ADDRESS, "/key", refusal);
  const askForReply = createAsker((signal, body) => connection.send("/chat/completions", signal, body), refusal);
  return ({ model, hosts, effort, session, messages, tools, most }, signal) => askForReply(model, {
    model, ...question(messages, tools), max_completion_tokens: most, ...(effort ? { reasoning: { effort } } : {}), session_id: session,
    provider: { ...PRIVATE, ...(hosts ? { order: hosts, allow_fallbacks: false } : {}) },
  }, signal);
};

/** What a search has found on the web. Strangers have written it. */
export interface Found { url: string; title: string; text: string }

/** One question to one model, outside of any conversation. */
export interface SingleQuestion {
  model: string;
  /** All that may be asked, in this order. Some others keep what they find suspicious for up to 90 days, although they count as hosts that keep nothing. */
  hosts: string[];
  effort?: string | undefined;
  /** As OpenRouter takes them, because a picture has no other form here. */
  messages: object[];
  /** What the calls in the messages belong to. Some hosts want to see it. Nothing of it can be called. */
  tools?: object[];
  /** The most tokens that it may write. */
  most: number;
  /** Searches the web once before the model begins to write. */
  search?: { engine: string; mode?: string | undefined; results: number; only?: string[] };
  /**
   * The model may open one page of this website. OpenRouter does that, or a company that it asks. So nobody can use this server to reach
   * into its own network, and no page is ever run here. Read on 1 January 2027: openrouter.ai/docs/guides/features/server-tools/web-fetch.md
   */
  opens?: { engine: string; site: string; tokens: number };
}
export type AskOnce = (asked: SingleQuestion, signal: AbortSignal, spent: (usage: ProviderUsage) => void) => Promise<{ text: string; found: Found[] }>;

/** Asks other models than the one that holds the conversation, for the actions that need one (9.6). Whoever asks decides how long to wait, and whom to ask next. */
export const createAskOnce = (access: Access): AskOnce => {
  const connection = new Connection(access, ADDRESS, "/key", refusal);
  return async ({ model, hosts, effort, messages, tools, most, search, opens }, signal, spent) => {
    const response = await connection.send("/chat/completions", signal, {
      model, messages, max_completion_tokens: most, provider: { ...PRIVATE, order: hosts, allow_fallbacks: false }, ...(effort ? { reasoning: { effort } } : {}), ...(tools ? { tools, tool_choice: "none" } : {}),
      ...(opens ? { tools: [{ type: "openrouter:web_fetch", parameters: { engine: opens.engine, max_uses: 1, max_content_tokens: opens.tokens, allowed_domains: [opens.site] } }] } : {}),
      ...(search ? { plugins: [{ id: "web", engine: search.engine, ...(search.mode ? { mode: search.mode } : {}), max_results: search.results, ...(search.only ? { include_domains: search.only } : {}) }] } : {}),
    });
    const { choices, usage } = await readJson<{
      choices?: { message?: { content?: string | null; annotations?: { type?: string; url_citation?: { url?: unknown; title?: unknown; content?: unknown } }[] | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    }>(response, refusal);
    // The cost of a search is only in the sum that the company names.
    spent({
      ...noUsage(model), input: { ...noUsage(model).input, text: usage?.prompt_tokens ?? 0 }, output: { text: usage?.completion_tokens ?? 0, audio: 0 },
      ...(typeof usage?.cost === "number" ? { reported_cost_usd: usage.cost } : { estimated: true as const }),
    });
    const { content, annotations } = choices?.[0]?.message ?? {};
    return {
      text: content ?? "",
      found: (annotations ?? []).flatMap(({ type, url_citation: one }) => (type === "url_citation" && typeof one?.url === "string" ? [{ url: one.url, title: typeof one.title === "string" ? one.title : "", text: typeof one.content === "string" ? one.content : "" }] : [])),
    };
  };
};
