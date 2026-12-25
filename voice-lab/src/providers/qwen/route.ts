import type { ErrorKind, ProviderError, VoiceSessionOptions } from "../../contract.ts";

/** What a server says went wrong. Any field can be missing or null. */
export interface Fault {
  /** The status of a refused connection. */
  status?: string;
  type?: string;
  /** OpenRouter gives some of its own as the number of an HTTP status. */
  code?: string | number;
  message?: string;
  param?: string;
  /** The id of our own message that was refused. */
  event_id?: string;
}

/**
 * One way to reach the model. There are two: straight to Alibaba Cloud, and through OpenRouter, because
 * Alibaba takes no accounts from India (docs/decisions/0003). OpenRouter passes the messages of the
 * model on, so a conversation runs the same way on both.
 */
export interface Route {
  /** Who is at the other end of the line, for messages to the owner. */
  host: "Alibaba" | "OpenRouter";
  /** Where to connect, and the headers that prove who we are. Throws when a setting is missing. */
  address(): URL;
  headers(): Record<string, string>;
  /** The settings of a new session. */
  settings(options: VoiceSessionOptions): Record<string, unknown>;
  /** The settings that replace the instructions and leave the rest as it is. */
  instructions(text: string): Record<string, unknown>;
  /**
   * Says it in plain words. The words of the server are never passed on: they can repeat the key, or
   * what was said. `otherwise` is used for a fault that nobody knows.
   */
  explain(fault: Fault, otherwise?: [ErrorKind, string]): ProviderError;
}

/** Without a valid key or credit, every later turn would fail as well. */
export const providerError = (fault: Fault, [kind, message]: [ErrorKind, string]): ProviderError => ({
  kind,
  code: [fault.code, fault.type].filter((c) => c != null).map(String).find((c) => /^[\w.-]{1,60}$/.test(c)) ?? "unknown",
  message,
  fatal: kind === "auth" || kind === "quota",
});

/** A fault in what the lab itself sends. Names the setting, when the server does. */
export const notAccepted = (host: string, fault: Fault): [ErrorKind, string] => {
  const setting = /^[\w.[\]]{1,80}$/.test(fault.param ?? "") ? ` (${fault.param})` : "";
  return ["protocol", `${host} did not accept something the lab sent${setting}. This is a fault in the lab. Please report it.`];
};
