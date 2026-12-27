import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { dataLines } from "../../src/voice/dialect.ts";
import { heardPart } from "../../src/voice/heard.ts";
import { Book, patiently } from "../../src/voice/patience.ts";
import { noUsage } from "../../src/voice/provider.ts";
import { cutSentences, forSpeech } from "../../src/voice/sentences.ts";
import { type Job, job } from "../../src/voice/services.ts";
import { readSound, toSamples, withoutLead, withoutTail } from "../../src/voice/sound.ts";

const from = async function* <T>(...pieces: T[]): AsyncGenerator<T> { yield* pieces; };
const all = async <T>(pieces: AsyncIterable<T>): Promise<T[]> => { const list: T[] = []; for await (const piece of pieces) list.push(piece); return list; };
const joined = (pieces: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(pieces));

test("a text is cut into sentences only where one surely ends", () => {
  const cut = (text: string): string[] => cutSentences(text, true).sentences.map((sentence) => sentence.trim());
  for (const [text, count] of [
    ["It is noon. The sun is out! Shall we go?", 3], ["It costs Rs. 500. That is fair.", 2], ["We meet at 4 p.m. on Friday. Fine.", 2], ["budget.xlsx is open. It has 3.5 pages.", 2], ["Dr. Mehta and J. K. Rao are here.", 1], ["Wait... he said. Then he left.", 2],
    ["हो गया। अब बताइए, क्या करूँ? ठीक है।", 3], ["कुल रु. 500 हुए। बस।", 2], ["1. Open it\n2. Save it", 2], ["He said \"Go.\" Then he left.", 2], ["**Done.** Next.", 2], ["— ! … ?", 0], ["No full stop", 1],
  ] as [string, number][]) assert.equal(cut(text).length, count, `${text} -> ${cut(text).join(" | ")}`);
  // While it is still being written, the last one waits: "Rs." could go on, and "3." become "3.5".
  assert.deepEqual(cutSentences("It is noon. It costs 3.", false), { sentences: ["It is noon."], rest: " It costs 3." });
  assert.deepEqual(cutSentences("Is it? Yes", false), { sentences: ["Is it?"], rest: " Yes" });
  // Nothing gets lost, wherever the pieces of the model end.
  const text = "First. Second one, at 4 p.m. sharp! तीसरा। Fourth?\nLast";
  for (let at = 0; at <= text.length; at += 1) {
    const early = cutSentences(text.slice(0, at), false);
    const late = cutSentences(early.rest + text.slice(at), true);
    assert.equal([...early.sentences, ...late.sentences].join("").replace(/\s+/g, ""), text.replace(/\s+/g, ""), `cut after ${at}`);
  }
});

test("signs that nobody should hear are taken out before speech", () => {
  for (const [written, spoken] of [
    ["**Bold** and `code` and *this*", "Bold and code and this"], ["# A heading", "A heading"], ["- One point", "One point"], ["[the page](https://example.com/a_b)", "the page"], ["my_file_2.txt is __here__", "my_file_2.txt is here"], ["Well done 🎉👍🏽 🇮🇳", "Well done"], ["2 * 3 * 4", "2 × 3 × 4"], ["a * b", "a b"], ["ठीक   है।", "ठीक है।"],
  ] as [string, string][]) assert.equal(forSpeech(written), spoken);
});

test("an event stream is read the same way wherever the network cuts it, also in the middle of a letter", async () => {
  const bytes = new TextEncoder().encode(": a comment\r\ndata: {\"a\":\"खोल दो\"}\r\n\r\nevent: x\ndata:two\n\ndata: [DONE]\n\ndata: cut off");
  for (let at = 0; at <= bytes.length; at += 1) assert.deepEqual(await all(dataLines(from(bytes.slice(0, at), bytes.slice(at)))), ["{\"a\":\"खोल दो\"}", "two", "[DONE]"], `cut after ${at}`);
});

