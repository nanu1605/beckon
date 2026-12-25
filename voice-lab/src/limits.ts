/**
 * The plan limits of spec 6.6, worked out from the measured cost of a voice minute. Every number
 * that goes in is in `limits.json`, with where it comes from, or in `prices.json`. The tables show
 * the working, so that a chartered accountant can follow it line by line.
 *
 * Two things are added to the formula of 6.6, because they cost money too: live answers from the
 * web, and the fee for buying OpenRouter credit.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Candidate, PriceTable, ProviderUsage } from "./contract.ts";
import { costUsd, toInr } from "./cost.ts";
import type { CandidateSummary } from "./summary.ts";

type How = "measured" | "looked up" | "assumed";
export interface Input {
  value: number | number[];
  what: string;
  how: How;
  source: string;
}
/** What a text model reads and writes for one piece of work. */
export interface Job {
  what: string;
  model: string;
  new_tokens: number;
  /** Text the model has just seen, which its host sells at a lower price. */
  repeated_tokens: number;
  written_tokens: number;
  search_usd: number;
  how: How;
  source: string;
}
export interface LimitsFile {
  inputs: Record<string, Input>;
  jobs: Record<string, Job>;
  targets: Record<string, Input>;
}

const PATH = fileURLToPath(new URL("../limits.json", import.meta.url));

/** The owner may change this file by hand, so a slip has to be named, not turned into a wrong limit. */
export function loadLimits(path: string = PATH): LimitsFile {
  let file: LimitsFile;
  try {
    file = JSON.parse(readFileSync(path, "utf8")) as LimitsFile;
  } catch (error) {
    throw new Error(`limits.json cannot be read. Look for a missing comma or quote near the last change. (${(error as Error).message})`);
  }
  const wrong = (name: string): Error => new Error(`limits.json: "${name}" must be a number, or a list of numbers, that is not below zero.`);
  const good = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value >= 0;
  for (const [name, { value }] of [...Object.entries(file.inputs), ...Object.entries(file.targets)]) {
    if (![value].flat().every(good) || [value].flat().length === 0) throw wrong(name);
  }
  for (const [name, job] of Object.entries(file.jobs)) {
    if (![job.new_tokens, job.repeated_tokens, job.written_tokens, job.search_usd].every(good)) throw wrong(name);
  }
  return file;
}

/** One input or target. A list gives its first number. */
export function input(from: Record<string, Input>, name: string): number {
  return inputs(from, name)[0]!;
}
export function inputs(from: Record<string, Input>, name: string): number[] {
  const found = from[name];
  if (!found) throw new Error(`limits.json has no "${name}".`);
  return [found.value].flat();
}

// ---------------------------------------------------------------------------------------------
// The sums
// ---------------------------------------------------------------------------------------------

/** The formula of 6.6 counts a month as 30 days. */
const DAYS = 30;

/** What is left of a price after the payment fee. The GST the customer pays goes to the government. */
export interface Received {
  price: number;
  gst: number;
  paid: number;
  fee: number;
  fee_gst: number;
  reaches_you: number;
}
export function received({ inputs: i }: LimitsFile, price: number, renews: boolean): Received {
  const gst = (price * input(i, "gst_percent")) / 100;
  const paid = price + gst;
  const fee = (paid * (input(i, "payment_fee_percent") + (renews ? input(i, "card_renewal_percent") : 0))) / 100;
  const fee_gst = (fee * input(i, "gst_percent")) / 100;
  return { price, gst, paid, fee, fee_gst, reaches_you: price - fee - fee_gst };
}

/** The profit rule: at most half of what reaches the owner in a month, from the yearly price. */
export function budget(file: LimitsFile, plan: Plan): number {
  const year = received(file, input(file.inputs, `${plan}_year`), true);
  return ((year.reaches_you / 12) * input(file.inputs, "budget_percent")) / 100;
}

export function jobUsd(job: Job, prices: PriceTable): number {
  const usage: ProviderUsage = {
    model: job.model,
    input: { text: job.new_tokens, cached_text: job.repeated_tokens, audio: 0, cached_audio: 0, image: 0 },
    output: { text: job.written_tokens, audio: 0 },
  };
  return costUsd(usage, prices) + job.search_usd;
}
const withCreditFee = (file: LimitsFile, money: number): number => money * (1 + input(file.inputs, "credit_fee_percent") / 100);

