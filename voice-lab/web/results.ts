/** The Results tab: every measure of spec 6.5 for every model, against its target, in plain words. */
import limits from "../limits.json" with { type: "json" };
import type { Character, ClipInfo, Rating, RunFile, RunInfo } from "../src/contract.ts";
import { type CandidateSummary, type JudgedTurn, judgedTurns, type Share, type Stat, summarise } from "../src/summary.ts";
import { api } from "./api.ts";
import { fill, h, plural, rupees, Status, type Child } from "./dom.ts";
import { earList } from "./ear.ts";
import { candidateName, CHARACTERS } from "./session-form.ts";
import type { Shell, Tab } from "./shell.ts";

/** `good` is null where the spec sets no target. */
interface Cell {
  value: string;
  good: boolean | null;
  detail?: string;
}
interface Measure {
  name: string;
  target: string;
  read: (summary: CandidateSummary) => Cell | null;
}

const goal = limits.targets;

const short = (ms: number): string => `${(ms / 1000).toFixed(2)} s`;
/** Compared as shown: a hundredth of a second is finer than the measurement. */
const within = (ms: number, most: number): boolean => Math.round(ms / 10) * 10 <= most;
const time = (stat: Stat, median: number | null, p95?: number): Cell | null =>
  stat.median === null ? null : {
    value: short(stat.median),
    good: median === null ? null : within(stat.median, median) && (p95 === undefined || within(stat.p95!, p95)),
    detail: `${p95 === undefined ? "" : `95 of 100 within ${short(stat.p95!)}, `}from ${plural(stat.n, "turn")}`,
  };
const share = ({ percent, passed, judged }: Share, least: number | null): Cell | null =>
  percent === null ? null : { value: `${percent}%`, good: least === null ? null : percent >= least, detail: `${passed} of ${judged}` };
const mark = (score: number | null, least: number): Cell | null => (score === null ? null : { value: `${score.toFixed(1)} of 5`, good: score >= least });
const cost = (inr: number | null): Cell | null => (inr === null ? null : { value: `${rupees(inr)} a minute`, good: null });
const bestVoice = (character: Character) => ({ voices }: CandidateSummary): Cell | null => {
  const best = voices.find((v) => v.character === character);
  return best ? { ...mark(best.score, goal.voice.value)!, detail: `${best.voice}, ${plural(best.ratings, "rating")}` } : null;
};

const reply = (stat: Stat): Cell | null => time(stat, goal.reply_median_ms.value, goal.reply_p95_ms.value);
const answer = ({ reply }: CandidateSummary, mode: "hands_free" | "push_to_talk"): Cell | null =>
  reply.answer ? time(reply.answer[mode], null) : { value: "Has no first words", good: null };
