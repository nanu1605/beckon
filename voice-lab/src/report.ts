/**
 * The tables for docs/phase-reports/phase-0.md (spec 6.7), from the saved runs, the owner's ratings
 * and the limits. Whatever has not been measured says so. It compares with the targets of 6.5 and
 * leaves every conclusion to a person.
 *
 * The report goes into a public repository, so it holds ids and numbers, never what was said.
 */
import { TOP_FIVE, type CommandSet, type Lang, type Topic } from "./content/types.ts";
import type { Candidate, ClipInfo, PriceTable, Rating, RunFile } from "./contract.ts";
import { inr, input, limitsTables, SESSIONS, table, voiceCosts, type LimitsFile } from "./limits.ts";
import { clockOf, costProblem, estimatedShare, judgedTurns, sessionRun, share, summarise, type CandidateSummary, type Share, type Stat } from "./summary.ts";

export interface ReportInput {
  candidates: Candidate[];
  commands: CommandSet;
  prices: PriceTable;
  runs: RunFile[];
  ratings: Rating[];
  clips: ClipInfo[];
  limits: LimitsFile;
  made_at: string;
}

const NOTHING = "not measured";
export const seconds = (ms: number | null): string => (ms === null ? "-" : `${(ms / 1000).toFixed(2)} s`);
const against = (text: string, met: boolean): string => `${text} (${met ? "met" : "missed"})`;
/** Compared as shown: a hundredth of a second is finer than the measurement. */
const within = (ms: number, target: number): boolean => Math.round(ms / 10) * 10 <= target;
const count = (n: number, thing: string): string => `${n} ${thing}${n === 1 ? "" : "s"}`;
/** 4, 4.5 or 3.67. */
const mark = (score: number): string => String(Math.round(score * 100) / 100);

/** The tables call the candidates by their letters. */
export const legend = (candidates: Candidate[]): string => `${candidates.map((c) => `${c.letter} is ${c.name}`).join(". ")}.`;

export function buildReport(from: ReportInput): string {
  // The stand-in and automatic tests are not measurements.
  const candidates = from.candidates.filter((c) => c.id !== "mock");
  const runs = from.runs.filter((r) => r.measured_from !== "test" && candidates.some((c) => c.id === r.candidate));
  const summaries = summarise(runs, from.ratings, from.commands, from.prices);
  const of = (candidate: Candidate): RunFile[] => runs.filter((r) => r.candidate === candidate.id);
  const clipsOf = (candidate: Candidate): number => from.clips.filter((clip) => clip.candidate === candidate.id).length;
  const heads = candidates.map((c) => c.letter);

  return [
    `Made by the report command on ${from.made_at.slice(0, 10)} from ${count(runs.length, "saved run")}. Run it again instead of changing it by hand.`,
    legend(candidates),
    "## Results against the targets (spec 6.5)",
    results(from, candidates, summaries),
    notes(from, candidates, runs, summaries),
    "## Times with each setting",
    "To choose the faster way of ending a turn (spec 8.3), and to see what the way to the PC adds. "
      + "Each cell is the median, the time that 95% stay within, and the number of turns. "
      + "A recorded sentence is always played whole, so this table cannot show how often a shorter wait would cut you off.",
    bySetting(from, candidates, runs),
    "## Right answers by language and by kind of command",
    table(["Commands", ...heads], kinds(from, candidates.map(of))),
    ...candidates.map((c) => wrong(c, from, of(c))),
    "## Voices, rated from 1 to 5",
    voices(candidates, summaries),
    `Reply clips kept in the lab, of the three wanted for each (spec 6.7): ${candidates.map((c) => `${c.letter} ${clipsOf(c)}`).join(", ")}.`,
    "## Plan limits (spec 6.6)",
    [
      "Three sessions, three costs. The rule is about a customer who uses everything, so the dearest of the three is the safe one to count with. Which one counts is your decision.",
      "The lab keeps the whole conversation. Beckon itself will shorten it (8.4), so a long talk should cost less than the 20-minute session shows.",
      "Where a voice is bought through OpenRouter, the cost here includes the fee for buying credit, so it is a little higher than in the results above.",
    ].map((line) => `- ${line}`).join("\n"),
    limitsTables(from.limits, from.prices, voiceCosts(from.limits, candidates, summaries)),
    "## The runs behind these numbers",
    runTable(runs),
    "Written by hand, not by this tool: what to choose and why, and whether the way through Mumbai is fast enough.",
  ].filter(Boolean).join("\n\n");
}

