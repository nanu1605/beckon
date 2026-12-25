/** What the tabs that produce results have in common. */
import { encodeWav, toSamples } from "../src/audio/pcm.ts";
import { OUTPUT_FORMAT, type RunFile, type TurnRecord } from "../src/contract.ts";
import type { SessionChoice } from "./session-form.ts";

/** A name that sorts by date and is safe as a file name. */
export const runId = (startedAt: Date, kind: string, candidate: string): string =>
  `${startedAt.toISOString().slice(0, 19).replaceAll(/[-:]/g, "").replace("T", "-")}-${kind}-${candidate}`;

export function runFile(
  about: Pick<RunFile, "id" | "kind" | "recordings">, startedAt: Date, endedAt: Date, choice: SessionChoice, model: string, records: TurnRecord[],
): RunFile {
  return {
    version: 1,
    ...about,
    candidate: choice.candidate.id,
    model,
    voice: choice.voice,
    character: choice.character,
    turns: choice.turns,
    mode: choice.mode,
    silence_ms: choice.mode === "push-to-talk" ? 0 : choice.silence_ms,
    measured_from: "pc",
    started_at: startedAt.toISOString(),
    ended_at: endedAt.toISOString(),
    records,
  };
}

/** The assistant's sound, as it arrived in pieces, as one WAV file. */
export function replyWav(pieces: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.length;
  }
  return encodeWav(toSamples(all), OUTPUT_FORMAT.sampleRate);
}
