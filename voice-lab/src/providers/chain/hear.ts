import { encodeWav, toBase64 } from "../../audio/pcm.ts";
import { INPUT_FORMAT, type ProviderUsage } from "../../contract.ts";
import { noUsage } from "../emitter.ts";
import { PRIVATE, refusal, type OpenRouter } from "./openrouter.ts";

/** A speech-to-text model and how to ask it, from candidates.json. */
export interface Hear {
  model: string;
  only?: string[];
  language?: string;
}

export const secondsOf = (recording: Int16Array): number => recording.length / INPUT_FORMAT.sampleRate;

/** What a request costs that brought no numbers. */
export const unmeasured = ({ model }: Hear, recording: Int16Array): ProviderUsage =>
  ({ ...noUsage(model), audio_seconds: secondsOf(recording), estimated: true });

/**
 * Now and then Hindi is written down in the letters of Gujarati or Punjabi. The text model then answers in
 * that language, which Beckon does not speak. All three scripts have their letters in the same order, so each
 * letter is swapped for the one at the same place. Three signs of Punjabi need care: "sh" is an "s" with a dot
 * below, one sign doubles the next letter and can go, and another is a nasal like the dot in Hindi.
 */
const inDevanagari = (words: string): string =>
  words.replace(/\u0a38\u0a3c/g, "\u0936").replace(/\u0a71/g, "").replace(/\u0a70/g, "\u0902")
    .replace(/[\u0a00-\u0aff]/g, (letter) => String.fromCharCode(0x0900 + (letter.charCodeAt(0) & 0x7f)));

/** Writes down a finished recording. The usage is null when OpenRouter gives no numbers. */
export async function writeDown(
  api: OpenRouter, { model, only, language }: Hear, recording: Int16Array, signal: AbortSignal, held?: () => void,
): Promise<{ words: string; usage: ProviderUsage | null }> {
  const response = await api.send("/audio/transcriptions", signal, {
    model,
    input_audio: { data: toBase64(encodeWav(recording, INPUT_FORMAT.sampleRate)), format: "wav" },
    ...(language ? { language } : {}),
    provider: { ...PRIVATE, ...(only ? { only } : {}) },
  }, { held });
  const reply = (await response.json()) as { text?: string; usage?: { seconds?: number; cost?: number }; error?: { code?: number } };
  if (reply.error) throw refusal(reply.error.code ?? 502, reply.error, model);
  const { seconds, cost } = reply.usage ?? {};
  const counted = seconds !== undefined || cost !== undefined;
  return {
    words: inDevanagari(reply.text?.trim() ?? ""),
    usage: counted
      ? { ...noUsage(model), audio_seconds: seconds ?? secondsOf(recording), ...(cost === undefined ? {} : { reported_cost_usd: cost }) }
      : null,
  };
}
