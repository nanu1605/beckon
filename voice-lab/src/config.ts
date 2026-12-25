import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Candidate, CandidateStatus, PriceTable } from "./contract.ts";

export type Env = Record<string, string | undefined>;

const read = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), "utf8"));

export const loadCandidates = (): Candidate[] => (read("candidates.json") as { candidates: Candidate[] }).candidates;
export const loadPrices = (): PriceTable => read("prices.json") as PriceTable;

export function candidateStatus(candidate: Candidate, env: Env): CandidateStatus {
  const missing = candidate.needs.filter((name) => !env[name]?.trim());
  return { ...candidate, ready: missing.length === 0, missing };
}

/** The value of a variable the candidate needs, or a message that says which one is missing. */
export function need(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is not set on the server.`);
  return value;
}
