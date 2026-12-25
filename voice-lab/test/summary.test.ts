import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandSet, Outcome, TestCommand, Topic } from "../src/content/types.ts";
import type { PriceTable, ProviderError, Rating, RunFile, TurnRecord, Verdict } from "../src/contract.ts";
import { noUsage } from "../src/providers/emitter.ts";
import { clockOf, stat, summarise, type CandidateSummary } from "../src/summary.ts";

const command = (id: string, topic: Topic, outcome: Outcome = "action"): TestCommand => ({ id, say: id, lang: "en", topic, expect: { outcome } });
const commands: CommandSet = {
  version: 1,
  now: { date: "2026-12-25", time: "10:24", weekday: "Friday", time_zone: "Asia/Kolkata", city: "Indore" },
  default_replies: {},
  commands: [command("chrome", "apps"), command("volume", "sound"), command("folder", "other"), command("joke", "chat", "no_action")],
};
/** One dollar is 100 rupees, a million tokens of sound cost a dollar. */
const prices: PriceTable = {
  usd_inr: { rate: 100, date: "2026-12-25", source: "test" },
  models: { voice: { output_audio: 1, source: "test", checked: "2026-12-25" } },
};
const right: Verdict = { pass: true, reasons: [], false_action: false, needs_ear: false };
const wrong: Verdict = { pass: false, reasons: ["Wrong."], false_action: false, needs_ear: false };
const lost: ProviderError = { kind: "network", code: "closed", message: "Lost.", fatal: true };

interface TurnInput extends Partial<Omit<TurnRecord, "timings">> {
  timings?: Partial<TurnRecord["timings"]>;
}
const turn = ({ timings, ...more }: TurnInput = {}): TurnRecord => ({
  test_id: "chrome", attempt: 1, heard: "", said: "", calls: [], user_seconds: 3, assistant_seconds: 3, usage: [], cost_usd: 0,
  connect_ms: null, errors: [], verdict: null, ...more,
  timings: {
    silence_wait_ms: null, reply_ms: null, reply_after_end_ms: null, tool_call_ms: null, tool_call_after_end_ms: null,
    model_stop_ms: null, playback_stop_ms: null, ...timings,
  },
});
const call = { action: "app.open", args: {}, at_ms: 900, result_code: "done" };
let clock = 0;
/** Each run starts a minute after the one before. */
const run = (records: TurnRecord[], more: Partial<RunFile> = {}): RunFile => {
  const started = Date.UTC(2026, 11, 25) + ++clock * 60_000;
  return {
    version: 1, id: `run-${clock}`, kind: "commands", candidate: "qwen-realtime", model: "voice", voice: "Andre", character: "sterling",
    turns: "client", mode: "hands-free", silence_ms: 600, recordings: "clean", measured_from: "pc",
    started_at: new Date(started).toISOString(), ended_at: new Date(started + 60_000).toISOString(), records, ...more,
  };
};
const summary = (...runs: RunFile[]): CandidateSummary => summarise(runs, [], commands, prices)[0]!;

test("the median is the middle and the 95th percentile is a value that was measured", () => {
  assert.deepEqual(stat([]), { n: 0, median: null, p95: null });
  assert.deepEqual(stat([null, 5, null]), { n: 1, median: 5, p95: 5 });
  assert.deepEqual(stat([30, 10, 20]), { n: 3, median: 20, p95: 30 });
  assert.deepEqual(stat([40, 10, 30, 20]), { n: 4, median: 25, p95: 40 });
  const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);
  for (const [n, p95] of [[19, 19], [20, 19], [21, 20], [40, 38], [60, 57], [100, 95], [101, 96]] as const) {
    assert.equal(stat(upTo(n)).p95, p95, `${n} values`);
  }
});

