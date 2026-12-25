/** Reads cost-sessions.yaml, and finds the spoken lines that prepare-scripts has made. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { decodeWav } from "../audio/pcm.ts";
import { findSpeech } from "../audio/speech.ts";
import type { Clip } from "../client/driver.ts";
import type { Env } from "../config.ts";
import type { CommandSet } from "../content/types.ts";
import { dataDir, Problem } from "./lab.ts";

export interface Speaker {
  model: string;
  voice: string;
  instructions: string;
}
interface Script {
  minutes: number;
  lines: string[];
}
export interface Sessions {
  /** How long a person waits after the reply. */
  pause_ms: number;
  speaker: Speaker;
  sessions: { commands: { ids: string[] }; chat: Script; long: Script };
}

const PATH = fileURLToPath(new URL("../../cost-sessions.yaml", import.meta.url));

export function loadSessions(commands: CommandSet, path: string = PATH): Sessions {
  let file: Sessions;
  try {
    file = parse(readFileSync(path, "utf8")) as Sessions;
  } catch (error) {
    const [first] = (error as Error).message.split("\n");
    throw new Problem(`cost-sessions.yaml cannot be read. ${first} A line with a colon in it has to be in quotes.`);
  }
  const { sessions } = file;
  const unknown = sessions.commands.ids.filter((id) => !commands.commands.some((c) => c.id === id));
  if (unknown.length > 0) throw new Problem(`cost-sessions.yaml names commands that are not in commands.yaml: ${unknown.join(", ")}.`);
  for (const [name, script] of [["chat", sessions.chat], ["long", sessions.long]] as const) {
    if (!(script.minutes > 0) || !script.lines.every((line) => typeof line === "string" && line.trim() !== "")) {
      throw new Problem(`cost-sessions.yaml: ${name} needs its minutes and a list of lines. A line with a colon in it has to be in quotes.`);
    }
  }
  return file;
}

/** Named after what is said and how, so a changed line is made again and all others are kept. */
export function lineFile(env: Env, speaker: Speaker, line: string): string {
  const name = createHash("sha256").update(JSON.stringify([speaker.model, speaker.voice, speaker.instructions, line])).digest("hex").slice(0, 16);
  return join(dataDir(env), "scripts", `${name}.wav`);
}

/** The spoken lines of a script. All of them are read before a paid session starts. */
export function spokenLines(env: Env, speaker: Speaker, lines: string[]): Clip[] {
  const paths = lines.map((line) => lineFile(env, speaker, line));
  const missing = paths.filter((path) => !existsSync(path)).length;
  if (missing > 0) throw new Problem(`${missing} of ${lines.length} lines have not been spoken yet. Run prepare-scripts first. It needs an OpenRouter key, once.`);
  return paths.map((path) => {
    const { samples, rate } = decodeWav(readFileSync(path));
    const span = findSpeech(samples, rate);
    if (!span.found) throw new Problem(`There is no speech in ${path}. Delete the file and run prepare-scripts again.`);
    return { samples, speech_start_ms: span.start_ms, speech_end_ms: span.end_ms };
  });
}
