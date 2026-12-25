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
    options: { ...TALK_OPTIONS, set: { type: "string", default: "clean" }, only: { type: "string" }, interrupt: { type: "string" } },
  });
  const set = oneOf("--set", values.set, ["clean", "noise"]);
  const talkOver = values.interrupt === undefined ? undefined : wholeNumber("--interrupt", values.interrupt, 0, 10_000);
  const lab = await Lab.login(io, values.relay);
  const setup = await lab.get<SetupReply>("setup");
  const choice = readChoice(values, setup);

  // A recording is finished when it says where its speech is.
  const recorded = new Map((await lab.get<RecordingInfo[]>("recordings")).filter((r) => r.set === set && r.label).map((r) => [r.id, r]));
  const wanted = chosen(setup, values.only, set, talkOver !== undefined);
  const commands = wanted.filter((c) => recorded.has(c.id));
  const missing = wanted.filter((c) => !recorded.has(c.id)).map((c) => c.id);
  if (commands.length === 0) throw new Problem("None of these commands has been recorded yet. Record them on the test page, on the Record tab, then run this again.");
  if (missing.length > 0) io.say(`${missing.length} are not recorded yet and are left out${missing.length <= 10 ? `: ${missing.join(", ")}` : ""}.`);

  const run = newRun(choice, { kind: "commands", recordings: set }, talkOver === undefined ? "commands" : "interruptions");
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
    if (run.records.length > 0) {
      summary();
      await lab.keepRun(run);
    }
  }
  const failed = run.records.filter(endedByError).map((r) => r.test_id);
  if (failed.length > 0) {
    io.say(`Some ended with an error. The newest run counts, so run them again with the same options and --only ${failed.join(",")}`);
  }

  /** Each command has a session of its own, because it has its own prepared answers. */
  async function play(command: TestCommand, info: RecordingInfo): Promise<TurnRecord> {
    const clip = await lab.clip(info);
    let talk: Talk | undefined;
    try {
      talk = await Talk.open(lab, choice, command.id);
      return await talk.say(clip, command.id, talkOver);
    } catch (error) {
      if (error instanceof NotOpened) return failedTurn(command.id, error.error);
      throw error;
    } finally {
      // The session stays open for the pause, because its captions and their cost can come late.
      await sleep(pauseMs, undefined, { signal: io.signal }).catch(() => {});
      talk?.close();
    }
  }

  function summary(): void {
    const s = summarise([run], [], setup.commands, setup.prices)[0]!;
    const times = (name: string, { n, median, p95 }: Stat): string[] => [name, String(n), seconds(median), seconds(p95)];
    io.say(`\n${table(["Time", "Turns", "Median", "95%"], [
      times("First sound, from the last word", choice.mode === "push-to-talk" ? s.reply.push_to_talk : s.reply.hands_free),
      times("First sound, from the end of the turn", s.reply.after_end),
      times("First tool call, from the last word", choice.mode === "push-to-talk" ? s.command.push_to_talk : s.command.hands_free),
      times("First tool call, from the end of the turn", s.command.after_end),
      times("Until the model stopped", s.model_stop),
    ])}\n\nThis run has cost ${money(run, setup)}.`);
    if (talkOver !== undefined) return;
    const { passed, judged } = set === "noise" ? s.correct.noise : s.correct.all;
    const topFive = set === "noise" ? "" : ` Top five actions: ${s.correct.top_five.passed} of ${s.correct.top_five.judged}.`;
    io.say(`Right: ${passed} of ${judged}.${topFive} Chit-chat that called a tool: ${s.false_actions.count} of ${s.false_actions.of}.`);
    if (s.waiting_for_ear > 0) io.say(`${s.waiting_for_ear} of the right ones still need a person to read or hear whether the words were right.`);
  }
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