const command = (stat: Stat): Cell | null => time(stat, goal.command_median_ms.value);
const REPLY = `Half of them in ${short(goal.reply_median_ms.value)} or less, and 95 of 100 in ${short(goal.reply_p95_ms.value)} or less`;
const COMMAND = `Half of them in ${short(goal.command_median_ms.value)} or less`;
const TOP_FIVE = `${goal.top_five_percent.value}% or more`;
const ALL = `${goal.all_percent.value}% or more`;
const COMPARE = "No target, for comparison";
const COST = "No target, for the plan limits";
const MEASURES: Measure[] = [
  { name: "Reply, hands-free, from your last word", target: REPLY, read: (s) => reply(s.reply.hands_free) },
  { name: "Reply, push-to-talk, from your last word", target: REPLY, read: (s) => reply(s.reply.push_to_talk) },
  { name: "Reply, from the end of the turn", target: REPLY, read: (s) => reply(s.reply.after_end) },
  { name: "The answer itself, after ready-made first words, hands-free", target: COMPARE, read: (s) => answer(s, "hands_free") },
  { name: "The answer itself, after ready-made first words, push-to-talk", target: COMPARE, read: (s) => answer(s, "push_to_talk") },
  { name: "Reply when nothing had to be done, hands-free", target: COMPARE, read: (s) => time(s.reply.only_talk, null) },
  { name: "Command understood, hands-free, from your last word", target: COMMAND, read: (s) => command(s.command.hands_free) },
  { name: "Command understood, push-to-talk, from your last word", target: COMMAND, read: (s) => command(s.command.push_to_talk) },
  { name: "Command understood, from the end of the turn", target: COMMAND, read: (s) => command(s.command.after_end) },
  { name: "The model stops when you speak over it", target: `Half of them in ${short(goal.interruption_ms.value)} or less`, read: (s) => time(s.model_stop, goal.interruption_ms.value) },
  { name: "Connecting to the model", target: COMPARE, read: (s) => time(s.connect, null) },
  { name: "Right action, the five most used kinds, hands-free", target: TOP_FIVE, read: (s) => share(s.correct.hands_free.top_five, goal.top_five_percent.value) },
  { name: "Right action, the five most used kinds, push-to-talk", target: TOP_FIVE, read: (s) => share(s.correct.push_to_talk.top_five, goal.top_five_percent.value) },
  { name: "Right action, everything, hands-free", target: ALL, read: (s) => share(s.correct.hands_free.all, goal.all_percent.value) },
  { name: "Right action, everything, push-to-talk", target: ALL, read: (s) => share(s.correct.push_to_talk.all, goal.all_percent.value) },
  { name: "Right action, several commands in one conversation", target: ALL, read: (s) => share(s.correct.together, goal.all_percent.value) },
  { name: "Right action, with noise", target: COMPARE, read: (s) => share(s.correct.noise, null) },
  {
    name: "Did something when you only talked", target: `${goal.false_percent.value}% or less`,
    read: ({ false_actions: { count, of } }) => {
      const percent = (100 * count) / of;
      return of === 0 ? null : { value: `${percent.toFixed(0)}%`, good: percent <= goal.false_percent.value, detail: `${count} of ${of}` };
    },
  },
  { name: "Understood your Hinglish", target: `${goal.hinglish.value} of 5 or more`, read: (s) => mark(s.hinglish.understanding, goal.hinglish.value) },
  { name: "Sounded natural", target: `${goal.hinglish.value} of 5 or more`, read: (s) => mark(s.hinglish.natural, goal.hinglish.value) },
  { name: "Best voice for Sterling", target: `${goal.voice.value} of 5 or more`, read: bestVoice("sterling") },
  { name: "Best voice for Vesper", target: `${goal.voice.value} of 5 or more`, read: bestVoice("vesper") },
  { name: "Cost, ten short commands", target: COST, read: (s) => cost(s.cost.commands) },
  { name: "Cost, a five-minute chat", target: COST, read: (s) => cost(s.cost.chat) },
  { name: "Cost, a twenty-minute session", target: COST, read: (s) => cost(s.cost.long) },
  {
    name: "Broken connections and errors in the 30-minute run", target: COMPARE,
    read: ({ stability: { turns, minutes, dropped, errors } }) => {
      const kinds = Object.entries(errors).map(([kind, n]) => `${kind.replaceAll("_", " ")} ${n}`);
      return turns === 0 ? null : {
        value: `${dropped} dropped, ${plural(Object.values(errors).reduce((a, b) => a + b, 0), "error")}`, good: null,
        detail: `in ${plural(turns, "turn")} over ${plural(Math.round(minutes), "minute")}${kinds.length > 0 ? ` (${kinds.join(", ")})` : ""}`,
      };
    },
  },
];

const KINDS: Record<RunInfo["kind"], string> = { commands: "Test set", cost: "Cost session", soak: "Long session", talk: "Talk" };

export class ResultsTab implements Tab {
  readonly element: HTMLElement;
  readonly #shell: Shell;
  readonly #status = new Status();
  readonly #table = h("div");
  readonly #body = h("div");

