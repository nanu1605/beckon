/**
 * Through OpenRouter's realtime service, an early "alpha". What may be sent follows its page "Realtime",
 * read on 25 December 2026: the names of OpenAI's current interface, which OpenRouter turns into
 * Alibaba's. It refuses a whole message for one setting it does not know. What the user says is written
 * down without being asked for, at no extra cost, as seen in real conversations on the same day.
 */
import { need, type Env } from "../../config.ts";
import type { Candidate, ErrorKind } from "../../contract.ts";
import { known, silence } from "./alibaba.ts";
import { notAccepted, providerError, type Route } from "./route.ts";

const NO_CREDIT = "The OpenRouter balance is too low for another conversation. Each one holds back $0.50, and all of them together may take half of the balance. Add credit at openrouter.ai/credits.";
const BUSY = "OpenRouter found no free place at Alibaba. Try again in a minute.";
const BROKEN = "OpenRouter's service had a fault of its own. Try again, and wait a few minutes if it goes on.";
/** By OpenRouter's own code, or by the status of a refused connection. */
const FAULTS: Record<string, [ErrorKind, string]> = {
  http_401: ["auth", "OpenRouter refused the key. Check OPENROUTER_API_KEY on the server."],
  http_402: ["quota", NO_CREDIT],
  http_403: ["refused", "OpenRouter does not let this key open voice conversations. Check at openrouter.ai/settings/keys that it is not limited to one region or to certain models, and that its limit is not used up."],
  http_404: ["refused", "OpenRouter does not offer this voice model any more. Check the model name in candidates.json."],
  http_429: ["rate_limit", "OpenRouter allows 20 new voice conversations a minute. Wait a minute, then try again."],
  http_502: ["other", BUSY],
  http_503: ["other", BUSY],
  http_504: ["timeout", BUSY],
  session_limit_reached: ["rate_limit", "All voice conversations that OpenRouter allows at the same time are taken. Close one, or wait until it ends."],
  rate_limited: ["rate_limit", "OpenRouter is holding this account back, because it was used too much in a short time. Wait a minute, then try again."],
  budget_exhausted: ["quota", NO_CREDIT],
  reservation_expired: ["other", "OpenRouter ended the conversation, because it could no longer hold back credit for it. Start a new one."],
  idle_timeout: ["timeout", "OpenRouter ended the conversation, because nobody had spoken for some time. Start a new one."],
  max_session_duration: ["timeout", "OpenRouter ends every voice conversation after 30 minutes. Start a new one."],
  provider_unavailable: ["other", BUSY],
  relay_error: ["other", BROKEN],
  buffer_overflow: ["other", BROKEN],
  authorization_unavailable: ["other", BROKEN],
  server_restart: ["other", "OpenRouter restarted its service in the middle of the conversation. Start a new one."],
  access_revoked: ["refused", "OpenRouter ended the conversation, because the rules for this key were changed. Check them at openrouter.ai/settings/keys."],
};
/** These name something that the lab must not send. */
const OUR_FAULT = new Set(["client_frame_rejected", "unsupported_option", "unpriced_option", "session_option_ignored", "invalid_session", "unknown_parameter"]);

export function openRouter(candidate: Candidate, env: Env): Route {
  return {
    host: "OpenRouter",
    address() {
      const url = new URL(String(candidate.options["address"]));
      url.searchParams.set("model", candidate.model);
      return url;
    },
    // No header names the product: OpenRouter makes a public page for any app that does.
    headers: () => ({ Authorization: `Bearer ${need(env, "OPENROUTER_API_KEY")}` }),
    settings: ({ instructions, voice, tools, inputFormat, outputFormat, turnDetection, silenceMs }) => ({
      type: "realtime",
      instructions,
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: inputFormat.sampleRate },
          turn_detection: turnDetection === "client" ? null : { type: "server_vad", silence_duration_ms: silence(silenceMs) },
        },
        output: { format: { type: "audio/pcm", rate: outputFormat.sampleRate }, voice },
      },
      tools: tools.map(({ name, description, parameters }) => ({ type: "function", name, description, parameters })),
      tool_choice: "auto",
    }),
    instructions: (text) => ({ type: "realtime", instructions: text }),
    explain(fault, otherwise) {
      const code = typeof fault.code === "number" ? `http_${fault.code}` : fault.code ?? "";
      if (OUR_FAULT.has(code)) return providerError(fault, notAccepted("OpenRouter", fault));
      // It refused the connection itself, so Alibaba has not heard of it yet.
      if (code.startsWith("http_5")) return providerError(fault, FAULTS[code] ?? ["other", BROKEN]);
      // Its page names only some of its codes. The status of the refused connection says enough about the others.
      const refused = FAULTS[code] ?? FAULTS[`http_${fault.status}`];
      const theirs = refused || code.startsWith("http_") ? undefined : known(fault);
      // OpenRouter has its own account at Alibaba. If something is wrong with that, the owner can only wait.
      const passedOn: [ErrorKind, string] | undefined = theirs && (theirs[0] === "auth" || theirs[0] === "quota" ? ["other", BUSY] : theirs);
      return providerError(fault, refused ?? passedOn ?? otherwise ?? notAccepted("OpenRouter", fault));
    },
  };
}
