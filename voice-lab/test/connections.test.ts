import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadCandidates } from "../src/config.ts";
import { loadCatalogue } from "../src/content/load.ts";
import { toBytes } from "../src/audio/pcm.ts";
import { INPUT_FORMAT, OUTPUT_FORMAT } from "../src/contract.ts";
import { createChainProvider } from "../src/providers/chain.ts";
import { toolDefinitions } from "../src/tools.ts";
import { answered, heard, KEY, silent, speechFor, startOpenRouter } from "./standins/openrouter-server.ts";

/** Longer than Node keeps an idle connection by itself. */
const PAUSE_MS = 4600;

test("the backup chain opens its connections before the first turn, and they last until the next one", async (t) => {
  const reply = answered(["Certainly, sir. Chrome is open. Shall I open your mail as well?"]);
  const server = await startOpenRouter({ think: [reply, reply, reply], hear: [silent, heard("Open Chrome, please.")] });
  // The first words would be spoken at the same time, over connections of their own.
  const candidate = loadCandidates().find((c) => c.id === "backup-chain")!;
  const { first_words: _, ...options } = candidate.options;
  const provider = createChainProvider({ ...candidate, options }, { OPENROUTER_API_KEY: KEY, OPENROUTER_BASE_URL: server.url });
  const voice = await provider.connect({
    instructions: "You are Sterling.", voice: "gemini:Charon", tools: toolDefinitions(loadCatalogue()),
    inputFormat: INPUT_FORMAT, outputFormat: OUTPUT_FORMAT, turnDetection: "client",
  });
  t.after(async () => {
    await voice.close();
    await server.close();
  });
  let turns = 0;
  voice.on("turn-end", () => turns++);
  const turn = async (): Promise<void> => {
    const before = turns;
    voice.sendText("Open Chrome.");
    while (turns === before) await sleep(5);
  };

  // The answer to the last of the free questions that open them.
  while (server.calls.some((c) => c.running) || server.calls.length < 4) await sleep(5);
  const ready = server.opened();
  assert.ok(ready >= 3, `only ${ready} open before the first turn`);
  await turn();
  await sleep(PAUSE_MS);
  await turn();
  assert.equal(server.opened(), ready, "no step of a turn has to wait for a new connection");
  assert.equal(server.of("key").length, 4, "nothing more is asked while they are open");

  // Somebody who stops to think in the middle of a sentence. What was begun in that pause is broken off, and
  // its connection with it. A new one is opened while the person still speaks.
  const say = (samples: Int16Array): void => {
    for (let at = 0; at < samples.length; at += 320) voice.sendAudio(toBytes(samples.subarray(at, at + 320)));
  };
  const words = speechFor("Open Chrome, please.", INPUT_FORMAT.sampleRate);
  say(words);
  say(new Int16Array(3200));
  await server.arrived("hear", 1);
  say(words);
  await server.arrived("key", 5);
  while (server.calls.some((c) => c.running)) await sleep(5);
  assert.equal(server.opened(), ready + 1);
  say(new Int16Array(3200));
  voice.commitUserTurn();
  const before = turns;
  while (turns === before) await sleep(5);
  assert.equal(server.of("hear").length, 2);
  assert.equal(server.opened(), ready + 1, "nor does the rest of that turn");
  assert.deepEqual(server.problems, []);
});
