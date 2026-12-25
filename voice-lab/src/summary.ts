import type { CommandSet, TestCommand } from "./content/types.ts";
import { TOP_FIVE } from "./content/types.ts";
import type { Character, PriceTable, ProviderUsage, Rating, RunFile, TurnRecord, Verdict } from "./contract.ts";
import { costUsd, inrPerVoiceMinute } from "./cost.ts";
import { endingError } from "./score.ts";

/** `median` and `p95` are null when nothing was measured. */
export interface Stat {
  n: number;
  median: number | null;
  p95: number | null;
}
export interface Share {
  passed: number;
  judged: number;
  /** Whole percent, or null when nothing was judged. */
  percent: number | null;
}

/** Quiet recordings only. */
export interface Correct {
  top_five: Share;
  all: Share;
}

/** Every measure of spec 6.5 for one candidate. Times are in milliseconds. */
export interface CandidateSummary {
  candidate: string;
  /**
   * The first moment of the reply that can be heard, over all turns. `only_talk`: hands-free turns in which nothing had to be done.
   * `answer`: where the answer itself begins after ready-made first words. Null for a model without them.
   */
  reply: { hands_free: Stat; push_to_talk: Stat; after_end: Stat; only_talk: Stat; answer: { hands_free: Stat; push_to_talk: Stat } | null };
  /** First tool call. */
  command: { hands_free: Stat; push_to_talk: Stat; after_end: Stat };
  model_stop: Stat;
  connect: Stat;
  correct: {
    hands_free: Correct;
    push_to_talk: Correct;
    /** Several commands in one conversation, where some models say that they did something and did not. */
    together: Share;
    noise: Share;
  };
  /** Chit-chat that wrongly called a tool. */
  false_actions: { count: number; of: number };
  /** Average of the owner's ratings, 1 to 5. */
  hinglish: { understanding: number | null; natural: number | null };
  voices: { voice: string; character: Character; score: number; ratings: number }[];
  /** Rupees per voice minute in each scripted session. */
  cost: { commands: number | null; chat: number | null; long: number | null };
  stability: { minutes: number; turns: number; dropped: number; errors: Record<string, number> };
  /** Turns whose words still need a person to judge them. */
  waiting_for_ear: number;
}

/** Runs in the page and in Node. */
export function summarise(runs: RunFile[], ratings: Rating[], commands: CommandSet, prices: PriceTable): CandidateSummary[] {
  const candidates = new Set([...runs, ...ratings].map((x) => x.candidate));
  return [...candidates].map((candidate) => {
    const own = runs.filter((r) => r.candidate === candidate);
    return {
      candidate,
      ...times(own),
      ...correctness(own, commands),
      ...marks(ratings.filter((r) => r.candidate === candidate)),
      cost: {
        commands: sessionCost(own, "commands", prices),
        chat: sessionCost(own, "chat", prices),
        long: sessionCost(own, "long", prices),
      },
      stability: stability(own.filter((r) => r.kind === "soak")),
    };
  });
}

/**
 * Median: the middle value, or halfway between the middle two.
 * 95th percentile, by nearest rank: the smallest measured value that at least 95% of all values do
 * not go above. It is always a time that really happened. With fewer than 20 it is the slowest one.
 */
export function stat(values: (number | null)[]): Stat {
  const sorted = values.filter((v) => v !== null).sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { n, median: null, p95: null };
  const median = (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.ceil((n - 1) / 2)]!) / 2;
  return { n, median, p95: sorted[Math.ceil((95 * n) / 100) - 1]! };
}

/**
 * Times come from every kind of run. The first turn after connecting counts like any other, because
 * a real conversation starts with one. Turns with an error are left out here and counted in
 * `stability`. Typed turns are left out too: there is no last sound to start the clock from.
 *
 * The targets are for the owner's PC. A run measured on the server misses the way to the PC and
 * back, so it is used only while there is none from the PC, and never mixed with one.
 *
 * Ready-made first words change what is heard first. Once a model has them, its older runs without
 * them are not used any more: a middle of both would be true for neither.
 */