/** Rupees for one piece of work. All of them are bought through OpenRouter. */
export function jobInr(file: LimitsFile, prices: PriceTable, name: string): number {
  const job = file.jobs[name];
  if (!job) throw new Error(`limits.json has no job "${name}".`);
  return toInr(withCreditFee(file, jobUsd(job, prices)), prices);
}

type Plan = "standard" | "premium";

/** A month of full use without voice. Premium's complex tasks are not in it, because they come last (rule 2). */
export function exceptVoice(
  file: LimitsFile, prices: PriceTable, plan: Plan, typedADay: number,
): Record<"tasks" | "chat" | "searches" | "server" | "together" | "left", number> {
  const { inputs: i } = file;
  const month = (perDay: number, job: string): number => perDay * DAYS * jobInr(file, prices, job);
  const tasks = plan === "standard" ? month(input(i, "standard_tasks"), "task") : 0;
  const chat = month(typedADay, "message");
  const searches = month(input(i, `${plan}_searches`), "search");
  const server = input(i, "server_month") / Math.max(1, input(i, "users"));
  const together = tasks + chat + searches + server;
  // Below zero, no voice model can meet the rule.
  return { tasks, chat, searches, server, together, left: budget(file, plan) - together };
}

export interface PlanLimits {
  standard: {
    steps: { minutes: number; voice: number; fits: boolean }[];
    /** Null when even the lowest step costs too much. */
    minutes: number | null;
  };
  premium: {
    minutes: number;
    voice: number;
    fits: boolean;
    hard: number;
    tasks: number;
    left_over: number;
    /** Hard tasks a month that fit if Premium also keeps Standard's complex tasks a day. Null if not even those fit. */
    hard_beside_standard_tasks: number | null;
  };
  top_up: { minutes: number; reaches_you: number; voice: number };
  /** Null while Standard has no number to take half of. */
  trial: { minutes: number; voice: number } | null;
}

/** The choosing rules 1 to 4 of 6.6, for one cost of a voice minute and one cap on typed messages. */
export function planLimits(file: LimitsFile, prices: PriceTable, voiceInr: number, typedADay: number): PlanLimits {
  const { inputs: i } = file;
  const hard = jobInr(file, prices, "hard");
  const taskADay = DAYS * jobInr(file, prices, "task");

  // Rule 1: the first step that fits. Never below the last one.
  const { left } = exceptVoice(file, prices, "standard", typedADay);
  const steps = inputs(i, "standard_minutes").map((minutes) => {
    const voice = minutes * DAYS * voiceInr;
    return { minutes, voice, fits: voice <= left };
  });
  const minutes = steps.find((s) => s.fits)?.minutes ?? null;

  // Rule 2: double the voice minutes, then hard tasks, then complex tasks with what is left. When
  // Standard has no number, the lowest step shows whether Premium could stand by itself.
  const premiumMinutes = input(i, "premium_times") * (minutes ?? steps.at(-1)!.minutes);
  const premiumVoice = premiumMinutes * DAYS * voiceInr;
  const afterVoice = exceptVoice(file, prices, "premium", typedADay).left - premiumVoice;
  const howMany = (money: number, each: number, most: number): number => Math.max(0, Math.min(most, Math.floor(money / each)));
  const hardTasks = howMany(afterVoice, hard, input(i, "premium_hard"));
  const afterHard = afterVoice - hardTasks * hard;
  const tasks = howMany(afterHard, taskADay, input(i, "premium_tasks"));
  const besideTasks = afterVoice - input(i, "standard_tasks") * taskADay;

  // Rule 3. A top-up is paid once, so nothing renews.
  const [large, small] = inputs(i, "top_up_minutes") as [number, number];
  const topUp = voiceInr <= input(i, "top_up_most") ? large : small;

  // Rule 4.
  const trial = minutes === null ? null : (minutes * input(i, "trial_percent")) / 100;

  return {
    standard: { steps, minutes },
    premium: {
      minutes: premiumMinutes,
      voice: premiumVoice,
      fits: afterVoice >= 0,
      hard: hardTasks,
      tasks,
      left_over: afterHard - tasks * taskADay,
      hard_beside_standard_tasks: besideTasks < 0 ? null : howMany(besideTasks, hard, input(i, "premium_hard")),
    },
    top_up: { minutes: topUp, reaches_you: received(file, input(i, "top_up_price"), false).reaches_you, voice: topUp * voiceInr },
    trial: trial === null ? null : { minutes: trial, voice: trial * input(i, "trial_days") * voiceInr },
  };
}

