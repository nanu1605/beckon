import { Ajv } from "ajv";

/**
 * How tasks are done (9.1 to 9.4, 11.3). The owner has confirmed the planners and the limits for one task (decision 0018). What differs from
 * them stands in the table of settings under "tasks", and counts from the next start on.
 */
export interface TaskSettings {
  /** A task is hard when it has more than this of one of them, or has failed so often at the same step (9.3). */
  hard: { steps: number; documents: number; pages: number; written_pages: number; sources: number; failures: number };
  /** The low-cost planner, and the stronger one. */
  low: Lane;
  strong: Lane;
  /** So many documents are read in one task (11.3). */
  documents: number;
  /** A planner that says nothing for so long is given up, and the next one is asked. */
  silent_ms: number;
  /** The plan is mostly there by then, and is read out. After this, the assistant says that it has begun. */
  plan_ms: number;
  /** A PC that is away for a moment is waited for. After this, the task pauses. */
  away_ms: number;
  /** An app that has just started greets the user, and the greeting asks whether to carry on. After this, the assistant asks by itself. */
  greets_first_ms: number;
  /** So long a paused task can still be carried on (11.6). */
  keep_hours: number;
  research: {
    /** So many pages are read for a quick report, and for a full one (10.3, action 26). */
    quick: number;
    full: number;
    /** So many searches, and pages that each brings. */
    searches: number;
    results: number;
    engines: { engine: string; mode: string }[];
    /** Who opens the pages, one after another until one has worked. */
    openers: string[];
    /** So much of a page is read. */
    page_tokens: number;
    /** Finds the words to search for, picks the pages, and takes the facts out of them. */
    readers: PlannerModel[];
  };
}
export interface Lane {
  /** Asked in this order: the next one when the one before has failed. */
  planners: PlannerModel[];
  /** What the task may do and cost, and how long it may work without the time in which it waits for the user (9.4). */
  actions: number;
  cost_inr: number;
  minutes: number;
}
export interface PlannerModel { company: "openrouter" | "together"; model: string; hosts?: string[]; effort?: string }

const FLASH = "deepseek/deepseek-v4.1-flash";
const DEEPSEEK: PlannerModel[] = [
  { company: "openrouter", model: FLASH, hosts: ["inference-net", "deepinfra", "coreweave"], effort: "none" },
  { company: "openrouter", model: FLASH, hosts: ["deepinfra", "coreweave"], effort: "none" },
  // With an account of its own, for the time when OpenRouter fails (0004).
  { company: "together", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
];

export const STANDARD_TASKS: TaskSettings = {
  hard: { steps: 8, documents: 5, pages: 30, written_pages: 2, sources: 6, failures: 2 },
  low: { planners: DEEPSEEK, actions: 25, cost_inr: 3, minutes: 10 },
  strong: { planners: [{ company: "openrouter", model: "openai/gpt-6.1-terra", hosts: ["azure"], effort: "low" }, ...DEEPSEEK], actions: 40, cost_inr: 20, minutes: 15 },
  documents: 20, silent_ms: 20_000, plan_ms: 9_000, away_ms: 60_000, greets_first_ms: 12_000, keep_hours: 24,
  research: {
    quick: 5, full: 12, searches: 3, results: 8, engines: [{ engine: "parallel", mode: "fast" }, { engine: "exa", mode: "fast" }], openers: ["parallel", "exa"], page_tokens: 8_000, readers: DEEPSEEK.slice(0, 2),
  },
};

const TEXT = { type: "string", minLength: 1 };
const whole = (minimum: number, maximum: number): object => ({ type: "integer", minimum, maximum });
const parts = (properties: Record<string, object>, optional: string[] = []): object => ({ type: "object", properties, required: Object.keys(properties).filter((name) => !optional.includes(name)), additionalProperties: false });
const list = (items: object): object => ({ type: "array", items, minItems: 1, maxItems: 8 });
const MODELS = list(parts({ company: { enum: ["openrouter", "together"] }, model: TEXT, hosts: list(TEXT), effort: TEXT }, ["hosts", "effort"]));
const LANE = parts({ planners: MODELS, actions: whole(1, 200), cost_inr: { type: "number", minimum: 0.1, maximum: 500 }, minutes: whole(1, 120) });
const check = new Ajv({ allErrors: true }).compile<TaskSettings>(parts({
  hard: parts({ steps: whole(1, 50), documents: whole(1, 100), pages: whole(1, 1_000), written_pages: whole(1, 100), sources: whole(1, 50), failures: whole(1, 10) }),
  low: LANE, strong: LANE, documents: whole(1, 100), silent_ms: whole(1, 120_000), plan_ms: whole(0, 60_000), away_ms: whole(0, 3_600_000), greets_first_ms: whole(0, 120_000), keep_hours: whole(1, 24 * 14),
  research: parts({ quick: whole(1, 20), full: whole(1, 30), searches: whole(1, 8), results: whole(1, 10), engines: list(parts({ engine: TEXT, mode: TEXT })), openers: list(TEXT), page_tokens: whole(500, 50_000), readers: MODELS }),
}));

/** Checks what stands in the database. An error says which part of it is wrong. */
export const readTaskSettings = (value: unknown): TaskSettings => {
  if (check(value)) return value;
  throw new Error(`The settings of the tasks are wrong: ${(check.errors ?? []).map(({ instancePath, message }) => `tasks${instancePath.replaceAll("/", ".")} ${message}`).join("; ")}`);
};
