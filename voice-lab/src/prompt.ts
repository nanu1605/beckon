import { readFileSync } from "node:fs";
import { PROMPTS_DIR } from "./content/load.ts";
import type { Character, VoiceSessionOptions } from "./contract.ts";

/** Everything the server fills into the prompts of Appendix A. */
export interface PromptInput {
  character: Character;
  /** "sir", "ma'am", "boss", a first name, or empty for no form of address (spec 7.2). */
  address: string;
  user_name: string;
  humour: "Serious" | "Light" | "Playful";
  hindi_script: "Roman letters" | "Devanagari";
  date: string;
  time: string;
  time_zone: string;
  city: string;
  pc_name: string;
  pc_online: boolean;
  foreground_app: string;
  plan: string;
  minutes_left: number;
  memory: string[];
  /** What happened earlier in the conversation. */
  summary: string;
  task: string;
  /** The app says the first words itself ("Yes, sir."), so the model must not acknowledge the request once more. */
  acknowledged?: boolean;
}

const NAMES: Record<Character, string> = { sterling: "Sterling", vesper: "Vesper" };
const ACKNOWLEDGE = /\n +For anything that will take more than a moment, say a very short acknowledgement first,[^\n]*\n[^\n]*"(?=\n)/;
const read = (name: string): string => readFileSync(`${PROMPTS_DIR}${name}.txt`, "utf8").trimEnd();

/** Shared rules, then the character, then the live context (Appendix A). The context is apart, because the actions may come in between. */
export function buildPrompt(input: PromptInput): Required<Pick<VoiceSessionOptions, "instructions" | "context">> {
  // The examples come in both scripts, and the model may see only the one it has to write.
  const unused = input.hindi_script === "Devanagari" ? "Roman letters" : "Devanagari";
  const character = read(input.character).split("\n").filter((line) => !line.startsWith(`- Hinglish in ${unused}:`)).join("\n");
  const shared = read("shared-rules");
  if (!ACKNOWLEDGE.test(shared)) throw new Error("The rule about acknowledgements in shared-rules.txt has changed. Change it in prompt.ts as well.");
  const rules = [input.acknowledged ? shared.replace(ACKNOWLEDGE, "") : shared, character.replace(`- Hinglish in ${input.hindi_script}:`, "- Hinglish:")].join("\n\n");
  const values: Record<string, string> = {
    character_name: NAMES[input.character],
    address: input.address,
    user_name: input.user_name,
    humour: input.humour,
    hindi_script: input.hindi_script,
    date: input.date,
    time: input.time,
    time_zone: input.time_zone,
    city: input.city,
    device: "pc",
    pc_name: input.pc_name,
    online_or_offline: input.pc_online ? "online" : "offline",
    foreground_app_line: input.foreground_app ? `The app in front is ${input.foreground_app}.` : "",
    plan: input.plan,
    minutes_left: String(input.minutes_left),
    memory_facts: input.memory.length > 0 ? input.memory.map((m) => `  - ${m}`).join("\n") : "  (nothing yet)",
    summary: input.summary || "(nothing yet)",
    task_line: input.task || "none",
  };
  const fill = (text: string): string => {
    // With no form of address, keep the rule that names the setting, and drop the word from the example lines.
    const lines = input.address === "" ? text.replaceAll('"{address}"', '""').replaceAll(", {address}", "").replaceAll(" {address}", "") : text;
    return lines.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
      const value = values[name];
      if (value === undefined) throw new Error(`The prompt uses {${name}}, which nothing fills in.`);
      return value;
    });
  };
  return { instructions: fill(rules), context: fill(read("live-context")) };
}