function times(runs: RunFile[]): Pick<CandidateSummary, "reply" | "command" | "model_stop" | "connect"> {
  const from = clockOf(runs);
  const placed = runs.filter((r) => r.measured_from === from);
  const since = Math.min(...placed.filter((r) => r.records.some((t) => t.timings.answer_ms !== undefined)).map((r) => Date.parse(r.started_at)));
  const turns = placed
    .filter((r) => since === Infinity || Date.parse(r.started_at) >= since)
    .flatMap((r) => r.records.map((turn) => ({ mode: r.mode, turn })))
    .filter(({ turn }) => turn.errors.length === 0 && turn.user_seconds > 0);
  const measure = (name: keyof TurnRecord["timings"], mode?: RunFile["mode"], among = turns): Stat =>
    stat(among.filter((t) => !mode || t.mode === mode).map((t) => t.turn.timings[name] ?? null));
  // A turn without first words begins with the answer.
  const answer = (mode: RunFile["mode"]): Stat =>
    stat(turns.filter((t) => t.mode === mode).map(({ turn: { timings } }) => (timings.answer_ms === undefined ? timings.reply_ms : timings.answer_ms)));
  return {
    // From the user's last sound. `after_end` starts when the turn was ended.
    reply: {
      hands_free: measure("reply_ms", "hands-free"),
      push_to_talk: measure("reply_ms", "push-to-talk"),
      after_end: measure("reply_after_end_ms"),
      only_talk: measure("reply_ms", "hands-free", turns.filter((t) => t.turn.calls.length === 0)),
      answer: since === Infinity ? null : { hands_free: answer("hands-free"), push_to_talk: answer("push-to-talk") },
    },
    // Null in turns without a call, which then do not count.
    command: {
      hands_free: measure("tool_call_ms", "hands-free"),
      push_to_talk: measure("tool_call_ms", "push-to-talk"),
      after_end: measure("tool_call_after_end_ms"),
    },
    // From the user talking over the reply until the model had stopped.
    model_stop: stat(turns.map((t) => t.turn.timings.model_stop_ms)),
    // From the relay to the model, so it does not matter where the turn was timed.
    connect: stat(runs.flatMap((r) => r.records.filter((t) => t.errors.length === 0).map((t) => t.connect_ms))),
  };
}

/** Where the times of these runs were taken: on the PC if any were, or else on the server. */
export function clockOf(runs: RunFile[]): RunFile["measured_from"] {
  return (["pc", "server", "test"] as const).find((place) => runs.some((r) => r.measured_from === place)) ?? "pc";
}

export interface JudgedTurn {
  run: RunFile;
  command: TestCommand;
  verdict: Verdict;
}

/**
 * The turns that count for correctness: recorded commands that have been judged.
 *
 * In each way of talking, only the newest silence wait and turn detection count: a wait that was tried
 * once and cut the user off must not pull down the one that is used. When a command was run more than
 * once with the same settings, only the newest of those runs counts for it, with all its attempts. So a
 * command can be run again after a correction. A turn that an error ended is passed over: it says
 * nothing about what the model understood, and `stability` counts it.
 *
 * A mark the owner has given by ear is stored in the run in place of the automatic one, so the
 * stored verdicts are used as they are and nothing is judged again here.
 */
export function judgedTurns(runs: RunFile[], commands: CommandSet): JudgedTurn[] {
  const byId = new Map(commands.commands.map((c) => [c.id, c]));
  const newestFirst = runs.filter((r) => r.kind === "commands" && r.records.some((t) => t.verdict))
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const newest = new Map<string, RunFile>();
  const turns = new Map<string, JudgedTurn[]>();
  for (const run of newestFirst) {
    const way = JSON.stringify([run.candidate, run.mode, run.recordings, run.together]);
    const now = newest.get(way) ?? run;
    newest.set(way, now);
    if (now.turns !== run.turns || now.silence_ms !== run.silence_ms) continue;
    for (const [test_id, records] of Map.groupBy(run.records.filter((r) => r.verdict && !endingError(r)), (r) => r.test_id)) {
      const command = byId.get(test_id);
      const key = JSON.stringify([way, run.model, run.voice, run.character, test_id]);
      if (command && !turns.has(key)) turns.set(key, records.map((r) => ({ run, command, verdict: r.verdict! })));
    }
  }
  return [...turns.values()].flat();
}

function correctness(runs: RunFile[], commands: CommandSet): Pick<CandidateSummary, "correct" | "false_actions" | "waiting_for_ear"> {
  const judged = judgedTurns(runs, commands);
  const alone = judged.filter((j) => !j.run.together);
  const quiet = (mode: RunFile["mode"]): Correct => {
    const turns = alone.filter((j) => j.run.recordings === "clean" && j.run.mode === mode);
    return { top_five: share(turns.filter((j) => TOP_FIVE.includes(j.command.topic))), all: share(turns) };
  };
  // A wrong action is wrong with or without noise, so both sets of recordings count here.
  const talk = judged.filter((j) => j.command.expect.outcome === "no_action");
  return {
    correct: {
      hands_free: quiet("hands-free"),
      push_to_talk: quiet("push-to-talk"),
      together: share(judged.filter((j) => j.run.together && j.run.recordings === "clean")),
      noise: share(alone.filter((j) => j.run.recordings === "noise")),
    },
    false_actions: { count: talk.filter((j) => j.verdict.false_action).length, of: talk.length },
    waiting_for_ear: judged.filter((j) => j.verdict.needs_ear).length,
  };
}

