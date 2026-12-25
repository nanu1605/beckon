import type { VoiceSessionEvents } from "../contract.ts";

type Listener<E extends keyof VoiceSessionEvents> = (...args: VoiceSessionEvents[E]) => void;

/** The event half of a `VoiceSession`. Adapters extend it. */
export class SessionEmitter {
  readonly #listeners = new Map<keyof VoiceSessionEvents, Set<(...args: never[]) => void>>();

  on<E extends keyof VoiceSessionEvents>(event: E, cb: Listener<E>): void {
    const set = this.#listeners.get(event) ?? new Set();
    set.add(cb as (...args: never[]) => void);
    this.#listeners.set(event, set);
  }

  protected emit<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    for (const cb of this.#listeners.get(event) ?? []) (cb as Listener<E>)(...args);
  }
}

export const noUsage = (model: string): import("../contract.ts").ProviderUsage => ({
  model,
  input: { text: 0, audio: 0, image: 0, cached_text: 0, cached_audio: 0 },
  output: { text: 0, audio: 0 },
});
