import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadCandidates, loadPrices } from "../src/config.ts";
import type { Candidate, PriceTable } from "../src/contract.ts";
import {
  budget, exceptVoice, jobInr, limitsTables, loadLimits, planLimits, received, table, voiceCosts, type Input, type Job, type LimitsFile,
} from "../src/limits.ts";
import type { CandidateSummary } from "../src/summary.ts";

const number = (value: Input["value"]): Input => ({ value, what: "x", how: "assumed", source: "test" });
const job = (more: Partial<Job>): Job => ({
  what: "x", model: "text", new_tokens: 0, repeated_tokens: 0, written_tokens: 0, search_usd: 0, how: "assumed", source: "test", ...more,
});
/** Round numbers, so that every sum below can be done in the head. A dollar is 100 rupees. */
const prices: PriceTable = {
  usd_inr: { rate: 100, date: "2026-12-25", source: "test" },
  models: { text: { input_text: 1, cached_text: 0.1, output_text: 10, source: "test", checked: "2026-12-25" } },
};
const file: LimitsFile = {
  inputs: {
    standard_year: number(12_000), premium_year: number(36_000), top_up_price: number(100),
    gst_percent: number(20), payment_fee_percent: number(4), card_renewal_percent: number(1), budget_percent: number(50), credit_fee_percent: number(10),
    server_month: number(1000), users: number(100),
    standard_minutes: number([20, 15, 12, 10]), standard_tasks: number(2), standard_searches: number(1),
    premium_times: number(2), premium_hard: number(30), premium_tasks: number(8), premium_searches: number(2),
    typed_messages: number([20]), top_up_minutes: number([100, 75]), top_up_most: number(0.65), trial_percent: number(50), trial_days: number(7),
  },
  jobs: {
    task: job({ new_tokens: 5000, repeated_tokens: 50_000 }), // $0.005 + $0.005, with the fee ₹1.10
    hard: job({ written_tokens: 10_000 }), // $0.10, ₹11
    message: job({ new_tokens: 1000 }), // $0.001, ₹0.11
    search: job({ search_usd: 0.01 }), // ₹1.10
  },
  targets: {},
};
const TYPED = 20;
const plans = (voice: number): ReturnType<typeof planLimits> => planLimits(file, prices, voice, TYPED);
const near = (got: number | undefined, want: number): void => assert.ok(got !== undefined && Math.abs(got - want) < 1e-6, `got ${got}, want ${want}`);

test("what reaches the owner: the fee is taken on the amount with GST, and carries GST itself", () => {
  // 12,000 + 20% = 14,400. 5% of that is 720, and 20% on the fee is 144.
  assert.deepEqual(received(file, 12_000, true), { price: 12_000, gst: 2400, paid: 14_400, fee: 720, fee_gst: 144, reaches_you: 11_136 });
  // A top-up is paid once, without the addition for renewals: 4% of 120 is 4.80, and 0.96.
  near(received(file, 100, false).reaches_you, 94.24);
  near(budget(file, "standard"), 464);
  near(budget(file, "premium"), 1392);
});

test("with a plain 2% fee the budgets are the reference figures of spec 6.6", () => {
  const plain = { ...file.inputs, gst_percent: number(0), payment_fee_percent: number(2), card_renewal_percent: number(0) };
  const spec: LimitsFile = { ...file, inputs: { ...plain, standard_year: number(5489), premium_year: number(16_489) } };
  assert.equal(Math.round(received(spec, 5489, true).reaches_you / 12), 448);
  assert.equal(Math.round(budget(spec, "standard")), 224);
  assert.equal(Math.round(budget(spec, "premium")), 673);
});

test("each piece of work is priced from its tokens, its search and the credit fee", () => {
  for (const [name, rupees] of [["task", 1.1], ["hard", 11], ["message", 0.11], ["search", 1.1]] as const) near(jobInr(file, prices, name), rupees);
  assert.throws(() => jobInr({ ...file, jobs: { task: job({ model: "gone" }) } }, prices, "task"), /no entry for gone/);
});