// ---------------------------------------------------------------------------------------------
// The tables
// ---------------------------------------------------------------------------------------------

/** One cost of a voice minute to work out limits for. */
export interface VoiceCost {
  who: string;
  session: string;
  /** Null when it has not been measured. */
  inr: number | null;
}

export const SESSIONS = { commands: "ten short commands", chat: "5-minute chat", long: "20-minute session" } as const;

/** With the fee for buying credit, where the voice is bought through OpenRouter. */
export function voiceCost(file: LimitsFile, candidate: Candidate, session: string, inr: number | null): VoiceCost {
  const fee = inr !== null && candidate.needs.includes("OPENROUTER_API_KEY");
  return { who: candidate.letter, session, inr: fee ? withCreditFee(file, inr) : inr };
}

/** The measured costs of each candidate. */
export function voiceCosts(file: LimitsFile, candidates: Candidate[], summaries: CandidateSummary[]): VoiceCost[] {
  return candidates.flatMap((candidate) => {
    const cost = summaries.find((s) => s.candidate === candidate.id)?.cost;
    return (["commands", "chat", "long"] as const).map((session) => voiceCost(file, candidate, SESSIONS[session], cost?.[session] ?? null));
  });
}

/** A Markdown table with even columns, so that it reads well in a terminal too. */
export function table(head: string[], rows: string[][]): string {
  const widths = head.map((title, i) => Math.max(3, title.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: string[]): string => `| ${cells.map((cell, i) => cell.padEnd(widths[i]!)).join(" | ")} |`;
  return [line(head), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)].join("\n");
}

const count = (n: number): string => n.toLocaleString("en-IN");
export const inr = (amount: number, digits = 2): string =>
  `${amount < 0 ? "-" : ""}₹${Math.abs(amount).toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

/** Everything as Markdown, for the terminal and for the report. */
export function limitsTables(file: LimitsFile, prices: PriceTable, costs: VoiceCost[]): string {
  const { inputs: i, jobs } = file;
  const caps = inputs(i, "typed_messages");
  return [
    "### What reaches you",
    reachesYou(file),
    "The last line is the profit rule: the most that a customer who uses everything may cost in a month. "
      + "The same amount is the monthly cost ceiling for each customer (rule 5, and 12.7).",
    "### What each thing costs",
    unitCosts(file, prices),
    `Dollars become rupees at ${inr(prices.usd_inr.rate)} (${prices.usd_inr.date}), plus OpenRouter's ${input(i, "credit_fee_percent")}% for buying credit. `
      + "Token prices are those of prices.json, with Google's new prices from 1 January 2027.",
    "### Everything except voice, in a month of full use",
    exceptVoiceTable(file, prices, caps),
    "### The most a voice minute may cost for Standard",
    `The plan has ${input(i, "standard_tasks")} complex tasks a day. The lines with fewer show what giving some up would free for voice. `
      + "Cases with nothing left for voice are not shown.",
    breakEven(file, prices, caps),
    ...caps.flatMap((cap) => [
      `### The limits with ${cap} typed messages a day`,
      standardTable(file, prices, costs, cap),
      premiumTable(file, prices, costs, cap),
    ]),
    "### Top-up",
    topUpTable(file, prices, costs),
    "### Where the numbers come from",
    [
      ...Object.values(i).map((x) => `- ${x.what}: **${[x.value].flat().map(count).join(", ")}** (${x.how}). ${x.source}`),
      ...Object.values(jobs).map((job) => {
        const tokens = `${count(job.new_tokens)} new tokens, ${count(job.repeated_tokens)} repeated, ${count(job.written_tokens)} written`;
        return `- ${job.what}: **${tokens}**, with ${job.model} (${job.how}). ${job.source}`;
      }),
    ].join("\n"),
    "Not in these sums, and worth asking the chartered accountant: GST on services bought from abroad, GST on the payment fee "
      + "that can be claimed back, the bank's charge for paying in dollars, and income tax.",
  ].join("\n\n");
}

