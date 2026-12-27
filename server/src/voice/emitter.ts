import type { VoiceSession, VoiceSessionEvents } from "./provider.ts";

/** The half of a session that tells what happens. */
export class Emitter implements Pick<VoiceSession, "on"> {
  readonly #listeners = new Map<keyof VoiceSessionEvents, ((...args: never[]) => void)[]>();

  on<E extends keyof VoiceSessionEvents>(event: E, hear: (...args: VoiceSessionEvents[E]) => void): void {
    this.#listeners.set(event, [...(this.#listeners.get(event) ?? []), hear as (...args: never[]) => void]);
  }

  protected emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    for (const hear of this.#listeners.get(event) ?? []) (hear as (...args: VoiceSessionEvents[E]) => void)(...args);
  }
}