test("rule 1: Standard takes the first of 20, 15, 12 and 10 that fits, and never less", () => {
  // Budget 464, less 66 for tasks, 66 for typed chat, 33 for searches and 10 for the server.
  near(exceptVoice(file, prices, "standard", TYPED).left, 289);
  for (const [cost, minutes] of [[0.4, 20], [0.48, 20], [0.49, 15], [0.64, 15], [0.65, 12], [0.8, 12], [0.81, 10], [0.96, 10], [0.97, null], [5, null]] as const) {
    assert.equal(plans(cost).standard.minutes, minutes, `₹${cost} a minute`);
  }
  assert.deepEqual(plans(0.7).standard.steps.map((s) => [s.minutes, Math.round(s.voice), s.fits]), [[20, 420, false], [15, 315, false], [12, 252, true], [10, 210, true]]);
});

test("rule 2: Premium gets double the voice, then hard tasks, then complex tasks with what is left", () => {
  // Budget 1,392, less 66 for typed chat, 66 for searches and 10 for the server.
  near(exceptVoice(file, prices, "premium", TYPED).left, 1250);
  // 40 minutes a day cost 480. All 30 hard tasks cost 330, and 8 complex ones a day 264.
  const cheap = plans(0.4).premium;
  assert.deepEqual([cheap.minutes, cheap.hard, cheap.tasks, Math.round(cheap.left_over)], [40, 30, 8, 176]);
  // Standard has no number at ₹1.80, so Premium is tried with double the lowest step: 1,080 for
  // voice leave 170, which is 15 hard tasks and nothing for complex ones.
  const dear = plans(1.8);
  assert.equal(dear.standard.minutes, null);
  assert.deepEqual([dear.premium.minutes, dear.premium.fits, dear.premium.hard, dear.premium.tasks, Math.round(dear.premium.left_over)], [20, true, 15, 0, 5]);
  // With Standard's 2 complex tasks a day (66) kept, 104 are left for hard tasks.
  assert.equal(dear.premium.hard_beside_standard_tasks, 9);
  assert.equal(plans(2).premium.hard_beside_standard_tasks, null, "50 are left, and the 2 complex tasks cost 66");
  const tooDear = plans(2.1).premium;
  assert.deepEqual([tooDear.fits, tooDear.hard, tooDear.tasks], [false, 0, 0]);
});

test("rules 3 and 4: the top-up shrinks above ₹0.65, and the trial is half of Standard", () => {
  assert.deepEqual([plans(0.65).top_up.minutes, plans(0.651).top_up.minutes], [100, 75]);
  near(plans(0.65).top_up.reaches_you - plans(0.65).top_up.voice, 29.24);
  near(plans(0.4).trial?.minutes, 10);
  near(plans(0.4).trial?.voice, 28);
  near(plans(0.5).trial?.minutes, 7.5);
  assert.equal(plans(1).trial, null, "no half of a number that does not exist");
});

test("a table shows the working, says what cannot be done, and never prints a limit below the lowest", () => {
  const costs = [0.4, 0.5, 1.8, 2.1, null].map((inr, i) => ({ who: "ABCDE"[i]!, session: "5-minute chat", inr }));
  const text = limitsTables(file, prices, costs);
  const row = (letter: string, part: string): string[] =>
    text.split(part)[1]!.split("\n").find((line) => line.startsWith(`| ${letter} `))!.split("|").map((cell) => cell.trim()).slice(1, -1);
  assert.deepEqual(row("A", "**Standard.**").slice(2, 4), ["₹0.40", "₹240.00 fits"]);
  assert.deepEqual(row("A", "**Standard.**").slice(-2), ["20 minutes a day", "10 minutes a day, ₹28.00 of voice"]);
  assert.deepEqual(row("B", "**Standard.**").slice(3), ["₹300.00 too much", "₹225.00 fits", "₹180.00 fits", "₹150.00 fits", "15 minutes a day", "7.5 minutes a day, ₹26.25 of voice"]);
  assert.deepEqual(row("C", "**Standard.**").slice(-2), ["cannot meet the rule", "-"]);
  assert.deepEqual(row("C", "**Premium.**").slice(2), ["20 a day (double the lowest step)", "20 x 30 x ₹1.80 = ₹1,080.00", "15 a month", "0 a day", "₹5.00", "9 a month"]);
  assert.equal(row("D", "**Premium.**")[4], "cannot meet the rule");
  assert.deepEqual(row("D", "### Top-up").slice(2), ["75 minutes", "₹94.24", "₹157.50", "-₹63.26, a loss"]);
  assert.equal(row("E", "**Standard.**")[2], "not measured");
  assert.match(text, /\| Budget for a month of full use \(50%\) +\| ₹464\.00 +\| ₹1,392\.00/);
  assert.match(text, /\(5,000 x \$1 \+ 50,000 x \$0\.1\) \/ 10,00,000/);
});

