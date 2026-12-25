/** Builds the tables for docs/phase-reports/phase-0.md (spec 6.7) from everything the lab has saved. */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { ClipInfo, Rating, SetupReply } from "../contract.ts";
import { loadLimits } from "../limits.ts";
import { buildReport } from "../report.ts";
import { Lab, Problem, type Io } from "./lab.ts";

export const REPORT_USAGE = `report: build the tables for the Phase 0 report from the saved results, ratings and limits.

  --out <file>         write them to this file. Without it: show them here
  --relay <address>    where the lab is. Without it: http://localhost:8787

It writes numbers only. The recommendation is written by hand.`;

export async function report(args: string[], io: Io): Promise<void> {
  const { values } = parseArgs({ args, options: { out: { type: "string" }, relay: { type: "string" } } });
  const lab = await Lab.login(io, values.relay);
  const { candidates, commands, prices } = await lab.get<SetupReply>("setup");
  const text = buildReport({
    candidates,
    commands,
    prices,
    runs: await lab.runs(() => true),
    ratings: await lab.get<Rating[]>("ratings"),
    clips: await lab.get<ClipInfo[]>("clips"),
    limits: loadLimits(),
    made_at: new Date().toISOString(),
  });
  if (values.out === undefined) return io.say(text);
  try {
    writeFileSync(values.out, `${text}\n`);
  } catch {
    throw new Problem(`${values.out} cannot be written. Check that the folder is there and that you may write to it.`);
  }
  io.say(`Written to ${values.out}.`);
}