test("sound comes out in whole samples, and only in the kind that the apps play", async () => {
  const sound = Uint8Array.from({ length: 11 }, (_, i) => i);
  for (let at = 0; at <= sound.length; at += 1) {
    const pieces = await all(readSound("audio/pcm;rate=24000;channels=1", from(sound.slice(0, at), sound.slice(at))));
    assert.ok(pieces.every((piece) => piece.length % 2 === 0));
    assert.deepEqual(joined(pieces), sound.slice(0, 10), "half a sample at the very end is dropped");
  }
  for (const type of ["audio/mpeg", "audio/pcm;rate=44100", "audio/pcm;rate=24000;channels=2", "text/html", null]) await assert.rejects(all(readSound(type, from(sound))), { kind: "protocol", code: "kind_of_sound" });
  // Samples can begin at an odd address in the memory of the network.
  assert.deepEqual(toSamples(Buffer.from([9, 1, 0, 2, 0, 7]).subarray(1, 5)), Int16Array.from([1, 2]));
});

test("the silence around a voice is taken off, except for a little", async () => {
  const [silence, voice] = [new Int16Array(12_000), Int16Array.from({ length: 4_800 }, (_, i) => (i % 2 ? 6_000 : -6_000))];
  const sound = joined([silence, voice, silence].map((part) => new Uint8Array(part.buffer)));
  const spoken = joined(await all(withoutLead(from(sound.slice(0, 7_000), sound.slice(7_000)))));
  assert.equal(spoken.length, sound.length - 24_000 + 40 * 48, "40 ms stay before the voice, so that a soft first letter is whole");
  assert.equal(withoutTail(spoken).length, 40 * 48 + 9_600 + 120 * 48);
  await assert.rejects(all(withoutLead(from(new Uint8Array(24_000)))), { kind: "protocol", code: "no_sound" });
});

test("what was heard of a sentence is counted in whole words, and in doubt too few", () => {
  const sentence = { text: "The old king had six sons", ms: 1_000, complete: true };
  assert.deepEqual([0, 200, 500, 800, 900, 5_000].map((ms) => heardPart(sentence, ms)), ["", "The—", "The old king—", "The old king had six—", "The old king had six sons", "The old king had six sons"]);
  // Of one that is still being made nobody knows the length, so it is taken for long.
  assert.equal(heardPart({ ...sentence, ms: 500, complete: false }, 5_000), "The—");
  assert.equal(heardPart({ text: "", ms: 0, complete: true }, 0), "");
});

test("two requests are counted once each, whenever the turn ends after one of them has won", async () => {
  // In between, the generator has a few steps to go. A few more than it needs are tried.
  for (let steps = 0; steps < 12; steps += 1) {
    const counted: string[] = [];
    const names = new Map<Job<unknown>, string>();
    const book = new Book((one) => counted.push(names.get(one)!));
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const turn = new AbortController();
    const ask = ({ signal, again }: { signal: AbortSignal; again: boolean }): Job<string> => {
      const one = job(signal, () => noUsage("a"), async function* () { await (again ? second : first).promise; yield "Hello"; });
      names.set(one, again ? "second" : "first");
      return one;
    };
    const lost: Promise<void>[] = [];
    const read = (async () => {
      for await (const _ of patiently({ name: "think", ask, patience: { again_after_ms: 1, give_up_after_ms: 1_000 }, silentMs: 1_000, signal: turn.signal, book, onLost: (one) => lost.push(one.finish().then(() => { counted.push(names.get(one.job)!); })) }));
    })().catch(() => {});
    while (names.size < 2) await sleep(1);
    first.resolve();
    let step = Promise.resolve();
    for (let i = 0; i < steps; i += 1) step = step.then(() => {});
    await step;
    turn.abort(new Error("over"));
    book.closeAll();
    await read;
    second.resolve();
    await Promise.all(lost);
    assert.deepEqual(counted.sort(), ["first", "second"], `after ${steps} steps`);
  }
});