test("when nothing is left for voice, no voice model can help, and the table says that", () => {
  const busy: LimitsFile = { ...file, inputs: { ...file.inputs, typed_messages: number([500, 20]) } };
  const text = limitsTables(busy, prices, [{ who: "A", session: "5-minute chat", inr: 0.4 }]);
  // 500 messages a day are 1,650 a month: 1,759 against 464.
  assert.match(text, /\*\*Standard cannot meet the rule with any voice model\.\*\* Everything except voice already costs ₹1,295\.00 more/);
  assert.match(text, /The limits with 20 typed messages a day\n\n\*\*Standard\.\*\* .*₹289\.00/);
  // What a minute may cost at 20, 15, 12 and 10 a day: 289 for voice with both complex tasks, 33 more for each one less.
  const most = text.split("### The most a voice minute may cost")[1]!.split("###")[0]!;
  const rows = most.split("\n").filter((line) => /^\| \d/.test(line)).map((line) => line.split("|").map((cell) => cell.trim()).slice(1, -1));
  assert.deepEqual(rows, [
    ["20", "2", "₹289.00", "₹0.48", "₹0.64", "₹0.80", "₹0.96"],
    ["20", "1", "₹322.00", "₹0.53", "₹0.71", "₹0.89", "₹1.07"],
    ["20", "0", "₹355.00", "₹0.59", "₹0.78", "₹0.98", "₹1.18"],
  ]);
});

test("the credit fee is added only where the voice is bought through OpenRouter", () => {
  const candidate = (letter: string, key: string): Candidate =>
    ({ id: letter, letter, name: letter, model: "x", needs: [key], voices: [], default_voice: { sterling: "", vesper: "" }, options: {} });
  const summary = (id: string): CandidateSummary => ({ candidate: id, cost: { commands: null, chat: 1, long: 2 } }) as CandidateSummary;
  const costs = voiceCosts(file, [candidate("A", "GEMINI_API_KEY"), candidate("C", "OPENROUTER_API_KEY"), candidate("D", "X")], [summary("A"), summary("C")]);
  assert.deepEqual(costs.map((c) => [c.who, c.session, c.inr === null ? null : c.inr.toFixed(2)]), [
    ["A", "ten short commands", null], ["A", "5-minute chat", "1.00"], ["A", "20-minute session", "2.00"],
    ["C", "ten short commands", null], ["C", "5-minute chat", "1.10"], ["C", "20-minute session", "2.20"],
    ["D", "ten short commands", null], ["D", "5-minute chat", null], ["D", "20-minute session", null],
  ]);
});

test("limits.json is complete: every number has a source, and the tables have no gaps", () => {
  const real = loadLimits();
  for (const [name, x] of [...Object.entries(real.inputs), ...Object.entries(real.jobs), ...Object.entries(real.targets)]) {
    assert.ok(["measured", "looked up", "assumed"].includes(x.how), name);
    assert.ok(x.source.length > 5 && x.what.length > 3, name);
  }
  const costs = voiceCosts(real, loadCandidates(), []).map((c, i) => ({ ...c, inr: i % 4 === 0 ? null : i / 5 }));
  assert.doesNotMatch(limitsTables(real, loadPrices(), costs), /NaN|undefined|Infinity|null|\[object/);
});

test("a slip in limits.json is named, not turned into a wrong limit", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "limits-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "limits.json");
  const write = (value: unknown): void => writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  write({ ...file, inputs: { ...file.inputs, users: number("100" as never) } });
  assert.throws(() => loadLimits(path), /"users" must be a number/);
  write({ ...file, jobs: { task: job({ new_tokens: -5 }) } });
  assert.throws(() => loadLimits(path), /"task" must be a number/);
  write('{ "inputs": { "users": 5, } }');
  assert.throws(() => loadLimits(path), /missing comma/);
  assert.throws(() => planLimits({ ...file, inputs: {} }, prices, 1, 1), /limits\.json has no/);
});

test("columns are even, so that a table reads well in a terminal", () => {
  assert.equal(table(["", "Long title"], [["a", "1"], ["bcde", "₹2.50"]]), "|      | Long title |\n| ---- | ---------- |\n| a    | 1          |\n| bcde | ₹2.50      |");
});
