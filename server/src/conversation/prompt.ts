import { readFileSync } from "node:fs";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import type { Character, Humour, Plan, Settings } from "../../../shared/generated/typescript/protocol.ts";

/** The texts of Appendix A. They are read once, so a server never runs with half of a change. */
const read = (name: string): string => readFileSync(new URL(`../../prompts/${name}.txt`, import.meta.url), "utf8").trimEnd();
const [RULES, TALKING, ACTING, TASKS, NO_TASKS, CONTEXT, GREETING, FIRST_GREETING, SUMMARY] = ["rules", "talking", "acting", "tasks", "no-tasks", "context", "greeting", "greeting-first-run", "summary"].map(read) as [string, string, string, string, string, string, string, string, string];
const CHARACTERS: Record<Character, string> = { sterling: read("sterling"), vesper: read("vesper") };
const ANNOUNCEMENTS = new Map(read("announcements").split("\n").map((line) => { const at = line.indexOf(": "); return [line.slice(0, at), line.slice(at + 2)] as const; }));
const IDEAS = read("greeting-ideas").split("\n").map((line) => line.split(": ") as ["first" | "later", string]);
const TO_TRY = read("greeting-first-run-ideas").split("\n").map((line) => line.split(": ") as ["talking" | "acting", string]);

export const NAMES: Record<Character, string> = { sterling: "Sterling", vesper: "Vesper" };
const HUMOUR: Record<Humour, string> = { serious: "Serious", light: "Light", playful: "Playful" };
/** What the rules say about the length is the normal one (13.6), and nothing has to be added for it. */
const SHORT_REPLIES = "at most one short sentence, unless they ask for more";

/** Puts values into a text. A name in braces that nothing fills in is a mistake in the file, and stops at once. */
const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`Nothing fills in {${name}}`);
    return value;
  });

/** What a user has typed as a name or a form of address becomes part of the instructions, so it stays one short line. */
export const oneLine = (text: string): string => text.replace(/[\p{C}{}\n]+/gu, " ").replace(/\s+/g, " ").trim();

/** Such as "Saturday, 26 December 2026, 9:05 PM". Put together here, because the signs in between change with the version of Node. */
export const inWords = (at: Date, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((one) => one.type === type)!.value;
  const hour = Number(part("hour"));
  return `${part("weekday")}, ${part("day")} ${part("month")} ${part("year")}, ${hour % 12 || 12}:${part("minute")} ${hour < 12 ? "AM" : "PM"}`;
};

/** The rules and the character. They are the same for all users, because the text model charges less for what it knows already. */
export const instructionsFor = (character: Character, withActions: boolean, withTasks = false): string => {
  const [mine, other] = withActions ? ["acting: ", "talking: "] : ["talking: ", "acting: "];
  const who = CHARACTERS[character].split("\n").filter((line) => !line.startsWith(other)).map((line) => (line.startsWith(mine) ? line.slice(mine.length) : line)).join("\n");
  return `${fill(RULES, { character: NAMES[character], product: SHORT_NAME, what_you_can_do: withActions ? fill(ACTING, { longer_tasks: withTasks ? TASKS : NO_TASKS }) : TALKING })}\n\n${who}`;
};

export interface Situation {
  settings: Settings;
  plan: Plan;
  voiceSecondsLeft: number;
  device: "PC" | "phone";
  /** What was said earlier. Empty if there is nothing. */
  summary: string;
  now: Date;
  /** The app that the user has in front of them. */
  front?: string | undefined;
  /** What they want to be remembered, and their routines with the phrases that start them. */
  facts?: string[];
  routines?: { name: string; phrases: string[] }[];
  /** Where their longer tasks are. */
  tasks?: string[];
}

/** What a page of facts or routines may take. Every word of it is read again in every turn. */
const MOST_LETTERS = 2_000;
/** As many as fit, in quotes and one after another. */
export const inOneLine = (texts: string[]): string => {
  let left = MOST_LETTERS;
  return texts.map((text) => `"${oneLine(text).replaceAll('"', "'")}"`).filter((text) => (left -= text.length + 1) >= 0).join(" ");
};

/** What changes from one conversation to the next (A.4). */
export const contextFor = ({ settings, plan, voiceSecondsLeft, device, summary, now, front = "", facts = [], routines = [], tasks = [] }: Situation): string => {
  const values: Record<string, string> = {
    name: oneLine(settings.name ?? ""), address: oneLine(settings.address) || "not at all", humour: HUMOUR[settings.humour], reply_length: settings.reply_length === "short" ? SHORT_REPLIES : "", now: inWords(now, settings.time_zone), device,
    plan: plan.name, minutes_left: String(Math.floor(voiceSecondsLeft / 60)), summary: oneLine(summary),
    city: oneLine(settings.city ?? ""), front: oneLine(front), facts: inOneLine(facts), tasks: inOneLine(tasks), routines: inOneLine(routines.map(({ name, phrases }) => (phrases.length ? `${name} (${phrases.join(", ")})` : name))),
  };
  const lines = CONTEXT.split("\n").filter((line) => ![...line.matchAll(/\{([a-z_]+)\}/g)].some(([, name]) => values[name!] === ""));
  return fill(lines.join("\n"), values);
};