function reachesYou(file: LimitsFile): string {
  const { inputs: i } = file;
  const plans = (["standard", "premium"] as const).map((plan) => ({
    year: received(file, input(i, `${plan}_year`), true),
    budget: budget(file, plan),
  }));
  const row = (name: string, amount: (plan: (typeof plans)[number]) => number): string[] => [name, ...plans.map((plan) => inr(amount(plan)))];
  const gst = input(i, "gst_percent");
  return table(["", "Standard", "Premium"], [
    row("Price for a year", (p) => p.year.price),
    row(`GST, ${gst}%`, (p) => p.year.gst),
    row("The customer pays", (p) => p.year.paid),
    row(`Payment fee, ${input(i, "payment_fee_percent")}% + ${input(i, "card_renewal_percent")}% of what the customer pays`, (p) => -p.year.fee),
    row(`GST on the fee, ${gst}%`, (p) => -p.year.fee_gst),
    row("Reaches you in a year (price less fee and its GST)", (p) => p.year.reaches_you),
    row("Reaches you in a month (divided by 12)", (p) => p.year.reaches_you / 12),
    row(`Budget for a month of full use (${input(i, "budget_percent")}%)`, (p) => p.budget),
  ]);
}

function unitCosts(file: LimitsFile, prices: PriceTable): string {
  const rows = Object.entries(file.jobs).map(([name, job]) => {
    // First, because it names a price that is missing.
    const usd = jobUsd(job, prices);
    const price = prices.models[job.model]!;
    const parts =[[job.new_tokens, price.input_text], [job.repeated_tokens, price.cached_text], [job.written_tokens, price.output_text]]
      .filter(([tokens]) => tokens! > 0)
      .map(([tokens, rate]) => `${count(tokens!)} x $${rate}`);
    const working = `(${parts.join(" + ")}) / ${count(1_000_000)}${job.search_usd > 0 ? ` + $${job.search_usd} for the search` : ""}`;
    const each = jobInr(file, prices, name);
    const more = name === "hard" ? `${inr(each)} (one a month)` : inr(each * DAYS);
    return [job.what, working, `$${usd.toFixed(5)}`, inr(each, each < 0.1 ? 4 : 2), more];
  });
  return table(["", "Working", "Dollars", "Rupees", "One more a day, for a month"], rows);
}

function exceptVoiceTable(file: LimitsFile, prices: PriceTable, caps: number[]): string {
  const { inputs: i } = file;
  const columns = (["standard", "premium"] as const).flatMap((plan) => caps.map((cap) => ({ plan, cap, sums: exceptVoice(file, prices, plan, cap) })));
  const row = (name: string, cell: (column: (typeof columns)[number]) => string): string[] => [name, ...columns.map(cell)];
  return table(["", ...columns.map(({ plan, cap }) => `${plan === "standard" ? "Standard" : "Premium"}, ${cap} typed`)], [
    row(`Complex tasks (Standard ${input(i, "standard_tasks")} a day; Premium's come last)`, ({ plan, sums }) => (plan === "standard" ? inr(sums.tasks) : "later")),
    row("Typed chat", ({ sums }) => inr(sums.chat)),
    row(`Live answers (${input(i, "standard_searches")} and ${input(i, "premium_searches")} a day)`, ({ sums }) => inr(sums.searches)),
    row("Share of the server", ({ sums }) => inr(sums.server)),
    row("Together", ({ sums }) => inr(sums.together)),
    row("Budget", ({ plan }) => inr(budget(file, plan))),
    row("Left for voice (and Premium's tasks)", ({ sums }) => inr(sums.left)),
  ]);
}

/** Which cost of a voice minute would do. The plan as it stands comes first, then fewer complex tasks. */
function breakEven(file: LimitsFile, prices: PriceTable, caps: number[]): string {
  const steps = inputs(file.inputs, "standard_minutes");
  const planned = input(file.inputs, "standard_tasks");
  const taskADay = jobInr(file, prices, "task") * DAYS;
  const rows = caps.flatMap((cap) => {
    const { left } = exceptVoice(file, prices, "standard", cap);
    return Array.from({ length: Math.floor(planned) + 1 }, (_, fewer) => ({ cap, tasks: planned - fewer, left: left + fewer * taskADay }));
  }).filter((row) => row.left > 0);
  if (rows.length === 0) return "Nothing is left for voice, even without any complex tasks.";
  return table(["Typed messages a day", "Complex tasks a day", "Left for voice", ...steps.map((minutes) => `${minutes} minutes a day`)],
    // Rounded down, so that the cost shown here really is allowed.
    rows.map(({ cap, tasks, left }) => [String(cap), String(tasks), inr(left), ...steps.map((minutes) => inr(Math.floor((100 * left) / (minutes * DAYS)) / 100))]));
}

const CANNOT = "cannot meet the rule";

