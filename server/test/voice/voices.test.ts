import assert from "node:assert/strict";
import { test } from "node:test";
import { createLog } from "../../src/lib/log.ts";
import { type ErrorKind, VoiceFailure } from "../../src/voice/provider.ts";
import { STANDARD_VOICE } from "../../src/voice/settings.ts";
import { createProvider, createVoices, type Switch, type Voices } from "../../src/voice/voices.ts";
import { heard, KEY, keyInfo, startOpenRouter } from "../standins/openrouter.ts";
import { KEY as TOGETHER_KEY, startTogether } from "../standins/together.ts";
import { createMockVoice, type MockVoice } from "../standins/voice.ts";
import { OPTIONS } from "./helpers/chain.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

interface World {
  voices: Voices;
  main: MockVoice;
  reserve: MockVoice;
  /** What each of them answers to a check and to a summary. Nothing for a good answer. */
  state: { main?: ErrorKind | undefined; reserve?: ErrorKind | undefined };
  switches: Switch[];
  downs: [string, string, boolean][];
  log: { msg: string; code?: string }[];
  /** Lets time go by, with the timer doing its work every five seconds. */
  after(ms: number): Promise<void>;
  speaking(): string;
}
const world = (withReserve = true): World => {
  let clock = 0;
  const state: World["state"] = {};
  const switches: Switch[] = [];
  const downs: World["downs"] = [];
  const log: World["log"] = [];
  const voice = (id: "main" | "reserve"): MockVoice => {
    const answer = (): string => {
      if (state[id]) throw new VoiceFailure(state[id], "test");
      return `written by ${id}`;
    };
    return createMockVoice({ id, check: answer, write: answer });
  };
  const [main, reserve] = [voice("main"), voice("reserve")];
  const voices = createVoices({
    main, reserve: withReserve ? reserve : undefined, settings: STANDARD_VOICE, onSwitch: (change) => switches.push(change), onDown: (...news) => downs.push(news), now: () => clock,
    log: createLog({ write: (line: string) => { log.push(JSON.parse(line) as { msg: string }); } }),
  });
  return {
    voices, main, reserve, state, switches, downs, log,
    async after(ms) {
      for (const end = clock + ms; clock < end;) {
        clock = Math.min(end, clock + 5 * SECOND);
        await voices.look();
      }
    },
    speaking() {
      const choice = voices.pick();
      return choice === "down" ? "down" : `${choice.provider.id}${choice.backup ? " as backup" : ""}`;
    },
  };
};
const failed = (kind: ErrorKind): { ok: false; kind: ErrorKind } => ({ ok: false, kind });
const good = { ok: true, answerMs: 3 * SECOND } as const;
const slow = { ok: true, answerMs: 7 * SECOND } as const;

test("two failures in a row bring in the reserve, one between good turns does not", () => {
  const { voices, switches, speaking } = world();
  assert.equal(speaking(), "main");
  for (const result of [failed("timeout"), good, failed("network"), good, failed("rate_limit")]) voices.report("main", result);
  assert.equal(speaking(), "main");
  // Nobody spoke, or the request itself was not wanted: that says nothing about the company, neither good nor bad.
  voices.report("main", failed("nothing_heard"));
  voices.report("main", failed("refused"));
  assert.equal(speaking(), "main");
  voices.report("main", failed("protocol"));
  assert.equal(speaking(), "reserve as backup");
  assert.deepEqual(switches, [{ from: "main", to: "reserve", because: "failures" }]);
  // A turn that had begun with the main one ends late, and changes nothing.
  voices.report("main", failed("timeout"));
  voices.report("main", failed("timeout"));
  assert.equal(switches.length, 1);
});

test("a refused key, spent money and an outage bring it in at once", () => {
  for (const kind of ["auth", "quota", "outage"] as const) {
    const { voices, switches, speaking } = world();
    voices.report("main", failed(kind));
    assert.equal(speaking(), "reserve as backup");
    assert.deepEqual(switches, [{ from: "main", to: "reserve", because: kind }]);
  }
});