test("replies are timed without tool calls, commands by their first call, each way of talking apart", () => {
  const s = summary(
    run([
      // The first turn after connecting counts like any other.
      turn({ timings: { reply_ms: 1400, reply_after_end_ms: 800 }, connect_ms: 300 }),
      turn({ timings: { reply_ms: 1600, reply_after_end_ms: 1000 } }),
      // The first sound counts here too, and the call has a time of its own.
      turn({ calls: [call], timings: { reply_ms: 900, reply_after_end_ms: 300, tool_call_ms: 1100, tool_call_after_end_ms: 500 } }),
      turn({ timings: { reply_ms: 9000, reply_after_end_ms: 8400 }, errors: [lost] }),
      // Typed, so there was no last sound.
      turn({ timings: { reply_ms: 200, reply_after_end_ms: 200 }, user_seconds: 0 }),
    ]),
    run([turn({ timings: { reply_ms: 700, reply_after_end_ms: 700, model_stop_ms: 120 }, connect_ms: 500 })], { mode: "push-to-talk", kind: "talk" }),
  );
  assert.deepEqual(s.reply.hands_free, { n: 3, median: 1400, p95: 1600 });
  assert.deepEqual(s.reply.push_to_talk, { n: 1, median: 700, p95: 700 });
  assert.deepEqual(s.reply.after_end, { n: 4, median: 750, p95: 1000 });
  assert.deepEqual(s.reply.only_talk, { n: 2, median: 1500, p95: 1600 });
  assert.equal(s.reply.answer, null);
  // With ready-made first words, the answer itself is timed apart. A turn without them counts as it is, and one without an answer not at all.
  const ready = summary(run([turn({ timings: { reply_ms: 900, answer_ms: 2000 } }), turn({ timings: { reply_ms: 2600 } }), turn({ timings: { reply_ms: 1000, answer_ms: null } })]));
  assert.deepEqual([ready.reply.hands_free.median, ready.reply.answer], [1000, { hands_free: { n: 2, median: 2300, p95: 2600 }, push_to_talk: { n: 0, median: null, p95: null } }]);
  // Older runs without them are left out, because a middle of both would be true for neither.
  const [before, after] = [run([turn({ timings: { reply_ms: 3000 } })]), run([turn({ timings: { reply_ms: 900, answer_ms: 2000 } })])];
  assert.deepEqual(summary(after, before).reply.hands_free, { n: 1, median: 900, p95: 900 });
  assert.deepEqual(s.command.hands_free, { n: 1, median: 1100, p95: 1100 });
  assert.deepEqual(s.command.push_to_talk, { n: 0, median: null, p95: null });
  assert.deepEqual(s.command.after_end, { n: 1, median: 500, p95: 500 });
  assert.deepEqual(s.model_stop, { n: 1, median: 120, p95: 120 });
  assert.deepEqual(s.connect, { n: 2, median: 400, p95: 500 });
});

test("times from the server are used only while there are none from the PC", () => {
  const server = run([turn({ timings: { reply_ms: 500 } })], { measured_from: "server" });
  const pc = run([turn({ timings: { reply_ms: 700 } })]);
  assert.equal(summary(server).reply.hands_free.median, 500);
  assert.equal(summary(server, pc).reply.hands_free.median, 700);
  assert.deepEqual([clockOf([server]), clockOf([server, pc]), clockOf([])], ["server", "pc", "pc"]);
});

test("the newest run with the same settings counts for each command", () => {
  const first = run([turn({ verdict: wrong }), turn({ test_id: "volume", verdict: wrong }), turn({ test_id: "folder", verdict: right })]);
  const again = run([turn({ verdict: right })]);
  // An interruption check judges nothing, so it does not stand in the way of older results.
  const interrupted = run([turn({ test_id: "volume" })]);
  const s = summary(again, first, interrupted).correct;
  assert.deepEqual(s.hands_free, { all: { passed: 2, judged: 3, percent: 66 }, top_five: { passed: 1, judged: 2, percent: 50 } });

  // A line that was cut off says nothing about the model.
  const cut = run([turn({ verdict: wrong, errors: [lost] }), turn({ test_id: "joke", verdict: wrong, errors: [lost] })]);
  assert.deepEqual(summary(first, again, cut).correct.hands_free.all, { passed: 2, judged: 3, percent: 66 });

  // The other way of talking and the noisy recordings are tests of their own.
  const pushed = run([turn({ verdict: wrong })], { mode: "push-to-talk" });
  const noise = run([turn({ verdict: wrong }), turn({ verdict: right, attempt: 2 })], { recordings: "noise" });
  const all = summary(first, again, pushed, noise).correct;
  assert.deepEqual(all.hands_free.all, { passed: 2, judged: 3, percent: 66 });
  assert.deepEqual(all.push_to_talk.all, { passed: 0, judged: 1, percent: 0 });
  assert.deepEqual(all.noise, { passed: 1, judged: 2, percent: 50 });
  // Only recorded commands are the test set.
  assert.equal(summary(run([turn({ verdict: right })], { kind: "soak" })).correct.hands_free.all.percent, null);
  assert.equal(summary(run([turn({ test_id: "gone", verdict: right })])).correct.hands_free.all.judged, 0, "no longer in the test set");
});

test("several commands in one conversation are a test of their own", () => {
  const alone = run([turn({ verdict: right }), turn({ test_id: "volume", verdict: right })]);
  const together = run([turn({ verdict: right }), turn({ test_id: "volume", verdict: wrong })], { together: 10 });
  const s = summary(alone, together).correct;
  assert.deepEqual([s.hands_free.all, s.together], [{ passed: 2, judged: 2, percent: 100 }, { passed: 1, judged: 2, percent: 50 }]);
});

test("only the newest silence wait and turn detection count for the right answers", () => {
  const short = run([turn({ verdict: wrong }), turn({ test_id: "volume", verdict: wrong })], { silence_ms: 300 });
  const usual = run([turn({ verdict: right }), turn({ test_id: "volume", verdict: right })]);
  assert.deepEqual(summary(short, usual).correct.hands_free.all, { passed: 2, judged: 2, percent: 100 });
  const model = run([turn({ verdict: wrong })], { turns: "provider" });
  assert.deepEqual(summary(short, usual, model).correct.hands_free.all, { passed: 0, judged: 1, percent: 0 });
});