function standardTable(file: LimitsFile, prices: PriceTable, costs: VoiceCost[], cap: number): string {
  const steps = inputs(file.inputs, "standard_minutes");
  const { left } = exceptVoice(file, prices, "standard", cap);
  if (left <= 0) {
    return [
      `**Standard ${CANNOT} with any voice model.** Everything except voice already costs ${inr(-left)} more than its budget.`,
      "Something else has to go down first: complex tasks, typed messages or live answers.",
      "Trial minutes are half of Standard's, so they have no number yet either.",
    ].join(" ");
  }
  const rows = costs.map(({ who, session, inr: cost }) => {
    if (cost === null) return [who, session, "not measured", ...steps.map(() => "-"), "not measured", "not measured"];
    const { standard, trial } = planLimits(file, prices, cost, cap);
    return [
      who, session, inr(cost), ...standard.steps.map((s) => `${inr(s.voice)} ${s.fits ? "fits" : "too much"}`),
      standard.minutes === null ? CANNOT : `${standard.minutes} minutes a day`,
      trial ? `${trial.minutes} minutes a day, ${inr(trial.voice)} of voice` : "-",
    ];
  });
  const about = [
    `**Standard.** Voice for a month at each step, against the ${inr(left)} that is left for it. The first step that fits is the limit (rule 1).`,
    `Where even ${steps.at(-1)} minutes a day cost too much, going lower is your decision.`,
  ].join(" ");
  const head = ["", "Measured in", "A voice minute", ...steps.map((s) => `${s} a day`), "Standard gets", `Trial gets, for ${input(file.inputs, "trial_days")} days`];
  return `${about}\n\n${table(head, rows)}`;
}

function premiumTable(file: LimitsFile, prices: PriceTable, costs: VoiceCost[], cap: number): string {
  const { inputs: i } = file;
  const beside = input(i, "standard_tasks");
  const rows = costs.map(({ who, session, inr: cost }) => {
    if (cost === null) return [who, session, "not measured", "-", "-", "-", "-", "-"];
    const { standard, premium: p } = planLimits(file, prices, cost, cap);
    const minutes = `${p.minutes} a day${standard.minutes === null ? " (double the lowest step)" : ""}`;
    const voice = `${p.minutes} x ${DAYS} x ${inr(cost)} = ${inr(p.voice)}`;
    if (!p.fits) return [who, session, minutes, voice, CANNOT, "-", "-", "-"];
    return [
      who, session, minutes, voice, `${p.hard} a month`, `${p.tasks} a day`, inr(p.left_over),
      p.hard_beside_standard_tasks === null ? "not even those" : `${p.hard_beside_standard_tasks} a month`,
    ];
  });
  const about = [
    `**Premium.** ${inr(exceptVoice(file, prices, "premium", cap).left)} is left for voice and tasks. Voice comes first,`,
    `then hard tasks up to ${input(i, "premium_hard")} a month at ${inr(jobInr(file, prices, "hard"))} each,`,
    `then complex tasks up to ${input(i, "premium_tasks")} a day at ${inr(jobInr(file, prices, "task"))} each (rule 2).`,
    `The last column shows how many hard tasks fit if Premium is also to have the ${beside} complex tasks a day that Standard has.`,
  ].join(" ");
  const head = ["", "Measured in", "Voice minutes", "Voice for a month", "Hard tasks", "Complex tasks", "Left over", `Hard tasks beside ${beside} complex a day`];
  return `${about}\n\n${table(head, rows)}`;
}

function topUpTable(file: LimitsFile, prices: PriceTable, costs: VoiceCost[]): string {
  const { inputs: i } = file;
  const price = input(i, "top_up_price");
  const rows = costs.map(({ who, session, inr: cost }) => {
    if (cost === null) return [who, session, "not measured", "-", "-", "-"];
    // The cap on typed messages does not matter here.
    const { top_up: t } = planLimits(file, prices, cost, 0);
    const left = t.reaches_you - t.voice;
    return [who, session, `${t.minutes} minutes`, inr(t.reaches_you), inr(t.voice), left < 0 ? `${inr(left)}, a loss` : inr(left)];
  });
  const [large, small] = inputs(i, "top_up_minutes");
  const about = [
    `${large} minutes for ${inr(price, 0)} when a voice minute costs ${inr(input(i, "top_up_most"))} or less, otherwise ${small} (rule 3).`,
    "The rules have no smaller size, so what to do about a loss is your decision.",
  ].join(" ");
  return `${about}\n\n${table(["", "Measured in", "Top-up", "Reaches you", "The minutes cost", "Left"], rows)}`;
}
