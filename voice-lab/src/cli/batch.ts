/** Plays the recorded commands through one voice model and judges what it does (spec 6.2 and 6.4). */
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { RecordingInfo, SetupReply, TurnRecord } from "../contract.ts";
import type { TestCommand } from "../content/types.ts";
import { table } from "../limits.ts";
import { seconds } from "../report.ts";
import { endingError, scoreTurn } from "../score.ts";
import { summarise, type Stat } from "../summary.ts";
import { Lab, Problem, type Io } from "./lab.ts";
import { addTurn, failedTurn, isHopeless, money, newRun, NotOpened, oneOf, readChoice, Talk, TALK_OPTIONS, TALK_USAGE, turnLine, wholeNumber } from "./talk.ts";

export const BATCH_USAGE = `batch: play the recorded commands through one voice model, judge the answers and save the result.

${TALK_USAGE}
  --set <name>         which recordings: clean, or noise. Without it: clean
  --only <ids>         only these commands, with commas between them. Without it: all that are recorded
  --together <n>       this many commands in one conversation, because some models get careless in a longer
                       talk. The order is mixed and the same for every model, and commands that need
                       something to have happened before are left out. Without it: a new one for each command
  --interrupt <ms>     talk over each reply after this many milliseconds, to time how fast the model
                       stops. Nothing is judged then. Without --only, the chit-chat is used`;

/** Between two commands. New accounts may send only so many requests a minute. */
const PAUSE_MS = 1000;
/** After this many failures one after the other, the next will fail too. */
const TOO_MANY = 3;
const endedByError = (record: TurnRecord): boolean => endingError(record) !== undefined;

