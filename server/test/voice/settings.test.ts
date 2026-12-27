import assert from "node:assert/strict";
import { test } from "node:test";
import { readVoiceSettings, STANDARD_VOICE } from "../../src/voice/settings.ts";

test("the standard settings are right, also after a way through the database", () => {
  assert.deepEqual(readVoiceSettings(JSON.parse(JSON.stringify(STANDARD_VOICE))), STANDARD_VOICE);
  assert.deepEqual([STANDARD_VOICE.main, STANDARD_VOICE.reserve], ["openrouter", "together"]);
  assert.deepEqual(readVoiceSettings({ ...STANDARD_VOICE, reserve: null }).reserve, null);
  assert.doesNotMatch(JSON.stringify(STANDARD_VOICE), /heygen/i);
});

test("whatever is wrong in them is named with its place, and nothing crashes later", () => {
  const wrong = (change: (settings: any) => void): string => {
    const settings = JSON.parse(JSON.stringify(STANDARD_VOICE));
    change(settings);
    try { readVoiceSettings(settings); } catch (error) { return (error as Error).message.replace("The settings of the voice are wrong: ", ""); }
    return "nothing";
  };
  for (const [change, message] of [
    [(v) => { delete v.main; }, "voice.main is missing"], [(v) => { v.main = "other"; }, 'voice.main is "other", which voice.companies does not have'], [(v) => { v.reserve = "openrouter"; }, "voice.reserve is the same company as voice.main"],
    [(v) => { v.companies.openrouter.think.hosts[1] = 5; }, "voice.companies.openrouter.think.hosts.1 must be string"], [(v) => { v.companies.openrouter.hear.again.model = ""; }, "voice.companies.openrouter.hear.again.model must NOT have fewer than 1 characters"],
    [(v) => { v.companies.together.voices.sterling = "George (British)"; }, /^voice\.companies\.together\.voices\.sterling must match pattern/], [(v) => { v.chain.first_words.hindi.request = ["{name}"]; }, /^voice\.chain\.first_words\.hindi\.request\.0 must match pattern/],
    [(v) => { v.chain.patience.think.again_after_ms = 9_000; }, "voice.chain.patience.think gives up before it asks again"], [(v) => { v.switching.check_ms = "often"; }, "voice.switching.check_ms must be integer"],
    [(v) => { v.extra = 1; v.chain.patience.hear.often = 1; }, "voice.extra is not known; voice.chain.patience.hear.often is not known"], [(v) => { v.companies = null; }, "voice.companies must be object"],
  ] as [(settings: any) => void, string | RegExp][]) typeof message === "string" ? assert.equal(wrong(change), message) : assert.match(wrong(change), message);
  for (const value of [undefined, null, 5, "openrouter", []]) assert.throws(() => readVoiceSettings(value), { message: "The settings of the voice are wrong: voice must be object" });
  // A part that is left out on purpose is not wrong.
  const { hosts: _, ...think } = STANDARD_VOICE.companies.openrouter.think;
  const { again: __, ...hear } = STANDARD_VOICE.companies.openrouter.hear;
  assert.doesNotThrow(() => readVoiceSettings({ ...STANDARD_VOICE, companies: { ...STANDARD_VOICE.companies, openrouter: { ...STANDARD_VOICE.companies.openrouter, think, hear } } }));
});
