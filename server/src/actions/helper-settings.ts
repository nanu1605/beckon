import { Ajv } from "ajv";

/**
 * Which other models and services help with an action, and how (9.6). It was chosen and measured at the beginning of Phase 3
 * (docs/decisions/0013). What differs from it stands in the table of settings under "helpers", and counts from the next start on.
 */
export interface HelperSettings {
  live: {
    /** Asked in this order: the next one when the one before has brought nothing. For a running match, the last one comes first, because the first can be hours behind. */
    engines: { engine: string; mode: string }[];
    results: number;
    /** So much of one page is enough for a fact, and keeps a long page from pushing the others out. */
    letters_of_a_page: number;
    /** Only hands on what the engine has found. */
    searcher: HelperModel;
    writers: HelperModel[];
    patience: HelperPatience & { search_ms: number };
  };
  screen: { eyes: HelperModel[]; patience: HelperPatience };
  documents: { readers: HelperModel[]; patience: HelperPatience };
}
export interface HelperModel { model: string; hosts: string[]; effort?: string }
/** When nothing has come after `again_after_ms`, the next one is asked as well, and the first answer counts. */
export interface HelperPatience { again_after_ms: number; give_up_after_ms: number }

/** The host of the text model that is asked first remembers nothing of a conversation here, so any order does. */
const DEEPSEEK: HelperModel = { model: "deepseek/deepseek-v4.1-flash", hosts: ["inference-net", "deepinfra", "coreweave"], effort: "none" };
const LUNA: HelperModel = { model: "openai/gpt-6-luna", hosts: ["azure"], effort: "none" };

export const STANDARD_HELPERS: HelperSettings = {
  live: {
    engines: [{ engine: "parallel", mode: "fast" }, { engine: "exa", mode: "fast" }],
    results: 5, letters_of_a_page: 3_000,
    searcher: DEEPSEEK, writers: [DEEPSEEK, LUNA],
    patience: { search_ms: 1_500, again_after_ms: 2_500, give_up_after_ms: 9_000 },
  },
  // The text model would look for less, but it makes a picture small first and then invents what it could not read.
  screen: {
    eyes: [{ model: "anthropic/claude-haiku-5.5", hosts: ["google-vertex"], effort: "none" }, { model: "anthropic/claude-haiku-5.5", hosts: ["amazon-bedrock"], effort: "none" }],
    patience: { again_after_ms: 3_000, give_up_after_ms: 12_000 },
  },
  documents: { readers: [DEEPSEEK, { ...DEEPSEEK, hosts: ["deepinfra", "coreweave"] }], patience: { again_after_ms: 5_000, give_up_after_ms: 25_000 } },
};

const TEXT = { type: "string", minLength: 1 };
const MS = { type: "integer", minimum: 1, maximum: 120_000 };
const parts = (properties: Record<string, object>, optional: string[] = []): object => ({ type: "object", properties, required: Object.keys(properties).filter((name) => !optional.includes(name)), additionalProperties: false });
const list = (items: object): object => ({ type: "array", items, minItems: 1, maxItems: 5 });
const MODEL = parts({ model: TEXT, hosts: list(TEXT), effort: TEXT }, ["effort"]);

const check = new Ajv({ allErrors: true }).compile<HelperSettings>(parts({
  live: parts({
    engines: list(parts({ engine: TEXT, mode: TEXT })), results: { type: "integer", minimum: 1, maximum: 10 }, letters_of_a_page: { type: "integer", minimum: 200, maximum: 20_000 },
    searcher: MODEL, writers: list(MODEL), patience: parts({ search_ms: MS, again_after_ms: MS, give_up_after_ms: MS }),
  }),
  screen: parts({ eyes: list(MODEL), patience: parts({ again_after_ms: MS, give_up_after_ms: MS }) }),
  documents: parts({ readers: list(MODEL), patience: parts({ again_after_ms: MS, give_up_after_ms: MS }) }),
}));

/** Checks what stands in the database. An error says which part of it is wrong. */
export const readHelperSettings = (value: unknown): HelperSettings => {
  if (check(value)) return value;
  throw new Error(`The settings of the helpers are wrong: ${(check.errors ?? []).map(({ instancePath, message }) => `helpers${instancePath.replaceAll("/", ".")} ${message}`).join("; ")}`);
};
