import { randomUUID } from "node:crypto";
import type { Outgoing } from "../gateway/outbox.ts";
import { type Announcement, announcementFor } from "./prompt.ts";

/**
 * What the assistant wants to say by itself: how an action ended that the user has approved, or what a routine has brought. Only the
 * app knows whether somebody is speaking, whether a game is on or the PC is locked. So it is asked first, and begins a session when it suits.
 */

/** After this, nobody knows any more what it is about. */
const KEEP_MS = 60_000;

export interface AnnouncementParts {
  /** Returns the id of the message, or nothing without a connection. */
  sendNow(deviceId: string, message: Outgoing): string | undefined;
  /** A reminder that the PC has just shown. The app names it by itself, without having been asked. */
  reminder(userId: string, id: string): Promise<Announcement | undefined>;
}

export class Announcements {
  readonly #parts: AnnouncementParts;
  readonly #waiting = new Map<string, { userId: string; what: Announcement; timer: NodeJS.Timeout }>();

  constructor(parts: AnnouncementParts) { this.#parts = parts; }

  offer(userId: string, deviceId: string, what: Announcement): void {
    const id = randomUUID();
    const timer = setTimeout(() => this.#waiting.delete(id), KEEP_MS);
    timer.unref();
    this.#waiting.set(id, { userId, what, timer });
    if (!this.#parts.sendNow(deviceId, { type: "announce", announcement_id: id })) this.#forget(id);
  }

  /** The order for the voice, once. Nobody can have something said that belongs to somebody else. */
  async take(userId: string, about: string): Promise<string | undefined> {
    const waiting = this.#waiting.get(about);
    if (waiting?.userId === userId) this.#forget(about);
    const what = waiting ? (waiting.userId === userId ? waiting.what : undefined) : await this.#parts.reminder(userId, about);
    return what && announcementFor(what);
  }

  #forget(id: string): void {
    clearTimeout(this.#waiting.get(id)?.timer);
    this.#waiting.delete(id);
  }
}
