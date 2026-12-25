import { encodeWav } from "../../src/audio/pcm.ts";

/** What the pretend microphone hears, one part after the other. */
export type Part = { silence: number } | { speech: number; volume?: number };

/** Four vowels as the first four resonances of a voice, in Hz. */
const VOWELS = [[730, 1090, 2440, 3400], [270, 2290, 3010, 3600], [530, 1840, 2480, 3500], [300, 870, 2240, 3300]] as const;
const WIDTHS = [80, 100, 140, 200];
const SYLLABLE_MS = 230;

/**
 * Sound that the speech detection model takes for a voice, made without a recording of anybody:
 * a buzz like vocal cords, sent through the resonances of moving vowels, in syllables. No words.
 */
function voice(samples: number, rate: number, volume: number): Float64Array {
  const out = new Float64Array(samples);
  const memory = WIDTHS.map(() => [0, 0] as [number, number]);
  const syllable = (SYLLABLE_MS * rate) / 1000;
  let phase = 0;
  for (let i = 0; i < samples; i++) {
    const at = i / syllable;
    const n = Math.floor(at);
    const inside = at - n;
    // The pitch falls over the sentence and wavers a little, as people do.
    const pitch = 145 - 35 * (i / samples) + 6 * Math.sin((2 * Math.PI * 4.7 * i) / rate);
    phase = (phase + pitch / rate) % 1;
    // Air through the vocal cords: open, then snapping shut. The snap makes the overtones.
    let x = phase < 0.6 ? phase * phase * (0.6 - phase) * 9 : phase < 0.64 ? -0.8 : 0;
    x += (noise(i) - 0.5) * 0.02;
    const from = VOWELS[n % VOWELS.length]!;
    const to = VOWELS[(n + 1) % VOWELS.length]!;
    const glide = Math.max(0, (inside - 0.6) / 0.4);
    for (const [k, width] of WIDTHS.entries()) {
      const hz = from[k]! + (to[k]! - from[k]!) * glide;
      const r = Math.exp((-Math.PI * width) / rate);
      const a = 2 * r * Math.cos((2 * Math.PI * hz) / rate);
      const [y1, y2] = memory[k]!;
      const y = (1 - a + r * r) * x + a * y1 - r * r * y2;
      memory[k] = [y, y1];
      x = y;
    }
    out[i] = x * Math.sin(Math.PI * Math.min(1, inside * 1.15)) ** 0.7;
  }
  const loudest = out.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  return out.map((v) => (v / loudest) * volume);
}

/** Repeatable noise between 0 and 1, so that a test hears the same thing every time. */
const noise = (i: number): number => {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

export function fakeSpeech(parts: Part[], rate = 16_000): Int16Array {
  const pieces = parts.map((part) => {
    const ms = "speech" in part ? part.speech : part.silence;
    const samples = Math.round((ms * rate) / 1000);
    return "speech" in part ? voice(samples, rate, part.volume ?? 0.5) : new Float64Array(samples);
  });
  const all = new Int16Array(pieces.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const piece of pieces) {
    // A quiet room is never digital silence.
    for (const v of piece) all[at] = Math.round((v + (noise(at++) - 0.5) * 0.0006) * 32_767);
  }
  return all;
}

export const fakeMicrophone = (parts: Part[]): Uint8Array => encodeWav(fakeSpeech(parts, 48_000), 48_000);