test("a share is rounded down, so that it never looks like a target it missed", () => {
  const turns = (passed: number, all: number): TurnRecord[] => Array.from({ length: all }, (_, i) => turn({ verdict: i < passed ? right : wrong }));
  const percent = (passed: number, all: number): number | null => summary(run(turns(passed, all))).correct.hands_free.all.percent;
  assert.deepEqual([percent(35, 37), percent(57, 60), percent(3, 3)], [94, 95, 100], "94.6% is not 95%");
});

test("false actions are counted among chit-chat only, and unjudged words are counted apart", () => {
  const s = summary(
    run([
      turn({ test_id: "joke", verdict: { ...wrong, false_action: true } }),
      turn({ test_id: "folder", verdict: { ...right, needs_ear: true } }),
      turn({ verdict: wrong }),
    ]),
    run([turn({ test_id: "joke", verdict: right })], { recordings: "noise" }),
  );
  assert.deepEqual(s.false_actions, { count: 1, of: 2 });
  assert.equal(s.waiting_for_ear, 1);
});

test("ratings are averaged for each question and each voice", () => {
  const rate = (question: Rating["question"], score: Rating["score"], voice = "Andre", character: Rating["character"] = "sterling"): Rating =>
    ({ at: "2026-12-25T10:00:00Z", candidate: "gemini-live", voice, character, question, score, note: "" });
  const [s, ...others] = summarise([], [
    rate("understanding", 4), rate("understanding", 5), rate("voice", 3), rate("voice", 4), rate("voice", 5, "Charon"), rate("voice", 2, "Sulafat", "vesper"),
  ], commands, prices);
  assert.equal(others.length, 0);
  assert.equal(s!.candidate, "gemini-live", "a candidate with ratings alone is in the list");
  assert.deepEqual(s!.hinglish, { understanding: 4.5, natural: null });
  assert.deepEqual(s!.voices, [
    { voice: "Charon", character: "sterling", score: 5, ratings: 1 },
    { voice: "Andre", character: "sterling", score: 3.5, ratings: 2 },
    { voice: "Sulafat", character: "vesper", score: 2, ratings: 1 },
  ]);
});

test("a voice minute costs the whole session divided by the speech in both directions", () => {
  const spoken = (tokens: number, more: TurnInput = {}): TurnRecord =>
    turn({ usage: [{ ...noUsage("voice"), output: { text: 0, audio: tokens } }], cost_usd: 99, ...more });
  const cost = (records: TurnRecord[], more: Partial<RunFile> = {}): RunFile => run(records, { kind: "cost", script: "chat", ...more });
  // 5,000 tokens are $0.005, or 50 paise. 30 seconds of speech are half a minute. The price table
  // wins over what the relay wrote down, so that a new price changes old measurements.
  const s = summary(cost([spoken(2000, { user_seconds: 10, assistant_seconds: 5 }), spoken(3000, { user_seconds: 5, assistant_seconds: 10 })]));
  assert.deepEqual(s.cost, { commands: null, chat: 1, long: null });

  const older = cost([spoken(5000, { user_seconds: 30, assistant_seconds: 0 })]);
  const newer = cost([spoken(10_000, { user_seconds: 30, assistant_seconds: 0 })]);
  const broken = cost([spoken(1000), spoken(1000, { errors: [lost] })]);
  assert.equal(summary(newer, older).cost.chat, 2, "the newest one");
  assert.equal(summary(older, newer, broken).cost.chat, 2, "one that broke off does not count");
  // A price that is missing, or usage that was never reported, must not turn into a low cost.
  assert.equal(summary(cost([spoken(5000), turn({ usage: [noUsage("unknown")], cost_usd: 0 })])).cost.chat, null);
  assert.equal(summary(cost([spoken(5000), turn()])).cost.chat, null);
  const reported = turn({ usage: [{ ...noUsage("unknown"), reported_cost_usd: 0.01 }], user_seconds: 60, assistant_seconds: 0 });
  assert.equal(summary(cost([reported])).cost.chat, 1, "what the provider reports needs no price");
});

test("stability counts every error of the long run, and tells a lost session from one that never opened", () => {
  const limited: ProviderError = { kind: "rate_limit", code: "429", message: "Too many.", fatal: false };
  const refused: ProviderError = { kind: "rate_limit", code: "429", message: "Too many.", fatal: true };
  const s = summary(run([turn(), turn({ errors: [limited, limited] }), turn({ errors: [lost] }), turn({ errors: [refused], user_seconds: 0 })], { kind: "soak" }), run([turn()]));
  assert.deepEqual(s.stability, { minutes: 1, turns: 4, dropped: 1, errors: { rate_limit: 3, network: 1 } });
});

test("every candidate has its own summary", () => {
  const soak = { kind: "soak" } as const;
  const all = summarise([run([turn()], soak), run([turn(), turn()], { ...soak, candidate: "gemini-live" })], [], commands, prices);
  assert.deepEqual(all.map((s) => [s.candidate, s.stability.turns]), [["qwen-realtime", 1], ["gemini-live", 2]]);
  assert.deepEqual(summarise([], [], commands, prices), []);
});