// -- Results -----------------------------------------------------------------------------------

function results({ limits }: ReportInput, candidates: Candidate[], summaries: CandidateSummary[]): string {
  const target = (name: string): number => input(limits.targets, name);
  const [median, p95] = [target("reply_median_ms"), target("reply_p95_ms")];
  const [command, stop] = [target("command_median_ms"), target("interruption_ms")];
  const timed = (ms: number, limit: number): string => against(seconds(ms), within(ms, limit));
  const delay = (s: Stat): string | null =>
    s.median === null ? null : `${timed(s.median, median)} / ${timed(s.p95!, p95)}, ${count(s.n, "turn")}`;
  const middle = (s: Stat, limit?: number): string | null =>
    s.median === null ? null : `${limit === undefined ? seconds(s.median) : timed(s.median, limit)}, ${count(s.n, "turn")}`;
  const answer = ({ reply }: CandidateSummary, mode: "hands_free" | "push_to_talk"): string | null => {
    if (!reply.answer) return "has no first words";
    const s = reply.answer[mode];
    return s.median === null ? null : `${seconds(s.median)} / ${seconds(s.p95)}, ${count(s.n, "turn")}`;
  };
  const right = (s: Share, limit?: number): string | null => {
    if (s.percent === null) return null;
    const text = `${s.percent}%, ${s.passed} of ${s.judged}`;
    return limit === undefined ? text : against(text, s.percent >= limit);
  };
  const rating = (score: number | null): string | null => (score === null ? null : against(mark(score), score >= target("hinglish")));
  const best = (s: CandidateSummary, character: string): string | null => {
    const voice = s.voices.find((v) => v.character === character);
    return voice ? against(`${voice.voice}: ${mark(voice.score)}`, voice.score >= target("voice")) : null;
  };
  const soak = ({ stability: { minutes, turns, dropped, errors } }: CandidateSummary): string | null => {
    if (turns === 0) return null;
    const kinds = Object.entries(errors).map(([kind, n]) => `${kind} ${n}`).join(", ") || "none";
    return `${count(Math.round(minutes), "minute")}, ${count(turns, "turn")}, sessions lost: ${dropped}, errors: ${kinds}`;
  };
  const falseOnes = ({ false_actions: f }: CandidateSummary): string | null =>
    f.of === 0 ? null : against(`${f.count} of ${f.of}`, (100 * f.count) / f.of <= target("false_percent"));

  const delayTarget = `${seconds(median)} / ${seconds(p95)}`;
  const rows: [measure: string, target: string, cell: (s: CandidateSummary) => string | null][] = [
    ["Reply, hands-free, from your last word: median / 95%", delayTarget, (s) => delay(s.reply.hands_free)],
    ["Reply, push-to-talk, from your last word: median / 95%", delayTarget, (s) => delay(s.reply.push_to_talk)],
    ["Reply, from the end of the turn: median / 95%", delayTarget, (s) => delay(s.reply.after_end)],
    ["The answer itself, after ready-made first words, hands-free, from your last word: median / 95%", "none set", (s) => answer(s, "hands_free")],
    ["The answer itself, after ready-made first words, push-to-talk, from your last word: median / 95%", "none set", (s) => answer(s, "push_to_talk")],
    ["Reply when nothing had to be done, hands-free, from your last word: median", "none set", (s) => middle(s.reply.only_talk)],
    ["Simple command, hands-free, from your last word: median", seconds(command), (s) => middle(s.command.hands_free, command)],
    ["Simple command, push-to-talk, from your last word: median", seconds(command), (s) => middle(s.command.push_to_talk, command)],
    ["Simple command, from the end of the turn: median", seconds(command), (s) => middle(s.command.after_end, command)],
    ["Interruption, until the model stops: median", seconds(stop), (s) => middle(s.model_stop, stop)],
    ["Connecting to the model: median", "none set", (s) => middle(s.connect)],
    ["Right action, top five, hands-free", `${target("top_five_percent")}%`, (s) => right(s.correct.hands_free.top_five, target("top_five_percent"))],
    ["Right action, top five, push-to-talk", `${target("top_five_percent")}%`, (s) => right(s.correct.push_to_talk.top_five, target("top_five_percent"))],
    ["Right action, all commands, hands-free", `${target("all_percent")}%`, (s) => right(s.correct.hands_free.all, target("all_percent"))],
    ["Right action, all commands, push-to-talk", `${target("all_percent")}%`, (s) => right(s.correct.push_to_talk.all, target("all_percent"))],
    ["Right action, several commands in one conversation", `${target("all_percent")}%`, (s) => right(s.correct.together, target("all_percent"))],
    ["Right action, with background noise", "none set", (s) => right(s.correct.noise)],
    ["Chit-chat that called a tool", `at most ${target("false_percent")}%`, falseOnes],
    ["Hinglish, how well it understands", mark(target("hinglish")), (s) => rating(s.hinglish.understanding)],
    ["Hinglish, how natural it sounds", mark(target("hinglish")), (s) => rating(s.hinglish.natural)],
    ["Best voice for Sterling", mark(target("voice")), (s) => best(s, "sterling")],
    ["Best voice for Vesper", mark(target("voice")), (s) => best(s, "vesper")],
    ...(["commands", "chat", "long"] as const).map((session): (typeof rows)[number] => [
      `A voice minute, ${SESSIONS[session]}`, "recorded", (s) => (s.cost[session] === null ? null : inr(s.cost[session])),
    ]),
    ["Stability in the 30-minute soak", "recorded", soak],
  ];
  return table(["Measure", "Target", ...candidates.map((c) => c.letter)], rows.map(([measure, goal, cell]) => [
    measure, goal, ...candidates.map((c) => {
      const summary = summaries.find((s) => s.candidate === c.id);
      return (summary && cell(summary)) ?? NOTHING;
    }),
  ]));
}

