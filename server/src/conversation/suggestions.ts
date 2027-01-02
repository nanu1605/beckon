import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import type { ActionResult, Suggestion } from "../../../shared/generated/typescript/protocol.ts";
import { actionOf } from "../actions/catalogue.ts";
import { wantsMore } from "../actions/more.ts";
import { cut } from "../actions/results.ts";
import { isOnce } from "../actions/routines.ts";
import { oneLine } from "./prompt.ts";

/**
 * The buttons under an answer (16.3). A click sends `say` as if the user had typed it, and then it counts as their own words. So no model
 * writes them, and nothing that a stranger has written may stand in one: only fixed words, what the user has said themselves, and plain
 * names of apps and routines.
 */

const MOST = 2;
const LONGEST_NAME = 40;
const LONGEST_ROUTINE = 80;
const LONGEST_QUESTION = 300;
/** This much of the processor is a lot for one app, and so much of the memory in use is a lot for a PC. */
const BUSY_APP = 25;
const BUSY_MEMORY = 80;

/** A name that could not be taken for anything else, such as an address. Otherwise there is no button. */
const nameIn = (text: unknown, most = LONGEST_NAME): string | undefined => {
  const name = typeof text === "string" ? oneLine(text) : "";
  return name && name.length <= most && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .&+'()_-]*$/u.test(name) && !/\.\p{L}/u.test(name) ? name : undefined;
};
const switchTo = (front: string): Suggestion[] => { const app = nameIn(front); return app && app !== SHORT_NAME ? [{ label: `Switch to ${app}`, say: `Switch to ${app}` }] : []; };
/** The app that stands out, if there is one. The PC itself asks before anything is lost when it is closed. */
const busiestIn = ({ most_processor, most_memory, memory_percent }: Record<string, unknown>): string | undefined => {
  const first = (all: unknown): { name?: unknown; percent?: unknown } | undefined => (Array.isArray(all) ? (all[0] as { name?: unknown; percent?: unknown } | undefined) : undefined);
  const worker = first(most_processor);
  const app = nameIn(typeof worker?.percent === "number" && worker.percent >= BUSY_APP ? worker.name : typeof memory_percent === "number" && memory_percent >= BUSY_MEMORY ? first(most_memory)?.name : undefined);
  return app === SHORT_NAME ? undefined : app;
};

export interface Asked {
  /** As the model knows it. */
  tool: string;
  parameters: Record<string, unknown>;
  /** What the user has said or typed in this turn. */
  words: string;
  /** The app that they have in front of them, if it is known. */
  front: string;
}

/** What they may want next, after an action that has ended like this. */
export const suggestionsFor = ({ tool, parameters, words, front }: Asked, { ok, code, summary, data }: ActionResult): Suggestion[] => {
  const { op, schedule } = parameters;
  // A folder can be allowed. What is hidden or belongs to Windows can't, and the settings would not help.
  if (code === "out_of_scope") return /hidden|belongs to|Windows needs/i.test(summary) ? [] : [{ label: "Open the settings", say: "Open the settings" }];
  if (!ok) return [];
  switch (actionOf(tool)?.id) {
    case "reminders": return op === "create" ? [{ label: "Show my reminders", say: "Open my reminders" }] : [];
    case "memory": return op === "remember" ? [{ label: "Show what you remember", say: "Open the page Memory" }] : [];
    case "routines": {
      const name = nameIn(data["name"], LONGEST_ROUTINE);
      // "Lock the PC in ten minutes" is a routine as well, and nobody wants it now.
      return op === "create" && name && !isOnce(typeof schedule === "string" ? schedule : undefined) ? [{ label: "Run it now", say: `Run my routine ${name}` }] : [];
    }
    case "web.live_answer": {
      const question = cut(oneLine(words), LONGEST_QUESTION);
      // Whoever has wanted something done as well does not want that twice.
      return question && !wantsMore(question) ? [{ label: "Search the web for more", say: `Search the web for: ${question}` }] : [];
    }
    case "screen.explain": return switchTo(front);
    case "pc.slow": { const app = busiestIn(data); return app ? [{ label: `Close ${app}`, say: `Close ${app}` }] : []; }
    default: return [];
  }
};

/** Those that go under the answer: the first ones, and none twice. */
export const firstOfThem = (all: Suggestion[]): Suggestion[] => all.filter(({ say }, at) => all.findIndex((one) => one.say === say) === at).slice(0, MOST);