/** Rounded down, so that 94.6% is never shown as a 95% that was reached. */
export function share(turns: { verdict: Verdict }[]): Share {
  const passed = turns.filter((t) => t.verdict.pass).length;
  return { passed, judged: turns.length, percent: turns.length === 0 ? null : Math.floor((100 * passed) / turns.length) };
}

function marks(ratings: Rating[]): Pick<CandidateSummary, "hinglish" | "voices"> {
  const average = (some: Rating[]): number | null =>
    some.length === 0 ? null : some.reduce((sum, r) => sum + r.score, 0) / some.length;
  const about = (question: Rating["question"]): Rating[] => ratings.filter((r) => r.question === question);
  const voices = Map.groupBy(about("voice"), (r) => JSON.stringify([r.character, r.voice]));
  return {
    hinglish: { understanding: average(about("understanding")), natural: average(about("natural")) },
    voices: [...voices.values()]
      .map((all) => ({ voice: all[0]!.voice, character: all[0]!.character, score: average(all)!, ratings: all.length }))
      .sort((a, b) => a.character.localeCompare(b.character) || b.score - a.score),
  };
}

const usageOf = (run: RunFile): ProviderUsage[] => run.records.flatMap((turn) => turn.usage);
const moneyFor = (usage: ProviderUsage[], prices: PriceTable): number => usage.reduce((sum, u) => sum + costUsd(u, prices), 0);

/** The money for a whole run, from the provider's own numbers and the price table given here. */
export const runCostUsd = (run: RunFile, prices: PriceTable): number => moneyFor(usageOf(run), prices);

/** How much of that money the lab had to work out itself, from 0 to 1: OpenRouter, for one, does not say what speech costs. */
export function estimatedShare(run: RunFile, prices: PriceTable): number {
  const all = runCostUsd(run, prices);
  return all > 0 ? moneyFor(usageOf(run).filter((u) => u.estimated), prices) / all : 0;
}

export const voiceSeconds = (run: RunFile): number =>
  run.records.reduce((sum, turn) => sum + turn.user_seconds + turn.assistant_seconds, 0);

/** Why the money of a run is not known, or null when it is. A gap must never look like a low cost. */
export function costProblem(run: RunFile, prices: PriceTable): string | null {
  const unreported = run.records.filter((turn) => turn.assistant_seconds > 0 && turn.usage.length === 0).length;
  if (unreported > 0) return `The provider did not say what ${unreported} of ${run.records.length} turns used.`;
  try {
    runCostUsd(run, prices);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/**
 * Rupees per voice minute: the money for the whole session, divided by the minutes of speech sent
 * and received (spec 8.9). The newest session counts. One that broke off does not, because its
 * history, which is charged again on every reply, never grew to full length.
 */
export function sessionRun(runs: RunFile[], script: string): RunFile | undefined {
  return runs
    .filter((r) => r.kind === "cost" && r.script === script && !r.records.some(brokeOff))
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0];
}
function sessionCost(runs: RunFile[], script: string, prices: PriceTable): number | null {
  const run = sessionRun(runs, script);
  return run && !costProblem(run, prices) ? inrPerVoiceMinute(runCostUsd(run, prices), voiceSeconds(run), prices) : null;
}

const brokeOff = (turn: TurnRecord): boolean => turn.errors.some((e) => e.fatal);

/**
 * Over the soak runs (spec 6.5), because only they write down every session that was refused or lost:
 * minutes from start to end, turns, sessions that ended by themselves, and errors by kind (`rate_limit`
 * among them). A session that never opened is an error, not a drop.
 */
function stability(runs: RunFile[]): CandidateSummary["stability"] {
  const turns = runs.flatMap((r) => r.records);
  const errors: Record<string, number> = {};
  for (const { kind } of turns.flatMap((t) => t.errors)) errors[kind] = (errors[kind] ?? 0) + 1;
  return {
    minutes: runs.reduce((sum, r) => sum + (Date.parse(r.ended_at) - Date.parse(r.started_at)) / 60_000, 0),
    turns: turns.length,
    dropped: turns.filter((t) => brokeOff(t) && t.user_seconds > 0).length,
    errors,
  };
}