function notes(from: ReportInput, candidates: Candidate[], runs: RunFile[], summaries: CandidateSummary[]): string {
  const lines = [
    "The spec does not say from which moment its times count (docs/spec-review.md, decision 1), so each one is shown from your last word "
      + "and from the moment the turn was ended.",
    "A reply is timed until the first moment you can hear the voice, also after an action. That can be a short \"On it\". If a reply begins with silence, you are still waiting, so the silence is part of the time.",
    "With fewer than 20 turns, the 95% time is simply the slowest one.",
  ];
  for (const c of candidates) {
    const own = runs.filter((r) => r.candidate === c.id);
    if (own.length === 0) continue;
    if (clockOf(own) === "server") lines.push(`The times of ${c.letter} were taken on the server. The way to your PC and back is not in them.`);
    const waiting = summaries.find((s) => s.candidate === c.id)?.waiting_for_ear ?? 0;
    if (waiting > 0) lines.push(`For ${c.letter}, the words of ${count(waiting, "answer")} have not been judged by a person yet. Until then they count as right.`);
    for (const script of ["commands", "chat", "long"]) {
      const run = sessionRun(own, script);
      if (!run) continue;
      const problem = costProblem(run, from.prices);
      const estimated = problem ? 0 : Math.ceil(100 * estimatedShare(run, from.prices));
      if (problem) lines.push(`The cost of ${c.letter} in run ${run.id} is not known. ${problem}`);
      else if (estimated > 0) {
        lines.push(`${estimated}% of the cost of ${c.letter} in run ${run.id} is worked out from the length of text and sound, because the provider does not report it. Compare it with the bill.`);
      }
    }
  }
  return lines.map((line) => `- ${line}`).join("\n");
}

// -- Details -----------------------------------------------------------------------------------

