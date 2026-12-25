import type { CommandSet } from "./content/types.ts";
import type { Character, PriceTable, Rating, RunFile } from "./contract.ts";

/** `median` and `p95` are null when nothing was measured. */
export interface Stat {
  n: number;
  median: number | null;
  p95: number | null;
}
export interface Share {
  passed: number;
  judged: number;
  /** Whole percent, or null when nothing was judged. */
  percent: number | null;
}

/** Every measure of spec 6.5 for one candidate. Times are in milliseconds. */
export interface CandidateSummary {
  candidate: string;
  /** First assistant audio, over turns without a tool call. */
  reply: { hands_free: Stat; push_to_talk: Stat; after_end: Stat };
  /** First tool call. */
  command: { hands_free: Stat; push_to_talk: Stat; after_end: Stat };
  model_stop: Stat;
  connect: Stat;
  correct: { top_five: Share; all: Share; noise: Share };
  /** Chit-chat that wrongly called a tool. */
  false_actions: { count: number; of: number };
  /** Average of the owner's ratings, 1 to 5. */
  hinglish: { understanding: number | null; natural: number | null };
  voices: { voice: string; character: Character; score: number; ratings: number }[];
  /** Rupees per voice minute in each scripted session. */
  cost: { commands: number | null; chat: number | null; long: number | null };
  stability: { minutes: number; turns: number; dropped: number; errors: Record<string, number> };
  /** Turns whose words still need a person to judge them. */
  waiting_for_ear: number;
}

/** Runs in the page and in Node. */
export function summarise(_runs: RunFile[], _ratings: Rating[], _commands: CommandSet, _prices: PriceTable): CandidateSummary[] {
  throw new Error("Not built yet.");
}
