import assert from "node:assert/strict";
import { test } from "node:test";
import { checkVoice } from "../../src/check-keys.ts";
import { createLog } from "../../src/lib/log.ts";
import type { ProviderUsage } from "../../src/voice/provider.ts";
import { readVoiceSettings, STANDARD_VOICE } from "../../src/voice/settings.ts";
import { startVoices, withChanges } from "../../src/voice/start.ts";
import type { Voices } from "../../src/voice/voices.ts";
import { startServer, wait } from "../helpers/server.ts";
import { Talker } from "../helpers/talk.ts";
import { answered, heard, KEY, keyInfo, refused, startOpenRouter } from "../standins/openrouter.ts";
import { KEY as TOGETHER_KEY, startTogether } from "../standins/together.ts";

const quiet = createLog({ write: () => undefined });
/** A check asks for a tiny piece of each step, so every script begins with the answers to one. */
const [LISTENS, THINKS] = [heard(""), answered(["Yes."])];
const usage = { writeCost: async (): Promise<number> => 0 };

test("the owner's changes take the place of the standard, and only there", () => {
  const changed = withChanges(STANDARD_VOICE, { chain: { hear_after_ms: 200 }, companies: { openrouter: { think: { hosts: ["deepinfra"] } } } }) as typeof STANDARD_VOICE;
  assert.deepEqual(changed.companies.openrouter.think, { ...STANDARD_VOICE.companies.openrouter.think, hosts: ["deepinfra"] });
  assert.deepEqual([changed.chain.hear_after_ms, changed.chain.patience, changed.main], [200, STANDARD_VOICE.chain.patience, "openrouter"]);
  assert.deepEqual(withChanges(STANDARD_VOICE, {}), STANDARD_VOICE);
  assert.throws(() => readVoiceSettings(withChanges(STANDARD_VOICE, { chain: { hear_after_ms: "soon" } })), /voice\.chain\.hear_after_ms/);
});

test("a slip in the owner's changes is told, and the server starts all the same, with the standard", () => {
  const [wrong, lines]: string[][] = [[], []];
  const voices = startVoices({ changes: { chain: { hear_after: 200 } }, keys: { openrouter: KEY }, log: createLog({ write: (line: string) => { lines!.push(line); } }), usage, addresses: { openrouter: "http://127.0.0.1:1" }, onWrongSettings: (what) => { wrong!.push(what); } })!;
  voices.stop();
  assert.equal(voices.voiceId("openrouter", "sterling"), STANDARD_VOICE.companies.openrouter.voices.sterling);
  assert.match(wrong!.join(), /voice\.chain\.hear_after is not known/);
  assert.ok(lines!.some((line) => line.includes("voice.settings_wrong")));
});

test("without a key for the main company there is no voice, and without one for the reserve there is no reserve", () => {
  assert.equal(startVoices({ changes: {}, keys: { together: TOGETHER_KEY }, log: quiet, usage }), undefined);
  const lines: string[] = [];
  startVoices({ changes: {}, keys: { openrouter: KEY }, log: createLog({ write: (line: string) => { lines.push(line); } }), usage, addresses: { openrouter: "http://127.0.0.1:1" } })!.stop();
  assert.ok(lines.some((line) => line.includes("voice.no_reserve")));
});

