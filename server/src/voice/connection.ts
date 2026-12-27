import { Agent, type Dispatcher, fetch, FormData, type Response } from "undici";
import { VoiceFailure } from "./provider.ts";
import { failureOf, type Refusal, TurnedDown } from "./services.ts";

/**
 * Node closes a connection after four idle seconds, and a new one costs up to a quarter of a second at every step of a turn.
 * These stay open for a minute, so that they last from one turn to the next.
 */
const IDLE_MS = 60_000;
/** What a turn needs at the same moment: one for the text model's answer and two for speech. */
const AT_ONCE = 3;
/** The library notices a closed connection only a moment later. Before that, it would open none, because it still has one. */
const NOTICED_MS = 25;
const HELLO_MS = 5_000;
/** So long after an accepted request nobody has to ask whether the key works. */
const PROVEN_MS = 45_000;

export interface Access {
  key: string;
  /** Another address than the company's own, without a slash at the end. */
  url?: string;
  /** Another way to the internet, such as a proxy. */
  connections?: Dispatcher;
}

/** An answer in JSON. An error can come with status 200, and must not look like an empty answer. */
export const readJson = async <T extends object>(response: Response, refusal: Refusal): Promise<T> => {
  const reply = (await response.json()) as (T & { error?: { code?: unknown } | null }) | null;
  if (typeof reply !== "object" || reply === null) throw new VoiceFailure("protocol", "unreadable");
  if (reply.error) throw refusal(typeof reply.error.code === "number" ? reply.error.code : 502, reply.error);
  return reply;
};

/** What a service has written down. No text at all is a failure. An empty one means that nobody spoke. */
export const readWords = async <T extends object>(response: Response, refusal: Refusal): Promise<T & { text: string }> => {
  const reply = await readJson<T & { text?: unknown }>(response, refusal);
  if (typeof reply.text !== "string") throw new VoiceFailure("protocol", "no_text");
  return reply as T & { text: string };
};

/**
 * Plain requests to one company. Not an official package of a company: those repeat failed requests by themselves, and here
 * the chain decides how long the user waits.
 */
export class Connection {
  readonly #key: string;
  readonly #url: string;
  readonly #hello: string;
  readonly #refusal: Refusal;
  readonly #connections: Dispatcher;
  #usedAt = -Infinity;
  #acceptedAt = -Infinity;

  /** `usual` is the company's own address, and `hello` a path that costs nothing. */
  constructor({ key, url, connections }: Access, usual: string, hello: string, refusal: Refusal) {
    // Node would put a key with a line break into its own error message.
    if (!/^[\x21-\x7e]+$/.test(key)) throw new VoiceFailure("auth", "bad_key");
    this.#key = key;
    this.#url = url ?? usual;
    this.#hello = hello;
    this.#refusal = refusal;
    this.#connections = connections ?? new Agent({ keepAliveTimeout: IDLE_MS, allowH2: false });
  }

  get proven(): boolean { return performance.now() - this.#acceptedAt < PROVEN_MS; }

  /** Returns once the request was accepted. */
  async send(path: string, signal: AbortSignal, body?: object | FormData): Promise<Response> {
    const json = body !== undefined && !(body instanceof FormData);
    let response: Response;
    try {
      response = await fetch(this.#url + path, {
        method: body ? "POST" : "GET",
        // No header names the product: OpenRouter makes a public page for any app that does.
        headers: { Authorization: `Bearer ${this.#key}`, ...(json ? { "Content-Type": "application/json" } : {}) },
        body: json ? JSON.stringify(body) : (body ?? null),
        redirect: "error",
        signal,
        dispatcher: this.#connections,
      });
    } catch (error) {
      throw failureOf(error, signal);
    }
    this.#usedAt = performance.now();
    if (response.ok) {
      this.#acceptedAt = this.#usedAt;
      return response;
    }
    const reply = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const { kind, code } = this.#refusal(response.status, reply?.error);
    throw new TurnedDown(kind, code);
  }

  warm(): void {
    if (performance.now() - this.#usedAt < IDLE_MS - 5_000) return;
    this.#usedAt = performance.now();
    this.#open();
  }

  openAgain(): void { setTimeout(() => this.#open(), NOTICED_MS).unref(); }

  /** Asked at the same moment, they need one connection each. A single one would only use what is open anyway. Whatever is wrong shows at the first real request. */
  #open(): void { for (let i = 0; i < AT_ONCE; i += 1) this.send(this.#hello, AbortSignal.timeout(HELLO_MS)).then((response) => response.arrayBuffer()).catch(() => {}); }
}