  constructor(shell: Shell) {
    this.#shell = shell;
    this.element = h("div", { className: "results-tab" }, this.#status.element, this.#table, this.#body);
  }

  async show(): Promise<void> {
    this.#status.say("Adding up all saved runs.");
    try {
      const [infos, allRatings, clips] = await Promise.all([api.runs(), api.ratings(), api.clips()]);
      const allRuns = await Promise.all(infos.map(({ id }) => api.run(id)));
      // The stand-in only proves that the lab works. It is shown until there is a real voice to look at.
      const real = ({ candidate }: { candidate: string }): boolean => candidate !== "mock";
      const some = [...allRuns, ...allRatings].some(real);
      const [runs, ratings] = some ? [allRuns.filter(real), allRatings.filter(real)] : [allRuns, allRatings];
      this.#addUp(runs, ratings);
      const unjudged = judgedTurns(runs, this.#shell.setup.commands).filter((turn) => turn.verdict.needs_ear);
      fill(this.#body,
        unjudged.length > 0 && this.#ear(unjudged, runs, ratings),
        clips.length > 0 && this.#clips(clips),
        infos.length > 0 && this.#runs(infos),
        h("p", {}, h("a", { href: "/api/backup.zip", download: "" }, "Download everything the lab has stored"), " as one zip file: recordings, results, ratings and kept replies."));
    } catch (error) {
      this.#status.warn((error as Error).message);
    }
  }

  #addUp(runs: RunFile[], ratings: Rating[]): void {
    const { candidates, commands, prices } = this.#shell.setup;
    const order = candidates.map((c) => c.id);
    const summaries = summarise(runs, ratings, commands, prices).sort((a, b) => order.indexOf(a.candidate) - order.indexOf(b.candidate));
    const unjudged = summaries.reduce((n, s) => n + s.waiting_for_ear, 0);
    fill(this.#table, summaries.length > 0 && this.#summary(summaries));
    if (summaries.length === 0) this.#status.say("Nothing has been measured yet. Start with a talk, or run the test set.");
    else if (unjudged > 0) this.#status.warn(`${plural(unjudged, "reply still needs", "replies still need")} your yes or no, below the table. Until then ${unjudged === 1 ? "it counts" : "they count"} as right.`);
    else this.#status.say(`From ${plural(runs.length, "saved run")}.`);
  }

  /** Runs made without the owner, for example by the batch runner, are judged here afterwards. */
  #ear(turns: JudgedTurn[], runs: RunFile[], ratings: Rating[]): HTMLElement {
    const replies = turns.map(({ run, command, verdict }) => ({ run, command, record: run.records.find((r) => r.verdict === verdict)!, sound: [] }));
    return earList(replies, async (reply) => {
      this.#addUp(runs, ratings);
      try {
        await api.saveRun(replies.find((r) => r === reply)!.run);
      } catch (error) {
        this.#status.warn(`Your answer could not be saved. ${(error as Error).message}`);
      }
    });
  }

  #name(id: string): string {
    const candidate = this.#shell.setup.candidates.find((c) => c.id === id);
    return candidate ? candidateName(candidate) : id;
  }

  #summary(summaries: CandidateSummary[]): HTMLElement {
    return h("table", { className: "summary" }, h("caption", {}, "Every measure against its target"),
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "What was measured"), h("th", { scope: "col" }, "Target"),
        ...summaries.map((s) => h("th", { scope: "col" }, this.#name(s.candidate))))),
      h("tbody", {}, ...MEASURES.map(({ name, target, read }) => h("tr", {}, h("th", { scope: "row" }, name), h("td", { className: "quiet" }, target),
        ...summaries.map((s) => cell(read(s)))))));
  }

  #clips(clips: ClipInfo[]): HTMLElement {
    return h("section", {}, h("h2", {}, "Kept replies"),
      h("ul", { className: "clips" }, ...clips.map((clip) => h("li", {},
        h("span", {}, h("b", {}, `${CHARACTERS[clip.character]}, ${clip.voice}`), ` (${this.#name(clip.candidate)}): “${clip.said}”`),
        h("audio", { controls: true, preload: "none", src: `/api/clips/${encodeURIComponent(clip.id)}.wav`, "aria-label": `Reply by ${clip.voice}` })))));
  }

  #runs(infos: RunInfo[]): HTMLElement {
    const when = (at: string): string => new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
    return h("details", {}, h("summary", {}, `Saved runs (${infos.length})`),
      h("table", {}, h("thead", {}, h("tr", {}, ...["When", "What", "Voice model", "Voice", "Turns", "Right"].map((title) => h("th", { scope: "col" }, title)))),
        h("tbody", {}, ...infos.map((run) => h("tr", {},
          h("td", {}, when(run.started_at)), h("td", {}, KINDS[run.kind]), h("td", {}, this.#name(run.candidate)), h("td", {}, run.voice),
          h("td", {}, String(run.turns_done)), h("td", {}, run.judged > 0 ? `${run.passed} of ${run.judged}` : "–"))))));
  }
}

function cell(result: Cell | null): HTMLElement {
  if (!result) return h("td", { className: "quiet" }, "Not measured yet");
  const verdict: Child = result.good !== null && h("span", { className: result.good ? "good" : "problem" }, result.good ? "Meets the target" : "Misses the target");
  return h("td", {}, h("b", {}, result.value), verdict, result.detail && h("small", {}, result.detail));
}
