import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeWav, encodeWav, fromBase64, levelDb, resample, toBase64, toBytes, toSamples } from "../src/audio/pcm.ts";
import { findSpeech, VoiceStart } from "../src/audio/speech.ts";
import { loadCandidates } from "../src/config.ts";
import { costUsd, inrPerVoiceMinute } from "../src/cost.ts";
import { wholePrompt, type PriceTable } from "../src/contract.ts";
import { buildPrompt, type PromptInput } from "../src/prompt.ts";
import { noUsage } from "../src/providers/emitter.ts";

const tone = (hz: number, seconds: number, rate: number, volume = 0.5): Int16Array =>
  Int16Array.from({ length: Math.round(seconds * rate) }, (_, i) => Math.round(volume * 32767 * Math.sin((2 * Math.PI * hz * i) / rate)));

test("a WAV file survives a round trip", () => {
  const samples = tone(440, 0.3, 16_000);
  const back = decodeWav(encodeWav(samples, 16_000));
  assert.equal(back.rate, 16_000);
  assert.deepEqual(back.samples, samples);
  assert.throws(() => decodeWav(new Uint8Array(100)), /not a WAV file/);
});

test("base64 and samples survive a round trip, also from an odd address", () => {
  const bytes = toBytes(tone(200, 0.05, 16_000));
  assert.deepEqual(fromBase64(toBase64(bytes)), new Uint8Array(bytes));
  const shifted = new Uint8Array(bytes.length + 1);
  shifted.set(bytes, 1);
  assert.deepEqual(toSamples(shifted.subarray(1)), toSamples(bytes));
  // A socket hands over windows into a larger block of memory, and a Buffer copies less than an array does.
  assert.deepEqual(toSamples(Buffer.from(shifted.buffer).subarray(1)), toSamples(bytes));
});

test("changing the sample rate keeps speech and removes what would fold back", () => {
  const speech = resample(tone(1000, 0.5, 48_000), 48_000, 16_000);
  assert.equal(speech.length, 8000);
  assert.ok(Math.abs(levelDb(speech) - levelDb(tone(1000, 0.5, 16_000))) < 0.2);
  const tooHigh = resample(tone(11_000, 0.5, 48_000), 48_000, 16_000);
  assert.ok(levelDb(tooHigh, 400, 7600) < -50, `left ${levelDb(tooHigh, 400, 7600)} dB`);
});

test("speech is found between silence, and silence is not speech", () => {
  const rate = 16_000;
  const clip = new Int16Array(rate * 3);
  for (let i = 0; i < clip.length; i++) clip[i] = Math.round((Math.sin(i * 12.9898) * 43758.5453 % 1) * 30);
  clip.set(tone(180, 1.2, rate), rate * 0.7);
  const span = findSpeech(clip, rate);
  assert.ok(span.found);
  assert.ok(Math.abs(span.start_ms - 700) <= 20, `start ${span.start_ms}`);
  assert.ok(Math.abs(span.end_ms - 1900) <= 20, `end ${span.end_ms}`);
  assert.equal(findSpeech(new Int16Array(rate), rate).found, false);
});

const prices: PriceTable = {
  usd_inr: { rate: 100, date: "2026-12-25", source: "test" },
  models: { voice: { input_text: 1, input_audio: 10, output_text: 2, output_audio: 20, source: "test", checked: "2026-12-25" } },
};

test("cost adds every kind of token, and a missing price is an error, not zero", () => {
  const usage = { ...noUsage("voice"), input: { text: 1_000_000, audio: 100_000, image: 0, cached_text: 0, cached_audio: 0 }, output: { text: 500_000, audio: 50_000 } };
  assert.equal(costUsd(usage, prices), 1 + 1 + 1 + 1);
  assert.equal(costUsd({ ...usage, reported_cost_usd: 0.5 }, prices), 0.5);
  assert.throws(() => costUsd({ ...usage, input: { ...usage.input, cached_text: 5 } }, prices), /cached_text/);
  assert.throws(() => costUsd(noUsage("other"), prices), /no entry for other/);
  assert.equal(inrPerVoiceMinute(0.01, 30, prices), 2);
  assert.equal(inrPerVoiceMinute(0.01, 0, prices), null);
});

