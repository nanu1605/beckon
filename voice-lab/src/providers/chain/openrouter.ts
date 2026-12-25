import { setTimeout as sleep } from "node:timers/promises";
import { EnvHttpProxyAgent, fetch, type Response } from "undici";
import { need, type Env } from "../../config.ts";
import type { ErrorKind, ProviderError } from "../../contract.ts";

/** OpenRouter's code for "the money for your last requests is still being settled". */
export const UNSETTLED = "openrouter_in_flight_budget";
/** Only hosts that neither keep what they are sent nor train on it. */
export const PRIVATE = { data_collection: "deny", zdr: true };
/** How to wait for that. */
export interface Patience {
  /** How long until the request is made again. */
  againMs: number;
  /** After this, waiting is worse than an error. */
  limitMs: number;
}
export const PATIENCE: Patience = { againMs: 500, limitMs: 10_000 };

/**
 * Node closes a connection after four idle seconds, and a new one costs up to a quarter of a second at
 * every step of a turn. These stay open for a minute, so that they last from one turn to the next.
 */
const IDLE_MS = 60_000;
const CONNECTIONS = new EnvHttpProxyAgent({ keepAliveTimeout: IDLE_MS, allowH2: false });
/** What a turn needs at the same moment: one for the text model's answer and two for speech. */
const AT_ONCE = 3;
const NOTICED_MS = 25;

interface Waiting {
  /** Is told that the request has to wait. */
  held?: (() => void) | undefined;
  /** The request before this one. It settles when that one is complete. */
  before?: Promise<void> | undefined;
}

/** A failure in plain words. It never holds the key, what was said, or the provider's own text. */
export class ChainError extends Error implements ProviderError {
  readonly kind: ErrorKind;
  readonly code: string;
  fatal: boolean;
  /** True when OpenRouter turned the request down before a model saw it, so nothing was charged. */
  unbilled = false;

  constructor(kind: ErrorKind, code: string, message: string) {
    super(message);
    this.kind = kind;
    this.code = code;
    // Every later turn would fail in the same way.
    this.fatal = kind === "auth" || kind === "quota";
  }
}

/**
 * Explains a refusal. OpenRouter's own message is left out on purpose: it can quote the request, and
 * the request is what the user said (spec 5.5).
 */
export function refusal(status: number, error: unknown, model = ""): ChainError {
  const details = (error as { metadata?: { limit_source?: unknown; error_type?: unknown } } | null)?.metadata;
  const word = (value: unknown): string | undefined =>
    typeof value === "string" && /^[a-z0-9_]{1,60}$/.test(value) ? value : undefined;
  const limit = word(details?.limit_source);
  const code = limit ?? word(details?.error_type) ?? String(status);
  const about = model && ` (${model})`;

  if (limit === UNSETTLED) {
    return new ChainError("rate_limit", code, "The OpenRouter balance is too low for another request until the last ones are paid for. Wait a few seconds, or add credit.");
  }
  // A spent cap comes as 403, an empty account as 402.
  if (limit && /key_limit|_budget$/.test(limit)) {
    return new ChainError("quota", code, "A spending limit at OpenRouter is used up. Raise it at openrouter.ai/settings/keys, or wait until it resets.");
  }
  switch (status) {
    case 401:
      return new ChainError("auth", code, "OpenRouter refused the key. Check OPENROUTER_API_KEY on the server.");
    case 402:
      return new ChainError("quota", code, "The OpenRouter account has too little credit left. Add some at openrouter.ai/credits.");
    case 403:
      return new ChainError("refused", code, `OpenRouter or the model's host blocked this request${about}. Try other words. If everything is blocked, check what the key is allowed to do.`);
    case 404:
      return new ChainError("other", code, `OpenRouter has no host for this model that keeps no data${about}. Check the model name in candidates.json and openrouter.ai/settings/privacy.`);
    case 408:
    case 504:
    case 524:
      return new ChainError("timeout", code, `The model took too long to answer${about}. Try again.`);
    case 429:
      return new ChainError("rate_limit", code, `Too many requests in a short time${about}. Wait a minute, then try again. New OpenRouter accounts are held to a lower limit for the first days.`);
    case 400:
    case 413:
    case 422:
      return new ChainError("protocol", code, `OpenRouter did not accept the request${about}. The model or the voice may not support something the lab asked for.`);
    default:
      return new ChainError("other", code, `The model's host is down or overloaded${about}. Try again in a minute.`);
  }
}