test("three slow answers in a row bring it in, and the main one is still good enough if the reserve fails", () => {
  const { voices, switches, speaking } = world();
  for (const result of [slow, slow, good, slow, slow]) voices.report("main", result);
  assert.equal(speaking(), "main");
  voices.report("main", slow);
  assert.equal(speaking(), "reserve as backup");
  // When both are slow, it is not better over there.
  for (let i = 0; i < 6; i += 1) voices.report("reserve", slow);
  assert.equal(speaking(), "reserve as backup");
  voices.report("reserve", failed("outage"));
  assert.equal(speaking(), "main");
  assert.deepEqual(switches.map(({ to, because }) => [to, because]), [["reserve", "slow"], ["main", "outage"]]);
});

test("the main one is asked every two minutes, and comes back when it has been healthy for five", async () => {
  const { voices, main, reserve, state, switches, after, speaking, log } = world();
  state.main = "outage";
  voices.report("main", failed("outage"));
  await after(1 * SECOND);
  const before = main.checks;
  await after(9 * MINUTE);
  assert.ok(main.checks - before >= 4 && main.checks - before <= 5, `${main.checks - before} checks in 9 minutes`);
  assert.ok(reserve.checks >= 17, "the one that speaks is asked every half a minute");
  state.main = undefined;
  await after(4 * MINUTE);
  // One failure on the way begins the five minutes anew.
  state.main = "timeout";
  await after(2 * MINUTE);
  state.main = undefined;
  await after(2 * MINUTE);
  const healthy = main.checks;
  await after(3 * MINUTE);
  assert.equal(speaking(), "reserve as backup");
  await after(4 * MINUTE);
  assert.equal(speaking(), "main");
  assert.ok(main.checks - healthy >= 3);
  assert.deepEqual(switches.at(-1), { from: "reserve", to: "main", because: "healthy" });
  assert.deepEqual(log.filter(({ msg }) => msg === "voice.switched").map(({ code }) => code), ["reserve.outage", "main.healthy"]);
});

test("a health check finds out as well, before anybody has to notice", async () => {
  const { state, switches, after, speaking, main } = world();
  await after(1 * MINUTE);
  assert.ok(main.checks >= 2);
  state.main = "timeout";
  await after(30 * SECOND);
  assert.equal(speaking(), "main", "once is not enough for this");
  await after(30 * SECOND);
  assert.equal(speaking(), "reserve as backup");
  assert.deepEqual(switches, [{ from: "main", to: "reserve", because: "failures" }]);
});

test("a good turn takes the place of a health check", async () => {
  const { voices, main, reserve, after } = world();
  await after(5 * SECOND);
  const before = [main.checks, reserve.checks];
  for (let i = 0; i < 12; i += 1) {
    voices.report("main", good);
    await after(10 * SECOND);
  }
  assert.equal(main.checks, before[0]);
  assert.ok(reserve.checks >= before[1]! + 3);
});

test("when both are down it says so, and whichever works first speaks", async () => {
  const { voices, state, switches, after, speaking, log } = world();
  [state.main, state.reserve] = ["outage", "quota"];
  await after(5 * SECOND);
  assert.equal(speaking(), "down");
  await after(2 * MINUTE);
  assert.equal(speaking(), "down");
  state.reserve = undefined;
  await after(30 * SECOND);
  assert.equal(speaking(), "reserve as backup");
  voices.report("reserve", failed("auth"));
  assert.equal(speaking(), "down");
  // Nobody speaks, so the main one is asked every half a minute again and need not prove itself for long.
  state.main = undefined;
  await after(30 * SECOND);
  assert.equal(speaking(), "main");
  assert.equal(switches.length, 2);
  assert.deepEqual(log.filter(({ msg }) => msg === "voice.down").map(({ code }) => code), ["main.outage", "reserve.quota", "reserve.auth"]);
});

