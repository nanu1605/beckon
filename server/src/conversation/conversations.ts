import type { AppToServer, PcStatus } from "../../../shared/generated/typescript/protocol.ts";
import type { SoundFrame } from "../../../shared/generated/typescript/sound.ts";
import type { Caller } from "../auth/sessions.ts";
import { Conversation, type ConversationParts } from "./conversation.ts";
import { addLater, forgetAll } from "./memory.ts";

/** The messages that belong to a conversation. */
export type Talk = Extract<AppToServer, { type: "session.start" | "speech.end" | "interrupt" | "session.end" | "turn.heard" | "text.input" | "pc.status" }>;

/** What the user reads when the server does not know the conversation any more, for example after a new start. */
const GONE = "Something went wrong on my side. Please say it again.";

/** All conversations that are going on. Each user has at most one (7.7). */
export class Conversations {
  readonly #parts: ConversationParts;
  readonly #open = new Map<string, Conversation>();
  /** What the PCs have last said about themselves. */
  readonly #status = new Map<string, PcStatus>();
  /** Somebody is deleting everything that was said. Whoever says something in the same moment begins after that. */
  readonly #forgetting = new Map<string, Promise<unknown>>();

  constructor(parts: ConversationParts) {
    this.#parts = parts;
  }

  get size(): number { return this.#open.size; }

  async hear({ userId, deviceId }: Caller, message: Talk): Promise<void> {
    await this.#forgetting.get(userId);
    switch (message.type) {
      case "pc.status": return void this.#status.set(deviceId, message.status);
      case "session.start": return this.#of(userId).start(message, deviceId, this.#status.get(deviceId));
      case "text.input": return this.#of(userId).typed(message.text, deviceId, this.#status.get(deviceId)?.foreground_app);
      // The others are about a conversation that is there, or they come too late.
      case "speech.end": {
        // The app waits for an answer, so it has to hear that none will come.
        if (this.#open.get(userId)?.speechEnd(message)) return;
        const { session_id, turn } = message;
        this.#parts.send(deviceId, { type: "error", code: "voice_failed", message: GONE });
        return this.#parts.send(deviceId, { type: "state", session_id, turn, state: "idle" });
      }
      case "interrupt": return this.#open.get(userId)?.interrupt(message);
      case "session.end": return this.#open.get(userId)?.leave(message.session_id);
      case "turn.heard": return this.#open.get(userId)?.heard(message);
    }
  }

  async sound({ userId }: Caller, frame: SoundFrame): Promise<void> {
    this.#open.get(userId)?.sound(frame, (await this.#parts.settings()).conversation.longest_speech_ms);
  }

  /** The connection of a device has ended. */
  gone({ userId, deviceId }: Caller): void {
    this.#status.delete(deviceId);
    this.#open.get(userId)?.gone(deviceId);
  }

  /** Something was done that nobody has talked about: the user has clicked on "Undo" in the app. From now on, the assistant knows it. */
  async happened(userId: string, what: string, outside = false): Promise<void> {
    await this.#forgetting.get(userId);
    if (this.#open.get(userId)?.happened(what, outside)) return;
    await addLater(this.#parts.database, userId, (await this.#parts.settings()).conversation.remember_hours, what, outside);
  }

  settingsHaveChanged(userId: string): void { this.#open.get(userId)?.settingsHaveChanged(); }

  /** What the assistant remembers about somebody, or their routines, were changed by hand. */
  knowsAnew(userId: string): void { this.#open.get(userId)?.knowsAnew(); }

  /** The user deletes everything that was said. What is going on ends, and the next conversation begins at nothing. */
  async forget(userId: string): Promise<void> {
    await this.#forgetting.get(userId);
    const work = (async () => {
      const open = this.#open.get(userId);
      await open?.forget();
      if (this.#open.get(userId) === open) this.#open.delete(userId);
      await this.#parts.forgetWords?.(userId);
      await forgetAll(this.#parts.database, userId);
    })();
    // Whoever waits for it goes on in any case. That it has failed is heard by the one who wanted it.
    const over = work.catch(() => undefined).finally(() => { if (this.#forgetting.get(userId) === over) this.#forgetting.delete(userId); });
    this.#forgetting.set(userId, over);
    return work;
  }

  /** The server stops. What was said is written down. */
  async stop(): Promise<void> {
    await Promise.all([...this.#open.values()].map((conversation) => conversation.end()));
    this.#open.clear();
  }

  #of(userId: string): Conversation {
    const known = this.#open.get(userId);
    if (known) return known;
    const made = new Conversation(this.#parts, userId, () => { if (this.#open.get(userId) === made) this.#open.delete(userId); }, (what, outside) => this.happened(userId, what, outside));
    this.#open.set(userId, made);
    return made;
  }
}
