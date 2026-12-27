import { readFileSync } from "node:fs";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import type { Character, Humour, Plan, Settings } from "../../../shared/generated/typescript/protocol.ts";

/** The texts of Appendix A. They are read once, so a server never runs with half of a change. */
const read = (name: string): string => readFileSync(new URL(`../../prompts/${name}.txt`, import.meta.url), "utf8").trimEnd();
const [RULES, TALKING, ACTING, CONTEXT, GREETING, SUMMARY] = ["rules", "talking", "acting", "context", "greeting", "summary"].map(read) as [string, string, string, string, string, string];
const CHARACTERS: Record<Character, string> = { sterling: read("sterling"), vesper: read("vesper") };
const IDEAS = read("greeting-ideas").split("\n").map((line) => line.split(": ") as ["first" | "later", string]);

export const NAMES: Record<Character, string> = { sterling: "Sterling", vesper: "Vesper" };
const HUMOUR: Record<Humour, string> = { serious: "Serious", light: "Light", playful: "Playful" };

/** Puts values into a text. A name in braces that nothing fills in is a mistake in the file, and stops at once. */
const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`Nothing fills in {${name}}`);
    return value;
  });

/** What a user has typed as a name or a form of address becomes part of the instructions, so it stays one short line. */
const oneLine = (text: string): string => text.replace(/[\p{C}{}\n]+/gu, " ").replace(/\s+/g, " ").trim();

/** Such as "Saturday, 26 December 2026, 9:05 PM". Put together here, because the signs in between change with the version of Node. */
export const inWords = (at: Date, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((one) => one.type === type)!.value;
  const hour = Number(part("hour"));
  return `${part("weekday")}, ${part("day")} ${part("month")} ${part("year")}, ${hour % 12 || 12}:${part("minute")} ${hour < 12 ? "AM" : "PM"}`;
};

/** The rules and the character. They are the same for all users, because the text model charges less for what it knows already. */
export const instructionsFor = (character: Character, withActions: boolean): string => {
  const [mine, other] = withActions ? ["acting: ", "talking: "] : ["talking: ", "acting: "];
  const who = CHARACTERS[character].split("\n").filter((line) => !line.startsWith(other)).map((line) => (line.startsWith(mine) ? line.slice(mine.length) : line)).join("\n");
  return `${fill(RULES, { character: NAMES[character], product: SHORT_NAME, what_you_can_do: withActions ? ACTING : TALKING })}\n\n${who}`;
};

export interface Situation {
  settings: Settings;
  plan: Plan;
  voiceSecondsLeft: number;
  device: "PC" | "phone";
  /** What was said earlier. Empty if there is nothing. */
  summary: string;
  now: Date;
}

/** What changes from one conversation to the next (A.4). */
export const contextFor = ({ settings, plan, voiceSecondsLeft, device, summary, now }: Situation): string => {
  const values: Record<string, string> = {
    name: oneLine(settings.name ?? ""), address: oneLine(settings.address) || "not at all", humour: HUMOUR[settings.humour], now: inWords(now, settings.time_zone), device,
    plan: plan.name, minutes_left: String(Math.floor(voiceSecondsLeft / 60)), summary: oneLine(summary),
  };
  const lines = CONTEXT.split("\n").filter((line) => ![...line.matchAll(/\{([a-z_]+)\}/g)].some(([, name]) => values[name!] === ""));
  return fill(lines.join("\n"), values);
};

export interface GreetingFacts {
  /** The first start of the day, or a later one. */
  first: boolean;
  settings: Settings;
  now: Date;
  /** What needs attention, one sentence each. */
  facts: string[];
  recent: string[];
  /** From 0 to 1. It decides what the greeting is about, so that it is not the same one every day (7.4). */
  chance?: number;
}

/** The order for a greeting (7.4, A.5). */
export const greetingFor = ({ first, settings, now, facts, recent, chance = Math.random() }: GreetingFacts): string => {
  const ideas = IDEAS.filter(([when]) => when === (first ? "first" : "later")).map(([, idea]) => idea);
  const idea = ideas[Math.floor(chance * ideas.length)]!;
  return fill(GREETING, {
    kind: first ? "the first start of the day" : "a later start on the same day",
    shape: first ? `Say a hello that fits the time of day, then the facts, if there are any, and end with one short question: ${idea}.` : `Say one short line, and nothing else: ${idea}. No question.`,
    now: inWords(now, settings.time_zone),
    facts: first && facts.length ? facts.map((fact) => `- ${fact}`).join("\n") : "- (none)",
    recent: recent.length ? recent.map((text) => `"${oneLine(text)}"`).join(" ") : "(none yet)",
  });
};

export const SUMMARY_ORDER = SUMMARY;
