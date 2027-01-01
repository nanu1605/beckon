import { FormData } from "undici";
import { type Access, Connection, readJson, readWords } from "./connection.ts";
import { createAsker, mostTokens, question } from "./dialect.ts";
import { inOurLetters } from "./letters.ts";
import { noUsage, VoiceFailure } from "./provider.ts";
import { type AskPlanner, job, type Services, voiceFor } from "./services.ts";
import type { TogetherModels } from "./settings.ts";
import { INPUT_BYTES_PER_MS, readSound, wavOf } from "./sound.ts";

/**
 * Hears, thinks and speaks at Together AI, with an account of its own, for the time when OpenRouter fails (8.7). Read on 26
 * December 2026: its packages together-ai 1.4.0 and together 3.7.0, its OpenAPI file and github.com/togethercomputer/skills. It
 * tells no costs, so they come from the counts and the table of prices.
 */

const ADDRESS = "https://api.together.ai";

/**
 * What Whisper writes when nobody has spoken. It learned to write from films. These are only the usual ones. The real protection
 * is that the app sends nothing in which it has heard no speech.
 */
const PHANTOM = /^(?:you|(?:thank you|thanks)(?: so much| very much)? for watching|i'm going to sleep|i'm going to take a picture of the sea|subtitles by .*|.*amara\.org.*|(?:please |don't forget to )?(?:like and )?subscribe.*|देखने के लिए (?:धन्यवाद|शुक्रिया))$/i;
/** "[Music]", "*Spring*": how it describes a sound. */
const NOISE = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫\s.]+/g;
const plain = (words: string): string => words.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s'.]+/gu, "").replace(/\s+/g, " ").replace(/[\s.]+$/, "").trim();
/** Whether it is one of these, or an echo of the hint. A short answer such as "हाँ, ठीक है" can stand in the hint as well. */
const isInvented = (words: string, hint: string): boolean => words.replace(NOISE, "") === "" || PHANTOM.test(plain(words)) || (plain(words).split(" ").length > 3 && plain(hint).includes(plain(words)));

const refusal = (status: number, error: unknown): VoiceFailure => {
  const { type, code: given } = (error ?? {}) as { type?: unknown; code?: unknown };
  const code = [given, type].find((value): value is string => typeof value === "string" && /^[a-z0-9_]{1,60}$/i.test(value)) ?? String(status);
  switch (status) {
    // The account is not allowed to do this. No request is ever turned down because of its content in this way.
    case 401: case 403: return new VoiceFailure("auth", code);
    // The prepaid credit is used up.
    case 402: return new VoiceFailure("quota", code);
    case 404: return new VoiceFailure("other", code);
    case 408: case 504: case 524: return new VoiceFailure("timeout", code);
    case 429: return new VoiceFailure("rate_limit", code);
    case 400: case 413: case 422: return new VoiceFailure("protocol", code);
    default: return new VoiceFailure("outage", code);
  }
};

/** Asks planners, when OpenRouter fails (0004). */
export const createTogetherPlannerAsk = (access: Access): AskPlanner => {
  const connection = new Connection(access, ADDRESS, "/v3/whoami", refusal);
  const askForReply = createAsker((signal, body) => connection.send("/v1/chat/completions", signal, body), refusal);
  return ({ model, messages, tools, most }, signal) => askForReply(model, { model, ...question(messages, tools), max_tokens: most, reasoning: { enabled: false } }, signal);
};

export const createTogether = (access: Access, models: TogetherModels): Services => {
  const connection = new Connection(access, ADDRESS, "/v3/whoami", refusal);
  const askForReply = createAsker((signal, body) => connection.send("/v1/chat/completions", signal, body), refusal);

  return {
    hear(recording, { signal }) {
      const { model, language, hint } = models.hear;
      const sound = new Blob([new Uint8Array(wavOf(recording))], { type: "audio/wav" });
      let asked = 0;
      return job(signal, () => ({ ...noUsage(model), audio_seconds: (recording.length / INPUT_BYTES_PER_MS / 1_000) * asked }), async function* () {
        const words = await inOurLetters(async (asHindi) => {
          asked += 1;
          const form = new FormData();
          // The model has to stand before the sound.
          form.set("model", model);
          form.set("language", asHindi ? "hi" : language);
          form.set("prompt", hint);
          form.set("response_format", "json");
          form.set("file", sound, "speech.wav");
          return (await readWords(await connection.send("/v1/audio/transcriptions", signal, form), refusal)).text;
        }, language !== "auto");
        yield isInvented(words, hint) ? "" : words;
      });
    },

    think({ messages, tools, wordsOnly, most = mostTokens(tools.length > 0 && !wordsOnly) }, { signal }) {
      const { model } = models.think;
      return askForReply(model, { model, ...question(messages, tools, wordsOnly), max_tokens: most, reasoning: { enabled: false } }, signal);
    },

    speak({ text, voice, hindi }, { signal }) {
      const { model } = models.speak;
      return job(signal, () => ({ ...noUsage(model), characters: text.length }), async function* () {
        // Not `stream: true`: that wraps the sound in events, and Together's own pages disagree about their shape. The whole
        // sentence is made in a quarter of a second. A missing language means English.
        const response = await connection.send("/v1/audio/speech", signal, { model, input: text, voice: voiceFor(voice, hindi), language: hindi ? "hi" : "en", response_format: "raw", response_encoding: "pcm_s16le" });
        const type = response.headers.get("content-type") ?? "";
        if (type.includes("json")) await readJson(response, refusal);
        if (/json|text|html/.test(type)) throw new VoiceFailure("protocol", "no_sound");
        // Kokoro always speaks with 24 kHz here, whatever the header says.
        yield* readSound("audio/pcm", response.body!);
      });
    },

    async check(signal) {
      if (!connection.proven) await readJson(await connection.send("/v3/whoami", signal), refusal);
    },

    warm: () => connection.warm(),
    openAgain: () => connection.openAgain(),
  };
};
