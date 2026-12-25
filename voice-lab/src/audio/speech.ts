import { levelDb } from "./pcm.ts";

export interface SpeechSpan {
  start_ms: number;
  end_ms: number;
  peak_db: number;
  noise_db: number;
  /** False when nothing stands out from the background. */
  found: boolean;
}

const BLOCK_MS = 10;
/** This many blocks in a row, louder than this, are a computer voice. Set with 184 real samples. */
const VOICE_BLOCKS = 4;
const VOICE_DB = -39;

/**
 * Finds where a computer voice begins, in sound that arrives in pieces. Many begin with up to half a
 * second of silence, and some with a faint click or hum before it.
 */
export class VoiceStart {
  readonly #block: number;
  /** The end of the last piece, when it was no whole block. */
  #rest = new Int16Array(0);
  /** Samples in the blocks so far, and how many of the last blocks were loud. */
  #passed = 0;
  #run = 0;

  constructor(rate: number) {
    this.#block = Math.round((rate * BLOCK_MS) / 1000);
  }

  /** The sample at which the voice begins, counted from the start of all the sound. Null while it has not. */
  hear(piece: Int16Array): number | null {
    const samples = new Int16Array(this.#rest.length + piece.length);
    samples.set(this.#rest);
    samples.set(piece, this.#rest.length);
    let at = 0;
    for (; at + this.#block <= samples.length; at += this.#block) {
      this.#run = levelDb(samples, at, at + this.#block) > VOICE_DB ? this.#run + 1 : 0;
      this.#passed += this.#block;
      if (this.#run === VOICE_BLOCKS) return this.#passed - VOICE_BLOCKS * this.#block;
    }
    this.#rest = samples.slice(at);
    return null;
  }
}

/**
 * Finds where speech starts and ends in a clip by loudness alone. Good for a quiet recording.
 * Recordings with music are labelled again with the speech detection model in the page.
 */
export function findSpeech(samples: Int16Array, rate: number): SpeechSpan {
  const block = Math.round((rate * BLOCK_MS) / 1000);
  const levels: number[] = [];
  for (let at = 0; at + block <= samples.length; at += block) levels.push(levelDb(samples, at, at + block));
  const sorted = [...levels].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.1)] ?? -100;
  const loudest = sorted.at(-1) ?? -100;
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const peakDb = peak === 0 ? -100 : 20 * Math.log10(peak / 0x8000);
  const none: SpeechSpan = { start_ms: 0, end_ms: 0, peak_db: peakDb, noise_db: noise, found: false };
  if (loudest < -45 || loudest - noise < 12) return none;

  // Above the background by a clear step, but never so high that a soft ending is lost.
  const limit = Math.max(noise + 8, loudest - 32);
  const loud = levels.map((l) => l > limit);
  // Three blocks in a row, so that a click does not count as speech.
  const run = (i: number): boolean => Boolean(loud[i] && loud[i + 1] && loud[i + 2]);
  let first = -1;
  let last = -1;
  for (let i = 0; i < loud.length; i++) {
    if (!run(i)) continue;
    if (first < 0) first = i;
    last = i + 2;
    while (loud[last + 1]) last++;
  }
  if (first < 0) return none;
  return { start_ms: first * BLOCK_MS, end_ms: (last + 1) * BLOCK_MS, peak_db: peakDb, noise_db: noise, found: true };
}
