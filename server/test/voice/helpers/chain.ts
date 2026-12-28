import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ActionResult } from "../../../../shared/generated/typescript/protocol.ts";
import { createChain, type Extras } from "../../../src/voice/chain.ts";
import type { FirstWords } from "../../../src/voice/first-words.ts";
import { createOpenRouter } from "../../../src/voice/openrouter.ts";
import type { ToolDefinition, VoiceProvider, VoiceSession, VoiceSessionEvents, VoiceSessionOptions } from "../../../src/voice/provider.ts";
import { type ChainSettings, STANDARD_VOICE, type StepPatience } from "../../../src/voice/settings.ts";
import { type Answer, type Exchange, KEY, type Message, type OpenRouterStandIn, type Script, startOpenRouter } from "../../standins/openrouter.ts";

export const MODELS = STANDARD_VOICE.companies.openrouter;
/** As it is used, with ready-made first words. */
export const WHOLE: ChainSettings = { ...STANDARD_VOICE.chain, voices: MODELS.voices };
/** Most tests are about the parts without them. */
export const PLAIN: ChainSettings = { ...WHOLE, say_when_done: [], first_words: Object.fromEntries(["english", "hindi"].map((language) => [language, { request: [], question: [], personal: [], talk: [], go_on: [], look_up: [], thanks: [], approval: [] }])) as unknown as FirstWords };
interface Action { id: string; tier: string; description: string; parameters: { properties?: Record<string, { enum?: string[] }> } }
export const ACTIONS = (JSON.parse(readFileSync(new URL("../../../../shared/actions/catalogue.json", import.meta.url), "utf8")) as { actions: Action[] }).actions;
export const TOOLS: ToolDefinition[] = ACTIONS.map(({ id, description, parameters }) => ({ name: id.replaceAll(".", "_"), description, parameters }));
export const DONE: ActionResult = { ok: true, code: "done", summary: "Chrome is open.", data: {}, undo_id: null };
export const FAILED: ActionResult = { ok: false, code: "not_found", summary: "There is no such app.", data: {}, undo_id: null };
export const forever = (): Promise<never> => new Promise(() => {});

/** Waits for something that is about to happen, and fails rather than hang when it does not. */
export const until = async (what: string, happened: () => boolean): Promise<void> => {
  for (let waited = 0; waited < 4_000; waited += 1) {
    if (happened()) return;
    await sleep(1);
  }
  assert.fail(`This never happened: ${what}`);
};
export const allRequestsOver = (server: OpenRouterStandIn): Promise<void> => until("every request is over", () => !server.calls.some((call) => call.running));

export interface Events {
  all: { name: keyof VoiceSessionEvents; args: unknown[] }[];
  names(): string[];
  of<E extends keyof VoiceSessionEvents>(name: E): VoiceSessionEvents[E][];
  until(name: keyof VoiceSessionEvents, count?: number): Promise<void>;
  sound(ready?: boolean): Int16Array;
  finals(): string[];
}
export const listen = (voice: VoiceSession): Events => {
  const all: Events["all"] = [];
  for (const name of ["audio", "user-transcript", "assistant-transcript", "tool-call", "turn-end", "usage", "error"] as const) voice.on(name, (...args) => { all.push({ name, args }); });
  const of = <E extends keyof VoiceSessionEvents>(name: E): VoiceSessionEvents[E][] => all.filter((event) => event.name === name).map((event) => event.args as VoiceSessionEvents[E]);
  return {
    all, of,
    names: () => all.map((event) => event.name).filter((name, i, names) => name !== names[i - 1]),
    until: (name, count = 1) => until(`${name}, ${count} time(s)`, () => of(name).length >= count),
    sound: (ready) => new Int16Array(new Uint8Array(Buffer.concat(of("audio").filter(([, was]) => ready === undefined || was === ready).map(([piece]) => piece))).buffer),
    finals: () => of("assistant-transcript").filter(([, final]) => final).map(([text]) => text),
  };
};

export interface More {
  settings?: Partial<ChainSettings>;
  options?: Partial<VoiceSessionOptions>;
  patience?: Partial<Record<"hear" | "think" | "speak", StepPatience>> & { silent_ms?: number };
  models?: typeof MODELS;
  settling?: { againMs: number; limitMs: number };
  extras?: Extras;
  /** Another conversation of the same provider. */
  provider?: VoiceProvider;
}
/** Quicker than in real use, and far from the time that anything here takes. */
const PATIENCE = { connect_ms: 3_000, hear: { again_after_ms: 1_500, give_up_after_ms: 4_000 }, think: { again_after_ms: 1_500, give_up_after_ms: 4_000 }, speak: { again_after_ms: 1_500, give_up_after_ms: 4_000 }, silent_ms: 4_000 };

export const connectTo = (server: { url: string }, { settings, patience, models = MODELS, settling = { againMs: 10, limitMs: 3_000 }, extras = {} }: More = {}, key = KEY): VoiceProvider =>
  createChain("openrouter", createOpenRouter({ key, url: server.url }, models, { settling, ...(extras.log ? { log: extras.log } : {}) }), { ...PLAIN, ...settings, patience: { ...PATIENCE, ...patience } }, extras);

export const OPTIONS: VoiceSessionOptions = { instructions: "You are Sterling.", context: "", history: [], voice: MODELS.voices.sterling, address: "", tools: TOOLS };

export interface Opened { server: OpenRouterStandIn; provider: VoiceProvider; voice: VoiceSession; events: Events }
/** Connects to a stand-in. Whatever a request did wrong fails the test at its end. */
export const open = async (t: TestContext, script: Script, more: More = {}): Promise<Opened> => {
  const server = await startOpenRouter(script);
  const provider = more.provider ?? connectTo(server, more);
  const voice = await provider.connect({ ...OPTIONS, ...more.options });
  t.after(async () => {
    await voice.close();
    await server.close();
    assert.deepEqual(server.problems, []);
  });
  return { server, provider, voice, events: listen(voice) };
};

/** The microphone: samples that count up, so that a lost or doubled piece shows. */
export const microphone = (from: number, ms: number): Int16Array => Int16Array.from({ length: ms * 16 }, (_, i) => (from + i) % 30_000);
export const speak = (voice: VoiceSession, ms = 1_000, from = 0, quiet = false): void => {
  const samples = microphone(from, ms);
  for (let at = 0; at < samples.length; at += 320) voice.sendAudio(new Uint8Array(samples.slice(at, at + 320).buffer), quiet);
};
/** Nobody speaks. The app says so. */
export const pause = (voice: VoiceSession, ms = 200): void => { for (let at = 0; at < ms; at += 20) voice.sendAudio(new Uint8Array(640), true); };
export const sayAndCommit = (voice: VoiceSession): void => {
  speak(voice);
  voice.commitUserTurn();
};
export const joined = (...parts: Int16Array[]): Int16Array => Int16Array.from(parts.flatMap((part) => [...part]));
/** What was said, without the note on its language. */
export const talk = (call: Exchange): (string | null)[][] =>
  (call.body.messages as Message[]).filter((m) => m.role !== "system").map((m) => [m.role, m.role === "user" ? m.content!.replace(/\n\n\(Language: [^)]+\)$/, "") : m.content]);
export type { Answer };
