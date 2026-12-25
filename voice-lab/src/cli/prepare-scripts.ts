/** Makes the spoken lines of the two scripted conversations, once, with a computer voice. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { encodeWav, resample, toSamples } from "../audio/pcm.ts";
import { findSpeech } from "../audio/speech.ts";
import { loadPrices } from "../config.ts";
import { loadCommands } from "../content/load.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../contract.ts";
import { costUsd, toInr } from "../cost.ts";
import { inr } from "../limits.ts";
import { ChainError, explain, OpenRouter } from "../providers/chain/openrouter.ts";
import { soundReader } from "../providers/chain/sound.ts";
import { noUsage } from "../providers/emitter.ts";
import { Problem, type Io } from "./lab.ts";
import { lineFile, loadSessions, type Speaker } from "./sessions.ts";

export const PREPARE_USAGE = `prepare-scripts: make the spoken lines for the chat and the long session of the cost command.

Needs OPENROUTER_API_KEY. The lines are kept in the lab's data folder, so this is needed only once.
A line that is changed in cost-sessions.yaml is made again the next time.`;

/** How long to wait before another try, when OpenRouter is busy. */
const WAITS_MS = [5_000, 20_000, 60_000];
const TOKENS_A_SECOND = 25;

export async function prepareScripts(args: string[], io: Io, waits: number[] = WAITS_MS): Promise<void> {
  parseArgs({ args, options: {} });
  const { speaker, sessions } = loadSessions(loadCommands());
  const lines = [...sessions.chat.lines, ...sessions.long.lines];
  const missing = lines.filter((line) => !existsSync(lineFile(io.env, speaker, line)));
  if (missing.length === 0) return io.say(`All ${lines.length} lines have been spoken already. There is nothing to do.`);
  if (!io.env.OPENROUTER_API_KEY?.trim()) {
    throw new Problem(
      `OPENROUTER_API_KEY is not set, so the ${missing.length} missing lines cannot be spoken. `
        + "Set it to a key from openrouter.ai/settings/keys, then run this again.",
    );
  }

  let api: OpenRouter;
  try {
    api = new OpenRouter(io.env);
  } catch (error) {
    throw new Problem((error as ChainError).message);
  }
  io.say(`${missing.length} lines to speak with ${speaker.model}. This takes a few minutes.`);
  let spoken = 0;
  let samples = 0;
  for (const line of missing) {
    if (io.signal.aborted) break;
    const sound = await speak(api, speaker, line, waits).catch((error: ChainError) => {
      throw new Problem(`Line ${lines.indexOf(line) + 1} could not be spoken. ${error.message} The ${spoken} lines made so far are kept, so run this again to go on.`);
    });
    const path = lineFile(io.env, speaker, line);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, encodeWav(sound, INPUT_FORMAT.sampleRate));
    spoken++;
    samples += sound.length;
    if (spoken % 20 === 0) io.say(`${spoken} of ${missing.length}`);
  }

  const seconds = samples / INPUT_FORMAT.sampleRate;
  const prices = loadPrices();
  const usage = { ...noUsage(speaker.model), output: { text: 0, audio: seconds * TOKENS_A_SECOND } };
  const money = prices.models[speaker.model] ? `, about ${inr(toInr(costUsd(usage, prices), prices))}` : "";
  const next = spoken < missing.length ? "Run this again for the rest." : "The cost command can use them now.";
  io.say(`${spoken} lines are ready: ${Math.round(seconds)} seconds of speech${money}. ${next}`);
}

/** One line as 16 kHz samples. Fails only with a `ChainError`, whose message is safe to show. */
async function speak(api: OpenRouter, { model, voice, instructions }: Speaker, line: string, waits: number[]): Promise<Int16Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await api.send("/audio/speech", AbortSignal.timeout(60_000), { model, voice, instructions, input: line, response_format: "pcm" });
      const read = soundReader(response.headers.get("content-type"));
      const pieces: Uint8Array[] = [];
      for await (const piece of response.body!) pieces.push(read(piece));
      pieces.push(read(null));
      const sound = resample(toSamples(Buffer.concat(pieces)), OUTPUT_FORMAT.sampleRate, INPUT_FORMAT.sampleRate);
      if (!findSpeech(sound, INPUT_FORMAT.sampleRate).found) throw new ChainError("protocol", "no_speech", "OpenRouter sent no speech for it.");
      return sound;
    } catch (error) {
      const reason = explain(error);
      const mayPass = ["rate_limit", "timeout", "network"].includes(reason.kind) || /^(5\d\d|no_speech)$/.test(reason.code);
      const wait = waits[attempt];
      if (!mayPass || wait === undefined) throw reason;
      await sleep(wait);
    }
  }
}