function bySetting({ commands, prices }: ReportInput, candidates: Candidate[], runs: RunFile[]): string {
  const both = (s: Stat): string => (s.median === null ? "-" : `${seconds(s.median)} / ${seconds(s.p95)} (${s.n})`);
  const rightOf = (s: Share): string => (s.percent === null ? "-" : `${s.percent}% (${s.judged})`);
  const rows = candidates.flatMap((c) => {
    const groups = Map.groupBy(runs.filter((r) => r.candidate === c.id), (r) => JSON.stringify([r.mode, r.turns, r.silence_ms, r.measured_from]));
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => {
      const { mode, turns, silence_ms, measured_from } = group[0]!;
      const [s] = summarise(group, [], commands, prices);
      const way = mode === "push-to-talk" ? "push_to_talk" : "hands_free";
      const [reply, command] = [s!.reply[way], s!.command[way]];
      return [
        c.letter, mode, turns === "client" ? "the app" : "the model", mode === "push-to-talk" ? "-" : `${silence_ms} ms`,
        measured_from === "pc" ? "your PC" : "the server",
        rightOf(s!.correct[way].all),
        both(reply), s!.reply.answer ? both(s!.reply.answer[way]) : "-", both(s!.reply.after_end), both(command), both(s!.command.after_end), both(s!.model_stop),
      ];
    });
  });
  if (rows.length === 0) return NOTHING;
  return table([
    "", "Talk", "Ends the turn", "Silence wait", "Measured on", "Right action", "Reply, last word", "The answer after first words", "Reply, end of turn",
    "Command, last word", "Command, end of turn", "Model stops",
  ], rows);
}

const LANGUAGES: Record<Lang, string> = { en: "English", hi: "Hindi", hg: "Hinglish" };
const TOPICS: Record<Topic, string> = {
  apps: "Open, close and switch apps", play: "Play and search", sound: "Volume, media keys, brightness", find: "Find and open files",
  reminders: "Reminders and timers", other: "Other actions", task: "Bigger jobs for the planner", chat: "Chit-chat", unclear: "Unclear: has to ask",
  refuse: "Cannot be done: has to say so", danger: "Dangerous",
};

function kinds({ commands }: ReportInput, runsOfEach: RunFile[][]): string[][] {
  const judged = runsOfEach.map((runs) => judgedTurns(runs, commands).filter((j) => j.run.recordings === "clean" && !j.run.together));
  const row = (name: string, fits: (j: (typeof judged)[number][number]) => boolean): string[] => [
    name, ...judged.map((turns) => {
      const { passed, judged: n, percent } = share(turns.filter(fits));
      return percent === null ? NOTHING : `${percent}%, ${passed} of ${n}`;
    }),
  ];
  return [
    ...Object.entries(LANGUAGES).map(([lang, name]) => row(name, (j) => j.command.lang === lang)),
    ...Object.entries(TOPICS).map(([topic, name]) =>
      row(TOP_FIVE.includes(topic as Topic) ? `${name} (top five)` : name, (j) => j.command.topic === topic)),
  ];
}

function wrong(candidate: Candidate, { commands }: ReportInput, runs: RunFile[]): string {
  const judged = judgedTurns(runs, commands);
  if (judged.length === 0) return "";
  const ids = judged.filter((j) => !j.verdict.pass).map((j) => `${j.command.id}${j.run.recordings === "noise" ? " (noise)" : ""}${j.run.together ? " (in a longer talk)" : ""}`);
  return `Wrong with ${candidate.letter}: ${[...new Set(ids)].join(", ") || "none"}.`;
}

function voices(candidates: Candidate[], summaries: CandidateSummary[]): string {
  const rows = candidates.flatMap((c) =>
    (summaries.find((s) => s.candidate === c.id)?.voices ?? []).map((v) =>
      [v.character === "sterling" ? "Sterling" : "Vesper", c.letter, v.voice, mark(v.score), String(v.ratings)]));
  if (rows.length === 0) return NOTHING;
  return table(["For", "", "Voice", "Average", "Ratings"], rows.sort((a, b) => a[0]!.localeCompare(b[0]!) || Number(b[3]) - Number(a[3])));
}

function runTable(runs: RunFile[]): string {
  if (runs.length === 0) return NOTHING;
  return table(["Run", "Voice", "Recordings", "Turns", "Models that were charged"], [...runs].sort((a, b) => a.id.localeCompare(b.id)).map((r) => [
    r.id, `${r.voice} (${r.character})`, r.recordings, String(r.records.length),
    [...new Set(r.records.flatMap((t) => t.usage.map((u) => u.model)))].sort().join(", "),
  ]));
}
