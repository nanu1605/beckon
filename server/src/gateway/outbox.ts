import { randomBytes } from "node:crypto";
import { PROTOCOL_VERSION, type ServerToApp } from "../../../shared/generated/typescript/protocol.ts";

const KEEP_MS = 2 * 60_000;
const KEEP_MESSAGES = 200;

/**
 * Lost with the connection, and no harm done: the app gets the present state again when it comes back. And nobody expects an action to
 * happen minutes after they have asked for it.
 */
const FLEETING = new Set<ServerToApp["type"]>(["welcome", "pong", "state", "caption", "error", "action.request", "action.cancel", "announce", "reminders.upcoming", "activity.added", "task.update", "personal.changed"]);

type WithoutEnvelope<T> = T extends unknown ? Omit<T, "id" | "v" | "ts"> : never;
/** A message to an app, still without its id, version and time. */
export type Outgoing = WithoutEnvelope<ServerToApp>;

/**
 * Numbers the messages to one device and keeps the last ones, so that nothing is lost when its connection breaks for a
 * moment (12.4). The number is part of the id. So the server knows what an app has missed from the last id that it has seen,
 * whatever kind of message that was.
 */
export class Outbox {
  readonly #series = randomBytes(6).toString("hex");
  #last = 0;
  #droppedUpTo = 0;
  #kept: { number: number; at: number; message: ServerToApp }[] = [];

  /** Turns it into a whole message, and keeps it if it must not be lost. */
  add(message: Outgoing, now = Date.now()): ServerToApp {
    this.#last += 1;
    const full = { id: `${this.#series}-${this.#last}`, v: PROTOCOL_VERSION, ts: new Date(now).toISOString(), ...message } as ServerToApp;
    if (!FLEETING.has(full.type)) this.#kept.push({ number: this.#last, at: now, message: full });
    this.#forget(now);
    return full;
  }

  /** What came after the last message that the app has seen. It is not complete if some of it was too old to keep. */
  since(lastId: string, now = Date.now()): { complete: boolean; messages: ServerToApp[] } {
    this.#forget(now);
    const [series, number] = lastId.split("-");
    const seen = Number(number);
    if (series !== this.#series || !Number.isSafeInteger(seen)) return { complete: false, messages: [] };
    return { complete: seen >= this.#droppedUpTo, messages: this.#kept.filter((kept) => kept.number > seen).map((kept) => kept.message) };
  }

  #forget(now: number): void {
    while (this.#kept.length && (this.#kept[0]!.at <= now - KEEP_MS || this.#kept.length > KEEP_MESSAGES)) this.#droppedUpTo = this.#kept.shift()!.number;
  }
}
