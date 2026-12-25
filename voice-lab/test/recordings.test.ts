import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTake } from "../web/recordings.ts";
import type { SpeechModel } from "../web/audio/speech-model.ts";

const RATE = 16_000;
const level = (db: number): number => Math.round(0x8000 * 10 ** (db / 20));
/** Four tones in place of the voice, over a steady background. Both levels are in dB below the loudest. */
function sound(ms: number, voice: { from: number; to: number; db: number }, background: number): Int16Array {
  return Int16Array.from({ length: (ms * RATE) / 1000 }, (_, i) => {
    const at = (i * 1000) / RATE;
    const tones = at >= voice.from && at < voice.to ? [5, 8.1, 13.7, 21.3].reduce((sum, t) => sum + Math.sin(i / t), 0) : 0;
    return Math.round((tones / Math.SQRT2) * level(voice.db) + (i % 2 ? 1 : -1) * level(background));
  });
}
/** In place of the speech model, which needs a browser. */
const hears = (start_ms: number, end_ms: number): SpeechModel => ({ find: async () => ({ start_ms, end_ms }) }) as unknown as SpeechModel;
const check = async (set: "clean" | "noise", samples: Int16Array, model: SpeechModel | null, say = "Open Chrome."): Promise<string | null> =>
  (await checkTake("open-chrome-en", set, samples, model, "2026-12-25T05:42:23.526Z", say)).problem;

test("a good take is kept in both rounds", async () => {
  const take = sound(2_600, { from: 700, to: 1_600, db: -20 }, -65);
  assert.equal(await check("clean", take, null), null);
  assert.equal(await check("clean", take, hears(700, 1_600)), null);
  assert.equal(await check("noise", sound(2_600, { from: 700, to: 1_600, db: -20 }, -38), hears(700, 1_600)), null);
});

test("music in the quiet round is noticed, also when it hides the voice", async () => {
  assert.match((await check("clean", sound(2_100, { from: 1_440, to: 1_880, db: -20 }, -35), hears(0, 2_000)))!, /quiet room/);
});

test("singing that was taken for the voice is noticed by its length", async () => {
  const song = sound(19_000, { from: 300, to: 17_400, db: -30 }, -62);
  assert.match((await check("noise", song, hears(300, 17_400), "Chrome khol do."))!, /much longer than the sentence/);
  // A long sentence may take its time.
  const say = "Rent baarah hazaar, bijli pandrah sau, WiFi aath sau: iska Excel aur PDF dono bana do.";
  assert.equal(await check("noise", song, hears(300, 9_000), say), null);
});
