/** Talks to one voice model for half an hour and records what goes wrong (spec 6.5, Stability). */
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Clip } from "../client/driver.ts";
import type { RecordingInfo, SetupReply } from "../contract.ts";
import { summarise } from "../summary.ts";
import { Lab, Problem, type Io } from "./lab.ts";
import { loadSessions } from "./sessions.ts";
import { addTurn, failedTurn, isHopeless, money, newRun, NotOpened, readChoice, Talk, TALK_OPTIONS, TALK_USAGE, turnLine } from "./talk.ts";

export const SOAK_USAGE = `soak: talk to one voice model without a break and count lost sessions, errors and rate limits.

${TALK_USAGE}
  --minutes <n>        how long. Without it: 30

It plays the clean recordings one after the other, and starts again from the first.`;

/** The longest wait before trying again, when no session can be opened. */
const LONGEST_WAIT_MS = 30_000;
const SAVE_EVERY = 10;

export async function soak(args: string[], io: Io, pauseMs?: number): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TALK_OPTIONS, minutes: { type: "string", default: "30" } } });
  const minutes = Number(values.minutes);
  // The relay ends a session after 45 minutes by itself.
  if (!(minutes > 0 && minutes <= 40)) throw new Problem("--minutes must be a number up to 40.");
  const lab = await Lab.login(io, values.relay);
  const setup = await lab.get<SetupReply>("setup");
  const choice = readChoice(values, setup);
  const pause = pauseMs ?? loadSessions(setup.commands).pause_ms;

  const recorded = (await lab.get<RecordingInfo[]>("recordings")).filter((r) => r.set === "clean" && r.label);
  if (recorded.length === 0) throw new Problem("Nothing has been recorded yet. Record some commands on the test page, then run this again.");
  const clips: Clip[] = [];
  for (const info of recorded) clips.push(await lab.clip(info));

  const run = newRun(choice, { kind: "soak", recordings: "clean" });
  const width = Math.max(...recorded.map((r) => r.id.length));
  io.say(`${minutes} minutes with ${choice.candidate.name}. Press Ctrl+C to stop earlier. What was done until then is saved.`);
  const until = performance.now() + minutes * 60_000;
  let talk: Talk | null = null;
  let refusals = 0;
  let longestTurn = 0;

  // A turn that cannot end in time is not started. Some services end every session after exactly 30
  // minutes, and running into that would look like a fault.
  for (let n = 0; performance.now() + longestTurn < until && !io.signal.aborted; n++) {
    const { id } = recorded[n % recorded.length]!;
    if (!talk) {
      try {
        talk = await Talk.open(lab, choice);
        refusals = 0;
      } catch (error) {
        if (!(error instanceof NotOpened)) throw error;
        const record = failedTurn(id, error.error);
        addTurn(run, record);
        io.say(turnLine(record, setup, width));
        if (isHopeless(error.error)) {
          io.say("Stopped: no later attempt can succeed until this is put right.");
          break;
        }
        const wait = Math.min(LONGEST_WAIT_MS, 500 * 2 ** refusals++, Math.max(0, until - performance.now()));
        await sleep(wait, undefined, { signal: io.signal }).catch(() => {});
        continue;
      }
    }
    const began = performance.now();
    const record = await talk.say(clips[n % clips.length]!, id);
    await talk.listen(record, pause, io.signal);
    longestTurn = Math.max(longestTurn, performance.now() - began);
    addTurn(run, record);
    io.say(turnLine(record, setup, width));
    if (talk.lost) {
      io.say("The session was lost. Starting a new one.");
      talk = null;
    }
    // Saved as it grows, so that a broken line to the server costs nothing.
    if (run.records.length % SAVE_EVERY === 0) await lab.saveRun(run).catch(() => {});
  }
  talk?.close();
  run.ended_at = new Date().toISOString();

  const { minutes: lasted, turns, dropped, errors } = summarise([run], [], setup.commands, setup.prices)[0]!.stability;
  const kinds = Object.entries(errors).map(([kind, count]) => `${kind} ${count}`).join(", ") || "none";
  io.say(`${lasted.toFixed(1)} minutes, ${turns} turns. Sessions lost: ${dropped}. Rate limits: ${errors["rate_limit"] ?? 0}. All errors: ${kinds}.`);
  io.say(`It has cost ${money(run, setup)}.`);
  await lab.keepRun(run);
}