test("without a reserve the main one stays, whatever happens, and the log says so once", async () => {
  const { voices, state, switches, after, speaking, log } = world(false);
  state.main = "outage";
  voices.report("main", failed("auth"));
  for (let i = 0; i < 5; i += 1) voices.report("main", slow);
  await after(5 * MINUTE);
  assert.equal(speaking(), "main");
  assert.deepEqual(switches, []);
  assert.equal(log.filter(({ msg }) => msg === "voice.no_reserve").length, 1);
  await assert.rejects(voices.write("Sum it up.", "a talk"), { kind: "outage" });
});

test("the owner hears of a reserve that does not work, and of a silence, but not twice", async () => {
  const both = world();
  both.state.reserve = "quota";
  await both.after(2 * MINUTE);
  assert.deepEqual([both.speaking(), both.downs], ["main", [["reserve", "quota", false]]]);
  both.voices.report("main", failed("outage"));
  assert.deepEqual([both.speaking(), both.downs.slice(1), both.switches], ["down", [["main", "outage", true]], []]);

  const alone = world(false);
  alone.voices.report("main", failed("auth"));
  alone.voices.report("main", failed("auth"));
  assert.deepEqual(alone.downs, [["main", "auth", true]]);
});

test("a summary is written by whoever speaks, and by the other one if that fails", async () => {
  const { voices, state, main, speaking } = world();
  assert.deepEqual([(await voices.write("Sum it up.", "a talk")).provider, main.writes], ["main", [{ instructions: "Sum it up.", text: "a talk" }]]);
  state.main = "timeout";
  const { text, provider } = await voices.write("Sum it up.", "a talk");
  assert.deepEqual([text, provider, speaking()], ["written by reserve", "reserve", "main"]);
  // It counts like a turn.
  await voices.write("Sum it up.", "a talk");
  assert.deepEqual([speaking(), (await voices.write("Sum it up.", "a talk")).provider, main.writes.length], ["reserve as backup", "reserve", 3]);
  state.reserve = "quota";
  await assert.rejects(voices.write("Sum it up.", "a talk"), VoiceFailure);
});

test("the timer looks after them by itself, and somebody who fails to take the news does no harm", async () => {
  const main = createMockVoice({ id: "openrouter", check: () => { throw new VoiceFailure("outage", "test"); } });
  const reserve = createMockVoice({ id: "together" });
  const lines: string[] = [];
  const voices = createVoices({ main, reserve, settings: STANDARD_VOICE, log: createLog({ write: (line: string) => { lines.push(line); } }), onSwitch: () => { throw new Error("no database"); } });
  voices.start();
  voices.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  voices.stop();
  assert.deepEqual([main.checks, reserve.checks], [1, 1]);
  assert.deepEqual(voices.pick(), { provider: reserve, backup: true });
  assert.ok(lines.some((line) => line.includes("voice.switch_not_told")));
  assert.deepEqual([voices.voiceId("openrouter", "sterling"), voices.voiceId("together", "vesper")], ["bm_george~hm_omega(1)+bm_george(9)", "bf_isabella~hf_alpha(1)+bf_isabella(9)"]);
});

test("each company is set up from the settings and a key", async (t) => {
  const [one, two] = [await startOpenRouter({ key: keyInfo(5), hear: [heard("Hello")] }), await startTogether({})];
  t.after(() => Promise.all([one.close(), two.close()]));
  for (const [company, key, server] of [["openrouter", KEY, one], ["together", TOGETHER_KEY, two]] as const) {
    const provider = createProvider(company, STANDARD_VOICE, { key, url: server.url });
    assert.equal(provider.id, company);
    await (await provider.connect(OPTIONS)).close();
    await assert.rejects(createProvider(company, STANDARD_VOICE, { key: "wrong", url: server.url }).connect(OPTIONS), { kind: "auth" });
    assert.deepEqual(server.problems, []);
  }
});
