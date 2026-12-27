import { INPUT_RATE, OUTPUT_RATE, VoiceFailure } from "./provider.ts";

/** Small helpers for sound with 16 bits, mono. */

export const INPUT_BYTES_PER_MS = (INPUT_RATE * 2) / 1000;
export const OUTPUT_BYTES_PER_MS = (OUTPUT_RATE * 2) / 1000;

export const joined = (pieces: Uint8Array[]): Uint8Array => {
  const all = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) { all.set(piece, at); at += piece.length; }
  return all;
};

/** Copies when the bytes do not start on an even address. */
export const toSamples = (bytes: Uint8Array): Int16Array => {
  const even = bytes.byteLength - (bytes.byteLength % 2);
  if (bytes.byteOffset % 2 === 0) return new Int16Array(bytes.buffer, bytes.byteOffset, even / 2);
  // Not `slice`: on a Buffer it copies nothing.
  return new Int16Array(new Uint8Array(bytes.subarray(0, even)).buffer);
};

/** A WAV file of what the user says. */
export const wavOf = (sound: Uint8Array): Buffer => {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + sound.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // plain samples
  head.writeUInt16LE(1, 22); // one channel
  head.writeUInt32LE(INPUT_RATE, 24);
  head.writeUInt32LE(INPUT_RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(sound.length, 40);
  return Buffer.concat([head, sound]);
};

/** Loudness in decibels below the loudest possible. Silence is -100. */
const levelOf = (samples: Int16Array): number => {
  let sum = 0;
  for (const sample of samples) sum += (sample / 0x8000) ** 2;
  const mean = Math.sqrt(sum / Math.max(1, samples.length));
  return mean < 1e-5 ? -100 : 20 * Math.log10(mean);
};

/** This many blocks of 10 ms in a row, louder than this, are a computer voice. Set in Phase 0 with 184 real samples. */
const VOICE_BLOCKS = 4;
const VOICE_DB = -39;
const BLOCK = OUTPUT_RATE / 100;
/** What is kept of the silence before a sentence, so that a soft first letter stays whole: 40 ms. */
const LEAD = Math.round(OUTPUT_RATE * 0.04);

/**
 * Leaves out the silence with which voices begin a sentence. Kokoro sends up to half a second of it, and the user would wait
 * that much longer for the first word. The end of the sentence before is pause enough.
 */
export async function* withoutLead(pieces: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let waiting: Uint8Array | null = new Uint8Array(0);
  let seen = 0;
  let loud = 0;
  for await (const piece of pieces) {
    if (!waiting) { yield piece; continue; }
    waiting = joined([waiting, piece]);
    const samples = toSamples(waiting);
    for (; loud < VOICE_BLOCKS && seen + BLOCK <= samples.length; seen += BLOCK) loud = levelOf(samples.subarray(seen, seen + BLOCK)) > VOICE_DB ? loud + 1 : 0;
    if (loud < VOICE_BLOCKS) continue;
    yield waiting.slice(Math.max(0, seen - VOICE_BLOCKS * BLOCK - LEAD) * 2);
    waiting = null;
  }
  // Nothing but silence is no answer.
  if (waiting) throw new VoiceFailure("protocol", "no_sound");
}

/** What is kept of the silence after words that were spoken beforehand: 120 ms. */
const TAIL = Math.round(OUTPUT_RATE * 0.12);
const QUIET = 0x8000 * 10 ** (-45 / 20);

/** Leaves out the silence at the end, so that the answer can follow at once. */
export const withoutTail = (sound: Uint8Array): Uint8Array => {
  const samples = toSamples(sound);
  const last = samples.findLastIndex((sample) => Math.abs(sample) > QUIET);
  return sound.slice(0, Math.min(samples.length, last + 1 + TAIL) * 2);
};

/** The sound of a reply, in whole samples. A piece can end in the middle of one, and the spare byte belongs to the next piece. */
export async function* readSound(type: string | null, pieces: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const setting = (name: string, usual: number): number => Number(new RegExp(`${name}=(\\d+)`).exec(type ?? "")?.[1] ?? usual);
  // Kokoro speaks with 24 kHz everywhere. Another model that does not would need a converter here.
  if (!/^audio\/pcm\b/i.test(type ?? "") || setting("channels", 1) !== 1 || setting("rate", OUTPUT_RATE) !== OUTPUT_RATE) throw new VoiceFailure("protocol", "kind_of_sound");
  let spare = new Uint8Array(0);
  for await (const piece of pieces) {
    const all = joined([spare, piece]);
    const even = all.length - (all.length % 2);
    spare = all.slice(even);
    if (even > 0) yield all.slice(0, even);
  }
}
