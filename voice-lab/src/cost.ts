import type { ModelPrice, PriceTable, ProviderUsage } from "./contract.ts";

/**
 * Dollars for one billed call. `input.text` and `input.audio` hold only what was not cached; the
 * cached part is counted apart. A price that is missing for something that was used is an error,
 * because a silent zero would make the plan limits wrong.
 */
export function costUsd(usage: ProviderUsage, prices: PriceTable): number {
  if (usage.reported_cost_usd !== undefined) return usage.reported_cost_usd;
  const price = prices.models[usage.model];
  if (!price) throw new Error(`prices.json has no entry for ${usage.model}.`);
  const million = (tokens: number, key: keyof ModelPrice): number => {
    if (tokens === 0) return 0;
    const rate = price[key];
    if (typeof rate !== "number") throw new Error(`prices.json has no ${key} for ${usage.model}.`);
    return (tokens * rate) / 1_000_000;
  };
  return (
    million(usage.input.text, "input_text") +
    million(usage.input.audio, "input_audio") +
    million(usage.input.image, "input_image") +
    million(usage.input.cached_text, "cached_text") +
    million(usage.input.cached_audio, "cached_audio") +
    million(usage.output.text, "output_text") +
    million(usage.output.audio, "output_audio") +
    million(usage.characters ?? 0, "per_million_characters") +
    (usage.audio_seconds ? usage.audio_seconds * needed(price, usage.model) : 0)
  );
}

function needed(price: ModelPrice, model: string): number {
  if (price.per_audio_second === undefined) throw new Error(`prices.json has no per_audio_second for ${model}.`);
  return price.per_audio_second;
}

export const toInr = (usd: number, prices: PriceTable): number => usd * prices.usd_inr.rate;

/** Rupees per voice minute (spec 8.9): 60 seconds of speech in either direction. */
export function inrPerVoiceMinute(usd: number, voiceSeconds: number, prices: PriceTable): number | null {
  return voiceSeconds > 0 ? toInr(usd, prices) / (voiceSeconds / 60) : null;
}
