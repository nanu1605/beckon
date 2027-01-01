import { readFileSync } from "node:fs";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import type { Settings as UserSettings } from "../../../shared/generated/typescript/protocol.ts";
import { inOneLine, inWords, oneLine } from "../conversation/prompt.ts";

const read = (name: string): string => readFileSync(new URL(`../../prompts/${name}.txt`, import.meta.url), "utf8").trimEnd();
const [TASK, CONTEXT] = [read("task"), read("task-context")];

export const fill = (text: string, values: Record<string, string> = {}): string => text.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
  const value = name === "product" ? SHORT_NAME : values[name];
  if (value === undefined) throw new Error(`Nothing fills in {${name}}`);
  return value;
});
export const NAMES_OF_THINGS = (now: Date, timeZone: string): { now: string } => ({ now: inWords(now, timeZone) });

/** What a planner is told (Appendix D). The first part is the same for everybody, so that the host remembers it. */
export const taskInstructions = ({ settings, facts, language, actions, documents, now }: { settings: UserSettings; facts: string[]; language: string; actions: number; documents: number; now: Date }): { instructions: string; context: string } => {
  const values: Record<string, string> = {
    now: inWords(now, settings.time_zone), name: oneLine(settings.name ?? ""), address: oneLine(settings.address) || "not at all", city: oneLine(settings.city ?? ""), language, facts: inOneLine(facts), actions: String(actions), documents: String(documents),
  };
  return { instructions: fill(TASK), context: fill(CONTEXT.split("\n").filter((line) => ![...line.matchAll(/\{([a-z_]+)\}/g)].some(([, name]) => values[name!] === "")).join("\n"), values) };
};
