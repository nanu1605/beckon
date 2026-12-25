import type { Env } from "../config.ts";
import type { Candidate, VoiceProvider } from "../contract.ts";
import { createChainProvider } from "./chain.ts";
import { createGeminiProvider } from "./gemini.ts";
import { createMockProvider } from "./mock.ts";
import { createQwenProvider } from "./qwen.ts";

/** All voice models sit behind one interface, so that changing one is configuration (spec 8.6). */
export function createProvider(candidate: Candidate, env: Env): VoiceProvider {
  switch (candidate.id) {
    case "qwen-realtime":
    case "qwen-direct":
      return createQwenProvider(candidate, env);
    case "gemini-live":
      return createGeminiProvider(candidate, env);
    case "backup-chain":
      return createChainProvider(candidate, env);
    case "mock":
      return createMockProvider(candidate);
    default:
      throw new Error(`No adapter for ${candidate.id}.`);
  }
}