export async function batch(args: string[], io: Io, pauseMs: number = PAUSE_MS): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { ...TALK_OPTIONS, set: { type: "string", default: "clean" }, only: { type: "string" }, interrupt: { type: "string" }, together: { type: "string" } },
  });
  const set = oneOf("--set", values.set, ["clean", "noise"]);
  const talkOver = values.interrupt === undefined ? undefined : wholeNumber("--interrupt", values.interrupt, 0, 10_000);
  const together = values.together === undefined ? 1 : wholeNumber("--together", values.together, 2, 50);
  if (talkOver !== undefined && values.turns === "provider") throw new Problem("--interrupt tells the model to stop, so leave out --turns provider.");
  const lab = await Lab.login(io, values.relay);
  const setup = await lab.get<SetupReply>("setup");
  const choice = readChoice(values, setup);

  // A recording is finished when it says where its speech is.
  const recorded = new Map((await lab.get<RecordingInfo[]>("recordings")).filter((r) => r.set === set && r.label).map((r) => [r.id, r]));
  const wanted = chosen(setup, values.only, set, talkOver !== undefined);
  const ready = wanted.filter((c) => recorded.has(c.id));
  const commands = together === 1 ? ready : mixed(ready.filter((c) => !c.before));
  const missing = wanted.filter((c) => !recorded.has(c.id)).map((c) => c.id);
  if (ready.length === 0) throw new Problem("None of these commands has been recorded yet. Record them on the test page, on the Record tab, then run this again.");
  if (missing.length > 0) io.say(`${missing.length} are not recorded yet and are left out${missing.length <= 10 ? `: ${missing.join(", ")}` : ""}.`);

  const run = newRun(choice, { kind: "commands", recordings: set, ...(together > 1 ? { together } : {}) }, talkOver === undefined ? "commands" : "interruptions");
  /** The conversation under way, and how many commands it has had. */
  const now: { talk: Talk | null; had: number } = { talk: null, had: 0 };
  const width = Math.max(...commands.map((c) => c.id.length));
  io.say(`${commands.length} commands for ${choice.candidate.name}, voice ${choice.voice}. Press Ctrl+C to stop after the current one.`);
  try {
    for (const command of commands) {
      if (io.signal.aborted) break;
      const record = await play(command, recorded.get(command.id)!);
      if (talkOver === undefined) record.verdict = scoreTurn(command, record);
      addTurn(run, record);
      io.say(turnLine(record, setup, width));
      // Saved as it grows, so that a broken line to the server costs nothing.
      await lab.saveRun(run).catch(() => {});

      const lastOnes = run.records.slice(-TOO_MANY);
      if (record.errors.some(isHopeless)) {
        io.say("Stopped: every other command would fail in the same way.");
        break;
      }
      if (lastOnes.length === TOO_MANY && lastOnes.every(endedByError)) {
        io.say(`Stopped: ${TOO_MANY} commands in a row ended with an error.`);
        break;
      }
    }
  } finally {
    now.talk?.close();
    if (run.records.length > 0) {
      summary();
      await lab.keepRun(run);
    }
  }
  const done = new Set(run.records.filter((r) => !endedByError(r)).map((r) => r.test_id));
  const left = commands.filter((c) => !done.has(c.id)).map((c) => c.id);
  if (left.length > 0) {
    io.say(`${left.length} ended with an error or were not played. The newest run counts, so play them with the same options and --only ${left.join(",")}`);
  }

  async function play(command: TestCommand, info: RecordingInfo): Promise<TurnRecord> {
    const clip = await lab.clip(info);
    if (now.talk && (now.talk.lost || now.had === together)) {
      now.talk.close();
      now.talk = null;
    }
    try {
      if (!now.talk) {
        // The command also tells the model at which moment the test happens.
        now.talk = await Talk.open(lab, choice, command.id);
        now.had = 0;
      }
      now.had++;
      return await now.talk.say(clip, command.id, talkOver);
    } catch (error) {
      if (error instanceof NotOpened) return failedTurn(command.id, error.error);
      throw error;
    } finally {
      // The conversation stays open for the pause, because captions and costs can come late.
      await sleep(pauseMs, undefined, { signal: io.signal }).catch(() => {});
    }
  }

  function summary(): void {
    const s = summarise([run], [], setup.commands, setup.prices)[0]!;
    const times = (name: string, { n, median, p95 }: Stat): string[] => [name, String(n), seconds(median), seconds(p95)];
    io.say(`\n${table(["Time", "Turns", "Median", "95%"], [
      times("First sound, from the last word", choice.mode === "push-to-talk" ? s.reply.push_to_talk : s.reply.hands_free),
      ...(choice.mode === "hands-free" ? [times("First sound, when nothing had to be done", s.reply.only_talk)] : []),
      times("First sound, from the end of the turn", s.reply.after_end),
      times("First tool call, from the last word", choice.mode === "push-to-talk" ? s.command.push_to_talk : s.command.hands_free),
      times("First tool call, from the end of the turn", s.command.after_end),
      times("Until the model stopped", s.model_stop),
    ])}\n\nThis run has cost ${money(run, setup)}.`);
    if (talkOver !== undefined) return;
    const quiet = choice.mode === "push-to-talk" ? s.correct.push_to_talk : s.correct.hands_free;
    const { passed, judged } = together > 1 ? s.correct.together : set === "noise" ? s.correct.noise : quiet.all;
    const topFive = together > 1 || set === "noise" ? "" : ` Top five actions: ${quiet.top_five.passed} of ${quiet.top_five.judged}.`;
    io.say(`Right: ${passed} of ${judged}.${topFive} Chit-chat that called a tool: ${s.false_actions.count} of ${s.false_actions.of}.`);
    if (s.waiting_for_ear > 0) io.say(`${s.waiting_for_ear} of the right ones still need a person to read or hear whether the words were right.`);
  }
}

/** Mixed, so that no kind of command follows itself, and always in the same way, so that every model has the same talks. */
function mixed(commands: TestCommand[]): TestCommand[] {
  const all = [...commands];
  let random = 1;
  for (let i = all.length - 1; i > 0; i--) {
    random = (random * 48_271) % 2_147_483_647;
    const other = random % (i + 1);
    [all[i], all[other]] = [all[other]!, all[i]!];
  }
  return all;
}

function chosen(setup: SetupReply, only: string | undefined, set: "clean" | "noise", talkOver: boolean): TestCommand[] {
  const { commands } = setup.commands;
  if (only !== undefined) {
    const ids = only.split(",").map((id) => id.trim()).filter(Boolean);
    const unknown = ids.filter((id) => !commands.some((c) => c.id === id));
    if (unknown.length > 0 || ids.length === 0) throw new Problem(`--only needs ids from commands.yaml. Not found there: ${unknown.join(", ") || "(nothing was given)"}.`);
    return commands.filter((c) => ids.includes(c.id));
  }
  // Chit-chat gets the longest replies, so there is something to talk over.
  if (talkOver) return commands.filter((c) => c.expect.outcome === "no_action");
  return set === "noise" ? commands.filter((c) => c.noise) : commands;
}