test("the check of the keys says what is wrong with them", async () => {
  const noMoney = refused(402, "Insufficient credits", { limit_source: "openrouter_credits" });
  const good = await startOpenRouter({ hear: [LISTENS], think: [THINKS] });
  const empty = await startOpenRouter({ key: keyInfo(0), hear: [noMoney, noMoney], think: [noMoney, noMoney] });
  const other = await startTogether({ hear: [LISTENS], think: [THINKS] });
  try {
    assert.equal(await checkVoice("openrouter", KEY, good.url), "works");
    assert.match(await checkVoice("openrouter", "sk-or-v1-wrong", good.url), /does not know this key/);
    assert.match(await checkVoice("openrouter", KEY, empty.url), /no money left/);
    assert.equal(await checkVoice("together", TOGETHER_KEY, other.url), "works");
    assert.match(await checkVoice("together", "tgp_wrong", other.url), /does not know this key/);
    assert.match(await checkVoice("together", TOGETHER_KEY, "http://127.0.0.1:1"), /can't be reached/);
    assert.equal(await checkVoice("together", undefined), "missing");
  } finally { await Promise.all([good.close(), empty.close(), other.close()]); }
});

test("everything together: somebody speaks, both companies do their part, and the costs are written down", async () => {
  const openRouter = await startOpenRouter({ hear: [LISTENS, heard("क्या हाल है?"), heard("What time is it?")], think: [THINKS, answered(["सब ठीक है, sir।"]), refused(402, "Insufficient credits", { limit_source: "openrouter_credits" }), refused(402, "Insufficient credits", { limit_source: "openrouter_credits" })] });
  const together = await startTogether({ hear: [LISTENS, heard("What time is it?")], think: [THINKS, answered(["It is four o'clock."])] });
  const spent: [string, ProviderUsage][] = [];
  const switches: string[] = [];
  const settings = startVoices({
    changes: {}, keys: { openrouter: KEY, together: TOGETHER_KEY }, log: quiet, addresses: { openrouter: openRouter.url, together: together.url },
    usage: { writeCost: async (_user, _turn, _kind, company, used) => { spent.push([company, used]); return 0; } }, onSwitch: ({ from, to, because }) => { switches.push(`${from} ${to} ${because}`); },
  }) as Voices;
  const server = await startServer({}, { voices: settings });
  try {
    const me = await Talker.on(server, "together@example.com");
    // The first check of both comes before anybody speaks, so that each answer goes to the right question.
    const checked = (): boolean => [openRouter, together].every((company) => company.of("hear").length > 0 && company.of("think").length > 0);
    while (!checked()) await wait(10);
    await me.ready();
    me.say();
    await me.replied();
    // The user reads Hindi in the letters in which people type it.
    const captions = me.line.received.filter((message) => message.type === "caption" && message.final).map((message) => (message.type === "caption" ? `${message.who}: ${message.text}` : ""));
    assert.deepEqual(captions, ["user: Kya haal hai?", "assistant: Sab theek hai, sir."], me.kinds().join("\n"));
    assert.ok(me.heardMs() > 0, "and hears something");

    // The money at the first company is used up in the middle of the next turn. The second one answers it, and the user is told once.
    me.say();
    await me.replied();
    const last = me.line.received.findLast((message) => message.type === "caption" && message.who === "assistant" && message.final);
    assert.ok(last?.type === "caption" && last.text.endsWith("It is four o'clock."), me.kinds().join("\n"));
    assert.deepEqual(me.line.received.filter((message) => message.type === "notice").map((message) => message.type === "notice" && message.kind), ["backup_voice"]);
    assert.deepEqual(switches, ["openrouter together quota"]);
    assert.deepEqual([...openRouter.problems, ...together.problems], []);

    await wait(100);
    const { rows } = await server.database.query<{ provider: string; model: string; cost_inr: string }>("SELECT DISTINCT provider, model FROM usage_events WHERE cost_inr > 0 AND user_id IS NOT NULL ORDER BY provider, model");
    assert.deepEqual(rows.map(({ provider, model }) => `${provider} ${model}`), [
      "openrouter deepseek/deepseek-v4.1-flash", "openrouter hexgrad/kokoro-82m@together", "openrouter microsoft/mai-transcribe-2.5",
      "together deepseek-ai/DeepSeek-V4.1-Flash", "together hexgrad/Kokoro-82M",
    ], "the words of the second turn were known already, so nobody had to write them down again");
    // Every model that can be asked has a price.
    const { openrouter, together: other } = STANDARD_VOICE.companies;
    const models = [openrouter.hear.model, openrouter.hear.again!.model, openrouter.think.model, openrouter.speak.model, `${openrouter.speak.model}@${openrouter.speak.hindi_host}`, other.hear.model, other.think.model, other.speak.model];
    const { rows: priced } = await server.database.query<{ model: string }>("SELECT model FROM price_table");
    assert.deepEqual(models.filter((model) => !priced.some((row) => row.model === model)), []);
    assert.ok(spent.some(([company, { characters }]) => company === "openrouter" && (characters ?? 0) > 0), "the ready-made words and the health checks are paid for too, by nobody in particular");
    me.close();
  } finally {
    settings.stop();
    await server.stop();
    await Promise.all([openRouter.close(), together.close()]);
  }
});
