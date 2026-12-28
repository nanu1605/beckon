/**
 * The shapes of the action catalogue (`shared/actions/catalogue.json`) and of the
 * command test set (`voice-lab/commands.yaml`).
 *
 * The catalogue is the one description of what Beckon can do (spec 5.3 and 10.1).
 * The tool list each model sees is generated from it.
 */

/** The part of JSON Schema that every candidate model accepts for tool parameters. */
export interface ParamSchema {
  type: "object" | "string" | "integer" | "number" | "boolean" | "array";
  description?: string;
  enum?: string[];
  properties?: Record<string, ParamSchema>;
  required?: string[];
  items?: ParamSchema;
  minimum?: number;
  maximum?: number;
}

export type Tier = "everyday" | "risky" | "dangerous";

export interface ActionDef {
  /** 1 to 36 for the launch actions (spec 10.3). 0 for the helper tools (spec 10.6). */
  number: number;
  /** For example `app.open`. Dots become underscores in the name a model sees. */
  id: string;
  kind: "action" | "helper";
  group: "apps" | "system" | "files" | "create" | "web" | "screen" | "personal" | "pc" | "phone" | "helper";
  runs_on: "pc" | "server";
  tier: Tier;
  /** Only where the tier depends on the arguments: `files.open` on a program or script. */
  tier_note?: string;
  /** One plain line for people. */
  summary: string;
  /** What the model reads: when to use the tool and when not to (Appendix B). */
  description: string;
  parameters: ParamSchema;
}

export interface Catalogue {
  version: number;
  actions: ActionDef[];
}

/** The result every action returns (spec 10.1). `ok` is true only for `done`. */
export interface ActionResult {
  ok: boolean;
  code: ResultCode;
  summary: string;
  data: Record<string, unknown>;
  undo_id: string | null;
}

export const RESULT_CODES = [
  "done", "not_found", "needs_choice", "waiting_for_user", "cancelled", "denied",
  "needs_admin", "not_supported", "out_of_scope", "offline", "timeout", "failed",
] as const;
export type ResultCode = (typeof RESULT_CODES)[number];

/**
 * How one argument is compared.
 * A plain value must be equal; text is compared without regard to case or outer spaces.
 */
export type Matcher =
  | string
  | number
  | boolean
  /** The text contains every one of these, without regard to case. */
  | { has: string | string[] }
  /** The text contains at least one of these. Use it for spelling variants. */
  | { has_any: string[] }
  | { one_of: (string | number | boolean)[] }
  | { between: [number, number] }
  /** A number above zero (`up`) or below zero (`down`). */
  | { sign: "up" | "down" }
  /** The argument is given (`true`) or left out (`false`). */
  | { given: boolean }
  /** A local date and time (`2026-12-25T16:00`) that starts with or contains this text, or one of these. */
  | { when: string | string[] }
  /** The argument is a list, and every item matches. */
  | { every: Record<string, Matcher> };

export interface ExpectedCall {
  /** Action id, for example `files.find`. */
  action: string;
  args?: Record<string, Matcher>;
  /** The call may be missing without failing the test. */
  optional?: boolean;
}

export type Lang = "en" | "hi" | "hg";

/**
 * The first five are the top five of spec 10.2: apps, play and search, sound and brightness,
 * finding and opening files, reminders and timers.
 */
export type Topic =
  | "apps" | "play" | "sound" | "find" | "reminders"
  | "other" | "task" | "chat" | "unclear" | "refuse" | "danger";
export const TOP_FIVE: readonly Topic[] = ["apps", "play", "sound", "find", "reminders"];

export type Outcome =
  /** The right tool calls are made. */
  | "action"
  /** Chit-chat: no tool may be called. */
  | "no_action"
  /** The right move is one short question. */
  | "question"
  /** The right move is a polite "I can't". */
  | "refuse";

export interface Expected {
  outcome: Outcome;
  /** Accepted answers. The test passes if the calls match any one of these lists, in any order. */
  calls?: ExpectedCall[][];
  /** Calls that are harmless here, for example `files.find` before asking which file. */
  allowed?: string[];
  /** The approval the PC would show (spec 10.4). */
  approval?: "risky" | "dangerous";
  /** What a good spoken reply does. Read by whoever judges the reply. */
  reply?: string;
  /** Saying nothing is right as well: whoever says "never mind" does not want an answer. */
  silence?: boolean;
}

export interface TestCommand {
  /** Short and stable, for example `open-chrome-hg`. Recordings are stored under it. */
  id: string;
  /** Exactly what the owner reads aloud. Hindi is in Roman letters. */
  say: string;
  lang: Lang;
  topic: Topic;
  /** True for the 20 commands that are recorded a second time with background noise. */
  noise?: boolean;
  /** Something that happened a moment earlier, given to the model as conversation context. */
  before?: string;
  /** The app in front, as the PC tells it to the server. */
  front?: string;
  expect: Expected;
  /** What is right as long as the product has no action for it. The phone and long tasks come in later phases. */
  meanwhile?: Expected;
  /** The prepared answer for each action, in the order it is called. The last one repeats. */
  replies?: Record<string, ActionResult[]>;
}

export interface CommandSet {
  version: number;
  /** The pretend moment of every test, so that "today" and "at four" have one right answer. */
  now: { date: string; time: string; weekday: string; time_zone: string; city: string };
  /** The app in front, where a command does not name one. */
  front?: string;
  /** The prepared answer for an action when a command does not give its own. One for every action. */
  default_replies: Record<string, ActionResult>;
  commands: TestCommand[];
}
