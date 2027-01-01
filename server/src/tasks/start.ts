import type { AskOnce } from "../voice/openrouter.ts";
import { createAskOnce } from "../voice/openrouter.ts";
import { withChanges } from "../voice/start.ts";
import type { Log } from "../lib/log.ts";
import { createPlanner, type Planner } from "./planner.ts";
import { createResearch, type Research } from "./research.ts";
import { readTaskSettings, STANDARD_TASKS, type TaskSettings } from "./settings.ts";

/** What longer tasks need from outside. */
export interface Planning { planner: Planner; research: Research; settings: TaskSettings }

export interface PlanningStart {
  /** What differs from the standard: the row "tasks" in the table of settings. */
  changes: unknown;
  keys: { openrouter?: string; together?: string };
  log: Log;
  /** The changes in the database are wrong, and what is wrong with them. The standard then counts. */
  onWrongSettings?: (what: string) => void;
  /** Other addresses than those of the companies. Only the tests have some. */
  addresses?: { openrouter?: string; together?: string };
  /** Another way to ask single questions. Only the trial with the real models has one. */
  ask?: AskOnce;
}

/** Puts together what does longer tasks. Without a key for the main company there is nothing, and the assistant says that it can't do them. */
export const startPlanning = ({ changes, keys, log, onWrongSettings, addresses = {}, ask }: PlanningStart): Planning | undefined => {
  const { openrouter } = keys;
  if (!openrouter) return undefined;
  let settings = STANDARD_TASKS;
  try {
    settings = readTaskSettings(withChanges(STANDARD_TASKS, changes));
  } catch (error) {
    log.error({}, "tasks.settings_wrong");
    onWrongSettings?.((error as Error).message);
  }
  const planner = createPlanner({ keys, silentMs: settings.silent_ms, log, addresses })!;
  const research = createResearch({ ask: ask ?? createAskOnce({ key: openrouter, ...(addresses.openrouter ? { url: addresses.openrouter } : {}) }), planner, settings, log });
  return { planner, research, settings };
};
