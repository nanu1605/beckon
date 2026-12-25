import type { Env } from "../config.ts";
import type { Candidate, VoiceProvider } from "../contract.ts";

export function createChainProvider(_candidate: Candidate, _env: Env): VoiceProvider {
  throw new Error("Not built yet.");
}
