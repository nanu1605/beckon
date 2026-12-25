/**
 * Straight to Alibaba Cloud in Singapore. What may be sent follows the official pages "Client events",
 * "WebSocket integration", "Function calling" and "Error code", read on 25 December 2026.
 */
import { need, type Env } from "../../config.ts";
import type { Candidate, ErrorKind } from "../../contract.ts";
import { notAccepted, providerError, type Fault, type Route } from "./route.ts";

/**
 * The codes and messages of Alibaba's "Error code" page. The order matters: an unpaid account is also
 * called "Access denied", and "Allocated quota exceeded" is a limit per minute, not a bill.
 */
const FAULTS: [ErrorKind, RegExp, string][] = [
  ["quota", /arrearage|good standing|free.?tier|free allocated quota|budget|bill ?overdue|not ?purchased/i,
    "The Alibaba Cloud account has no credit left, or a spending limit is reached. Check its balance and budget in the Model Studio console."],
  ["rate_limit", /throttl|rate.?limit|limit_?requests|limit_burst|too many requests|resource.?exhausted|allocated quota|insufficient_quota|\b429\b/i,
    "Alibaba is holding this account back, because it was used too much in a short time. Wait a minute, then try again."],
  ["auth", /api.?key|access.?denied|unpurchased|authori[sz]ed|authentication|access token|workspace|\b40[13]\b/i,
    "Alibaba refused the key. DASHSCOPE_API_KEY must be a Singapore key of the workspace in DASHSCOPE_WORKSPACE_ID, and may use this model."],
  ["refused", /model.{0,40}(not (be )?found|not exist)/i,
    "Alibaba does not offer this model to the account. Open the Model Studio console for Singapore and switch the model on."],
  ["refused", /\bvoice\b/i, "Alibaba does not know this voice. Choose another one."],
  ["refused", /inspection|inappropriate|content_filter/i, "Alibaba's content check stopped the reply. Say it in another way."],
  ["timeout", /time.?out|timed out/i, "Alibaba took too long and gave up. Try again."],
  ["other", /internal|server_error|common_error|system ?error|unavailable|shutting down|model ?service|\b50\d\b/i,
    "Alibaba's service had a fault of its own. Try again, and wait a few minutes if it goes on."],
];

/** What Alibaba's words mean, or undefined. */
export function known(fault: Fault): [ErrorKind, string] | undefined {
  const text = [fault.code, fault.type, fault.message, fault.param].join(" ");
  const found = FAULTS.find(([, pattern]) => pattern.test(text));
  return found && [found[0], found[2]];
}

/** Alibaba takes a silence of 200 ms to 6 s as the end of a turn. */
export const silence = (ms = 800): number => Math.min(6_000, Math.max(200, Math.round(ms)));

export function alibaba(candidate: Candidate, env: Env): Route {
  return {
    host: "Alibaba",
    address() {
      let text = env["DASHSCOPE_REALTIME_URL"]?.trim();
      if (!text) {
        const workspace = need(env, "DASHSCOPE_WORKSPACE_ID");
        // The key is sent to this address, so a slip in the id must not lead it somewhere else.
        if (!/^[\w-]+$/.test(workspace)) {
          throw new Error("DASHSCOPE_WORKSPACE_ID may only hold letters, digits and hyphens. Copy it again from the workspace details in the Model Studio console.");
        }
        text = String(candidate.options["address"]).replace("{workspace}", workspace);
      }
      const url = new URL(text);
      url.searchParams.set("model", candidate.model);
      return url;
    },
    headers: () => ({ Authorization: `Bearer ${need(env, "DASHSCOPE_API_KEY")}` }),
    settings: ({ instructions, voice, tools, inputFormat, outputFormat, turnDetection, silenceMs }) => ({
      modalities: ["text", "audio"],
      instructions,
      audio: {
        input: { format: { type: "pcm", sample_rate: inputFormat.sampleRate } },
        output: { voice, format: { type: "pcm", sample_rate: outputFormat.sampleRate } },
      },
      input_audio_transcription: { model: candidate.options["transcription_model"] },
      // Null, not left out: without the field, Alibaba decides when a turn ends.
      turn_detection: turnDetection === "client" ? null : { type: "server_vad", silence_duration_ms: silence(silenceMs) },
      // Web search is never switched on, because it excludes tools. This model has no `tool_choice`.
      tools: tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })),
    }),
    instructions: (text) => ({ instructions: text }),
    explain: (fault, otherwise) => providerError(fault, known(fault) ?? otherwise ?? notAccepted("Alibaba", fault)),
  };
}
