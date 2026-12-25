/** Works out the plan limits of spec 6.6 from the measured costs, or from costs given by hand. */
import { parseArgs } from "node:util";
import { loadCandidates, loadPrices } from "../config.ts";
import { loadCommands } from "../content/load.ts";
import { limitsTables, loadLimits, voiceCost, voiceCosts, type VoiceCost } from "../limits.ts";
import { legend } from "../report.ts";
import { summarise } from "../summary.ts";
import { Lab, Problem, type Io } from "./lab.ts";

export const LIMITS_USAGE = `limits: work out the plan limits from what a voice minute costs, and show the working.

  --cost <name=rupees>   use this cost of a voice minute instead of the measured ones, for example
                         --cost qwen-realtime=0.85. Can be given more than once. OpenRouter's fee for
                         buying credit is added, as it is to the measured costs
  --relay <address>      where the measured costs are. Without it: http://localhost:8787

The other numbers are in limits.json and prices.json. After a change there, start the lab again with
the command from step 4 of the guide, because it runs with a copy of these files. Then run this again.`;

export async function limits(args: string[], io: Io): Promise<void> {
  const { values } = parseArgs({ args, options: { cost: { type: "string", multiple: true }, relay: { type: "string" } } });
  const [file, prices, candidates] = [loadLimits(), loadPrices(), loadCandidates().filter((c) => c.id !== "mock" && !c.optional)];

  let costs: VoiceCost[];
  if (values.cost) {
    costs = values.cost.map((given) => {
      const [name = "", rupees = ""] = given.split("=");
      const candidate = candidates.find((c) => c.id === name || c.letter === name.toUpperCase());
      const inr = Number(rupees);
      if (!candidate || rupees === "" || !(inr >= 0)) throw new Problem("--cost needs a model and rupees, such as --cost qwen-realtime=0.85.");
      return voiceCost(file, candidate, "given by hand", inr);
    });
  } else {
    // Without the password this still shows what a voice minute may cost at most.
    if (!io.env.LAB_PASSWORD) io.say("No measured costs: set LAB_PASSWORD to read them from the lab, or give them with --cost.\n");
    const lab = io.env.LAB_PASSWORD ? await Lab.login(io, values.relay) : null;
    const runs = (await lab?.runs((run) => run.kind === "cost" && run.measured_from !== "test")) ?? [];
    costs = voiceCosts(file, candidates, summarise(runs, [], loadCommands(), prices));
  }
  io.say(`${legend(candidates)}\n`);
  io.say(limitsTables(file, prices, costs));
}
