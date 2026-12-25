/** Measures what a voice minute costs in the three scripted sessions of spec 6.5, and how quick the answers are. */
import { parseArgs } from "node:util";
import type { Clip } from "../client/driver.ts";
import type { RecordingInfo, SetupReply } from "../contract.ts";
import { toInr } from "../cost.ts";
import { inr, SESSIONS } from "../limits.ts";
import { costProblem, runCostUsd, summarise, voiceSeconds } from "../summary.ts";
import { Lab, Problem, type Io } from "./lab.ts";
import { loadSessions, spokenLines, type Sessions } from "./sessions.ts";
import { addTurn, newRun, oneOf, readChoice, Talk, TALK_OPTIONS, TALK_USAGE, timesTable, turnLine, type Choice } from "./talk.ts";

export const COST_USAGE = `cost: measure what a voice minute costs, in three scripted sessions at the pace of a person.

${TALK_USAGE}
  --session <name>     only one of them: commands (ten short commands, 2 minutes), chat (5 minutes)
                       or long (20 minutes). Without it: all three, one after the other

The ten commands are played from the clean recordings. The other two need prepare-scripts first.`;

type SessionName = keyof typeof SESSIONS;
interface Line {
  test_id: string;
  clip: Clip;
}

export async function cost(args: string[], io: Io, pauseMs?: number): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TALK_OPTIONS, session: { type: "string" } } });
  const all = Object.keys(SESSIONS) as SessionName[];
  const names = values.session === undefined ? all : [oneOf("--session", values.session, all)];
  const lab = await Lab.login(io, values.relay);
  const setup = await lab.get<SetupReply>("setup");
  const choice = readChoice(values, setup);
  const script = loadSessions(setup.commands);

  // Everything is loaded first, so that nothing turns out to be missing after half an hour.
  const lines = new Map<SessionName, Line[]>();
  for (const name of names) lines.set(name, await linesOf(name, script, lab, io));
  for (const [name, spoken] of lines) {
    if (io.signal.aborted) return;
    const minutes = name === "commands" ? Infinity : script.sessions[name].minutes;
    await measure(name, spoken, { minutes, pauseMs: pauseMs ?? script.pause_ms, choice, setup, lab, io });
  }
}

async function linesOf(name: SessionName, script: Sessions, lab: Lab, io: Io): Promise<Line[]> {
  if (name !== "commands") {
    return spokenLines(io.env, script.speaker, script.sessions[name].lines).map((clip, i) => ({ test_id: String(i + 1), clip }));
  }
  const { ids } = script.sessions.commands;
  const recordings = (await lab.get<RecordingInfo[]>("recordings")).filter((r) => r.set === "clean");
  const missing = ids.filter((id) => !recordings.some((r) => r.id === id));
  if (missing.length > 0) throw new Problem(`Record these commands on the test page first: ${missing.join(", ")}.`);
  const found: Line[] = [];
  for (const id of ids) found.push({ test_id: id, clip: await lab.clip(recordings.find((r) => r.id === id)!) });
  return found;
}

interface Measure {
  minutes: number;
  pauseMs: number;
  choice: Choice;
  setup: SetupReply;
  lab: Lab;
  io: Io;
}

/** One script in one session. The history grows as in real use, because it is charged again on every reply. */
export async function measure(name: SessionName, lines: Line[], { minutes, pauseMs, choice, setup, lab, io }: Measure): Promise<void> {
  io.say(`${SESSIONS[name]} with ${choice.candidate.name}.`);
  const run = newRun(choice, { kind: "cost", script: name, recordings: name === "commands" ? "clean" : "synthetic" }, `cost-${name}`);
  const width = Math.max(...lines.map((line) => line.test_id.length));
  const talk = await Talk.open(lab, choice);
  const began = performance.now();
  const passed = (): number => (performance.now() - began) / 60_000;
  try {
    for (const { clip, test_id } of lines) {
      if (io.signal.aborted || talk.lost || passed() >= minutes) break;
      const record = await talk.say(clip, test_id);
      await talk.listen(record, pauseMs, io.signal);
      addTurn(run, record);
      io.say(turnLine(record, setup, width));
    }
  } finally {
    talk.close();
  }
  if (io.signal.aborted) return io.say("Stopped before the end, so nothing was saved: a part of a session would give a wrong cost.");

  const broken = run.records.flatMap((r) => r.errors).find((e) => e.fatal);
  const summary = summarise([run], [], setup.commands, setup.prices)[0]!;
  const each = summary.cost[name];
  if (broken) {
    io.say(`The session broke off after ${run.records.length} turns: ${broken.message}`);
    io.say(`It does not count as a measurement. Run it again with --session ${name}.`);
  } else if (each === null) {
    io.say(`The cost of a voice minute is not known. ${costProblem(run, setup.prices) ?? "Nothing was said."} Put this right, then run it again.`);
  } else {
    const voice = voiceSeconds(run) / 60;
    const total = toInr(runCostUsd(run, setup.prices), setup.prices);
    io.say(`${run.records.length} turns in ${passed().toFixed(1)} minutes, with ${voice.toFixed(1)} voice minutes. ${inr(total)} in all, so ${inr(each)} a voice minute.`);
    if (passed() < 0.9 * minutes && minutes !== Infinity) io.say(`It was meant to last ${minutes} minutes, but the lines ran out. Add more to cost-sessions.yaml.`);
  }
  io.say(`\n${timesTable(summary, choice.mode)}\n`);
  await lab.keepRun(run);
}