const input: PromptInput = {
  character: "sterling", address: "sir", user_name: "Asha", humour: "Light", hindi_script: "Roman letters",
  date: "2026-12-25", time: "10:24", time_zone: "Asia/Kolkata", city: "Indore", pc_name: "Office-PC", pc_online: true,
  foreground_app: "", plan: "Standard", minutes_left: 14, memory: [], summary: "", task: "",
};

test("the prompt is filled in completely", () => {
  for (const character of ["sterling", "vesper"] as const) {
    const text = wholePrompt(buildPrompt({ ...input, character }));
    assert.doesNotMatch(text, /\{[a-z_]+\}/);
    assert.match(text, /On it, sir\./);
    assert.match(text, character === "sterling" ? /CHARACTER: STERLING/ : /CHARACTER: VESPER/);
  }
});

test("where the app says the first words, the model is not asked for an acknowledgement as well, and nothing else changes", () => {
  const [asked, spared] = [buildPrompt(input), buildPrompt({ ...input, acknowledged: true })].map(({ instructions }) => instructions.split("\n"));
  assert.deepEqual(asked!.filter((line) => !spared!.includes(line)), [
    "  For anything that will take more than a moment, say a very short acknowledgement first, such as", '  "On it, sir."',
  ]);
  assert.deepEqual(spared!.filter((line) => !asked!.includes(line)), []);
});

test("nothing that changes from one conversation to the next stands in the rules or in the character", () => {
  const now = buildPrompt(input);
  const later = buildPrompt({
    ...input, date: "2026-12-26", time: "18:07", city: "Pune", pc_name: "Laptop", pc_online: false, foreground_app: "Excel", minutes_left: 2,
    memory: ["Likes tea."], summary: "They spoke about invoices.", task: "Building a sheet",
  });
  assert.equal(later.instructions, now.instructions);
  assert.match(now.context, /^CONTEXT\n[^]*2026-12-25, 10:24/);
  for (const news of ["2026-12-26, 18:07", "Pune", '"Laptop" is offline', "front is Excel", "today: 2.", "Likes tea.", "about invoices.", "Building a sheet"]) assert.ok(later.context.includes(news), news);
});

test("the prompt shows Hindi in one script only, the one that the model has to write", () => {
  for (const character of ["sterling", "vesper"] as const) {
    const roman = wholePrompt(buildPrompt({ ...input, character }));
    assert.match(roman, /use Roman letters\./);
    assert.doesNotMatch(roman, /\p{Script=Devanagari}|Devanagari/u);
    assert.match(roman, /^- Hinglish: "[^"]*Chrome kh/m);
    const own = wholePrompt(buildPrompt({ ...input, character, hindi_script: "Devanagari" }));
    assert.match(own, /use Devanagari\./);
    assert.doesNotMatch(own, /Roman|khol diya|khul gaya|aasman|tees par/);
    assert.match(own, /^- Hinglish: "[^"]*Chrome ख/m);
    assert.equal(own.split("\n").length, roman.split("\n").length);
  }
});

test("the usual voice of each character is in the model's list and suits the character", () => {
  for (const { id, voices, default_voice } of loadCandidates()) {
    for (const character of ["sterling", "vesper"] as const) {
      const usual = voices.find((v) => v.id === default_voice[character]);
      assert.ok(usual && [character, "either"].includes(usual.suits), `${id}: ${character} has "${default_voice[character]}"`);
    }
  }
});

test("with no form of address, no example uses one and no gap is left", () => {
  const text = wholePrompt(buildPrompt({ ...input, address: "" }));
  assert.match(text, /"On it\."/);
  assert.match(text, /"Certainly\. Chrome is open\."/);
  assert.match(text, /"Ji, Chrome khol diya\."/);
  assert.match(text, /Address the user as "" at most once/);
});

test("a voice begins after the hiss and the click before it, in pieces of any size", () => {
  // As the real voices do: a hiss of -50 dB, 20 ms of a click, the hiss again, then the voice at 470 ms.
  const hiss = (ms: number): number[] => Array.from({ length: ms * 24 }, (_, i) => (i % 2 ? 104 : -104));
  const sound = Int16Array.from([...hiss(10), ...Array(20 * 24).fill(500), ...hiss(440), ...tone(180, 0.3, 24_000)]);
  for (const size of [100, 333, 1441, sound.length]) {
    const search = new VoiceStart(24_000);
    let start: number | null = null;
    for (let at = 0; at < sound.length && start === null; at += size) start = search.hear(sound.slice(at, at + size));
    assert.equal(start, 470 * 24, `pieces of ${size}`);
  }
});
