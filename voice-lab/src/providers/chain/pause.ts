import { levelDb } from "../../audio/pcm.ts";

const BLOCK_MS = 10;
/** Three blocks in a row, so that a click does not count as speech. */
const SPEECH_BLOCKS = 3;

/**
 * Notices a pause while the sound is still coming in, by loudness alone. Over music it notices none,
 * which only means that nothing can be started early.
 */
export class PauseFinder {
  readonly #pauseBlocks: number;
  readonly #size: number;
  #rest = new Int16Array(0);
  #low = 0;
  #high = -100;
  #loud = 0;
  #quiet = 0;
  #spoken = false;

  constructor(pauseMs: number, rate: number) {
    this.#pauseBlocks = Math.ceil(pauseMs / BLOCK_MS);
    this.#size = Math.round((rate * BLOCK_MS) / 1000);
  }

  /** "speech" while someone speaks, "pause" once when the pause has lasted long enough, null otherwise. */
  hear(samples: Int16Array): "speech" | "pause" | null {
    const all = new Int16Array(this.#rest.length + samples.length);
    all.set(this.#rest);
    all.set(samples, this.#rest.length);
    let found: "speech" | "pause" | null = null;
    let at = 0;
    for (; at + this.#size <= all.length; at += this.#size) {
      const level = levelDb(all, at, at + this.#size);
      this.#low = Math.min(this.#low, level);
      this.#high = Math.max(this.#high, level);
      // The same step above the background as in `findSpeech`.
      const loud = this.#high > -45 && level > Math.max(this.#low + 10, this.#high - 32);
      this.#loud = loud ? this.#loud + 1 : 0;
      if (this.#loud >= SPEECH_BLOCKS) {
        this.#spoken = true;
        this.#quiet = 0;
        found = "speech";
      } else if (this.#spoken && ++this.#quiet === this.#pauseBlocks) found = "pause";
    }
    this.#rest = all.slice(at);
    return found;
  }
}