/** What a greeting may speak of, each in finished words, or nothing if there is nothing to say about it (7.4). */
export interface Things {
  weather?: string | undefined;
  reminders?: string | undefined;
  /** A task had to wait. The greeting ends with the question about it. */
  task?: boolean;
  pc?: string | undefined;
  headline?: string | undefined;
}
const MOST_THINGS = 3;

/** At most three of them, the most important ones first, because nobody listens for longer than ten seconds. `headline`: it is one of them. */
export const factsFor = ({ weather, reminders, task, pc, headline }: Things): { facts: string[]; headline: boolean } => {
  const all = [weather, reminders, task ? "" : undefined, pc || undefined, headline].filter((one) => one !== undefined).slice(0, MOST_THINGS);
  return { facts: all.filter(Boolean), headline: headline !== undefined && all.includes(headline) };
};

export interface GreetingFacts {
  /** The first start of the day, or a later one. */
  first: boolean;
  settings: Settings;
  now: Date;
  /** What needs attention, one sentence each. */
  facts: string[];
  /** The title of a task that had to wait for the PC (11.6). */
  resume?: string | undefined;
  recent: string[];
  /** From 0 to 1. It decides what the greeting is about, so that it is not the same one every day (7.4). */
  chance?: number;
}

/** The order for a greeting (7.4, A.5). */
export const greetingFor = ({ first, settings, now, facts, recent, resume, chance = Math.random() }: GreetingFacts): string => {
  const ideas = IDEAS.filter(([when]) => when === (first ? "first" : "later")).map(([, idea]) => idea);
  const idea = ideas[Math.floor(chance * ideas.length)]!;
  return fill(GREETING, {
    kind: first ? "the first start of the day" : "a later start on the same day",
    shape: resume ? `Say a ${first ? "hello that fits the time of day, then the facts, if there are any" : "welcome of two or three words"}, and end with the question whether to carry on with the task "${oneLine(resume).replaceAll('"', "'")}", which had to wait because the PC was off. No other question.` : first ? `Say a hello that fits the time of day, then the facts, if there are any, and end with one short question: ${idea}.` : `Say one short line, and nothing else: ${idea}. No question.`,
    now: inWords(now, settings.time_zone),
    facts: first && facts.length ? facts.map((fact) => `- ${fact}`).join("\n") : "- (none)",
    length: first && facts.length > 1 ? "Two or three" : "One or two",
    recent: recent.length ? recent.map((text) => `"${oneLine(text)}"`).join(" ") : "(none yet)",
  });
};

/** The order for the very first greeting, right after the user has set the app up (13.5). `acts`: there is a PC on which something can be done. */
export const firstGreetingFor = ({ settings, now, acts, chance = Math.random() }: Pick<GreetingFacts, "settings" | "now" | "chance"> & { acts: boolean }): string => {
  const ideas = TO_TRY.filter(([when]) => when === (acts ? "acting" : "talking")).map(([, idea]) => idea);
  return fill(FIRST_GREETING, { character: NAMES[settings.character], now: inWords(now, settings.time_zone), can: acts ? CAN_ACT : CAN_TALK, idea: ideas[Math.floor(chance * ideas.length)]! });
};
const CAN_ACT = "you open apps and files, find things, keep reminders and answer questions, by voice or in writing";
const CAN_TALK = "you answer questions and help with ideas and texts, by voice or in writing";

/** What the assistant is to say by itself. */
export type Announcement =
  | { kind: "approved" | "finished" | "not_typed"; result: string }
  | { kind: "denied" }
  | { kind: "reminder" | "missed"; text: string; when: string }
  | { kind: "timer" }
  | { kind: "timer_missed"; when: string; text: string }
  | { kind: "timer_for"; text: string }
  | { kind: "routine"; name: string; result: string }
  | { kind: "task_over" | "task_begins"; title: string; result: string }
  | { kind: "task_asks" | "task_approval"; title: string; question: string }
  /** `next`: how it goes on, as "that it goes on when they say so". */
  | { kind: "task_waits"; title: string; why: string; result: string; next: string }
  | { kind: "task_goes_on" | "task_resume"; title: string };

/** The order for it. The user's own words stand in it as one line in quotes, so that they can't be taken for a part of the order. */
export const announcementFor = ({ kind, ...values }: Announcement): string =>
  fill(ANNOUNCEMENTS.get(kind)!, Object.fromEntries(Object.entries(values as Record<string, string>).map(([name, value]) => [name, oneLine(value).replaceAll('"', "'")])));

export const SUMMARY_ORDER = SUMMARY;