/** What a thrown error means. `signal` is the one the request ran under. */
export function explain(error: unknown, signal?: AbortSignal): ChainError {
  if (error instanceof ChainError) return error;
  if (signal?.reason instanceof ChainError) return signal.reason;
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new ChainError("timeout", "no_answer", "OpenRouter did not answer in time. Check the server's internet connection, then try again.");
  }
  if (error instanceof SyntaxError) {
    return new ChainError("protocol", "unreadable", "OpenRouter sent something the lab could not read. Try again.");
  }
  // Node reports a failed or broken connection as a TypeError with the socket's error as its cause.
  if (error instanceof TypeError && error.cause) {
    const code = (error.cause as { code?: unknown }).code;
    return new ChainError("network", typeof code === "string" ? code : "connection_lost", "The connection to OpenRouter was lost. Check the server's internet connection, then try again.");
  }
  return new ChainError("other", "internal", "Something went wrong inside the lab's backup chain. Try again, and report it if it happens again.");
}

/**
 * Plain requests to OpenRouter. Not the official package: it repeats failed requests for up to an
 * hour, and a voice test has to see every failure. No header names the product, because OpenRouter
 * makes a public page for any app that does.
 */
export class OpenRouter {
  readonly #base: string;
  readonly #key: string;
  readonly #patience: Patience;
  #usedAt = -Infinity;

  constructor(env: Env, patience: Patience = PATIENCE) {
    this.#patience = patience;
    try {
      this.#key = need(env, "OPENROUTER_API_KEY");
    } catch (error) {
      throw new ChainError("auth", "no_key", (error as Error).message);
    }
    // Node would put such a key into its own error message.
    if (!/^[\x21-\x7e]+$/.test(this.#key)) {
      throw new ChainError("auth", "bad_key", "OPENROUTER_API_KEY holds a character that no key has. Copy the key again.");
    }
    this.#base = env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1";
  }

  /**
   * Returns only when OpenRouter has accepted the request. One refusal is not final: with a low
   * balance the next request has to wait until the last ones are paid for. OpenRouter asks for two
   * minutes, but was seen to accept the next request as soon as the one before was complete.
   */
  async send(path: string, signal: AbortSignal, body?: { model: string; [field: string]: unknown }, { held, before }: Waiting = {}): Promise<Response> {
    for (let until = Infinity; ; ) {
      let response: Response;
      try {
        response = await fetch(this.#base + path, {
          method: body ? "POST" : "GET",
          headers: { Authorization: `Bearer ${this.#key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : null,
          signal,
          dispatcher: CONNECTIONS,
        });
      } catch (error) {
        throw explain(error, signal);
      }
      this.#usedAt = performance.now();
      if (response.ok) return response;
      const reply = (await response.json().catch(() => null)) as { error?: unknown } | null;
      const error = refusal(response.status, reply?.error, body?.model);
      error.unbilled = true;
      if (error.code !== UNSETTLED || performance.now() > until) throw error;
      held?.();
      if (before) {
        await before;
        before = undefined;
      } else {
        if (until === Infinity) until = performance.now() + this.#patience.limitMs;
        await sleep(this.#patience.againMs, undefined, { signal });
      }
    }
  }

  /** Opens the connections of a turn before they are needed, unless they are still open. */
  warm(): void {
    if (performance.now() - this.#usedAt < IDLE_MS - 5000) return;
    this.#usedAt = performance.now();
    for (let i = 0; i < AT_ONCE; i++) this.#open();
  }

  /**
   * After a request was broken off. That has closed its connection, and the next request would have to wait
   * for a new one. The library notices it only a moment later, and before that it would use another connection.
   */
  openAgain(): void {
    setTimeout(() => this.#open(), NOTICED_MS).unref();
  }

  #open(): void {
    // Free. Whatever is wrong shows at the first real request.
    this.send("/key", AbortSignal.timeout(5000)).then((r) => r.arrayBuffer()).catch(() => {});
  }

  /** The cheapest check there is: free, and it answers a refused key and a spent cap. */
  async checkKey(limitMs: number): Promise<string> {
    const signal = AbortSignal.timeout(limitMs);
    try {
      const { data } = (await (await this.send("/key", signal)).json()) as {
        data?: { limit_remaining?: number | null; effective_budget?: { remaining_usd: number } | null };
      };
      const left = data?.effective_budget?.remaining_usd ?? data?.limit_remaining;
      if (left === undefined) return "The OpenRouter key works.";
      if (left === null) return "The OpenRouter key works. It has no spending cap.";
      if (left <= 0) throw refusal(403, { metadata: { limit_source: "openrouter_key_limit" } });
      return `The OpenRouter key works. $${left.toFixed(2)} of its spending cap is left.`;
    } catch (error) {
      throw explain(error, signal);
    }
  }
}
