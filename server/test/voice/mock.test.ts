import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import { VoiceFailure, type VoiceSession, type VoiceSessionEvents, type VoiceSessionOptions } from "../../src/voice/provider.ts";
import { createMockVoice, type MockVoice, msOf, type Script, toneOf, usageOf } from "../standins/voice.ts";

const options: VoiceSessionOptions = { instructions: "You are Sterling.", context: "", history: [], voice: "any", address: "sir", tools: [] };
const done: ActionResult = { ok: true, code: "done", summary: "Chrome is open.", data: {}, undo_id: null };
const forever = (): Promise<never> => new Promise(() => {});

interface Heard { name: keyof VoiceSessionEvents; args: unknown[] }
const listen = (session: VoiceSession): { events: Heard[]; until: (name: keyof VoiceSessionEvents, count?: number) => Promise<void> } => {
  const events: Heard[] = [];
  for (const name of ["audio", "user-transcript", "assistant-transcript", "tool-call", "turn-end", "usage", "error"] as const) session.on(name, (...args) => { events.push({ name, args }); });
  return { events, until: async (name, count = 1) => {
    for (let tries = 0; events.filter((e) => e.name === name).length < count; tries += 1) {
      assert.ok(tries < 2_000, `${name} never came`);
      await sleep(1);
    }
  } };
};
const open = async (script: Script): Promise<{ voice: MockVoice; session: VoiceSession } & ReturnType<typeof listen>> => {
  const voice = createMockVoice(script);
  const session = await voice.connect(options);
  return { voice, session, ...listen(session) };
};
const speak = (session: VoiceSession, ms: number, quiet = false): void => { for (let at = 0; at < ms; at += 20) session.sendAudio(new Uint8Array(640), quiet); };
const without = (events: Heard[], ...names: string[]): unknown[][] => events.filter((e) => !names.includes(e.name)).map(({ name, args }) => [name, ...args]);
const sound = (events: Heard[]): Uint8Array => new Uint8Array(Buffer.concat(events.filter((e) => e.name === "audio").map((e) => e.args[0] as Uint8Array)));

test("the mock plays a spoken turn, a typed one and a prompt from its script", async () => {
  const { voice, session, events, until } = await open({ turns: [
    { sofar: ["Is it"], steps: [{ heard: "Is it four?" }, { say: "One moment, sir.", ready: true }, { say: "Yes, it is." }, { usage: usageOf("a", { audio_seconds: 1 }) }, { usage: usageOf("b"), late: true }] },
    [{ say: "Hello." }],
    [{ say: "Good evening, sir." }],
  ] });
  speak(session, 400);
  speak(session, 200, true);
  speak(session, 200);
  assert.deepEqual(without(events), [["user-transcript", "Is it", false]]);
  speak(session, 600, true);
  session.commitUserTurn();
  assert.equal(events.length, 1, "nothing is told before the call has returned");
  await until("usage", 2);
  assert.deepEqual(without(events, "audio"), [
    ["user-transcript", "Is it", false], ["user-transcript", "Is it four?", true], ["assistant-transcript", "One moment, sir.", false],
    ["assistant-transcript", "One moment, sir. Yes, it is.", false], ["usage", usageOf("a", { audio_seconds: 1 })], ["assistant-transcript", "One moment, sir. Yes, it is.", true],
    ["turn-end"], ["usage", usageOf("b")],
  ]);
  const pieces = events.filter((e) => e.name === "audio");
  assert.ok(pieces.every((e) => (e.args[0] as Uint8Array).length <= 4_800));
  assert.equal(pieces.filter((e) => e.args[1] === true).reduce((sum, e) => sum + (e.args[0] as Uint8Array).length, 0), toneOf(msOf("One moment, sir.")).length);
  assert.equal(sound(events).length, (msOf("One moment, sir.") + msOf("Yes, it is.")) * 48);

  session.sendText("Hi", false);
  await until("turn-end", 2);
  assert.equal(sound(events).length, (msOf("One moment, sir.") + msOf("Yes, it is.")) * 48, "this reply is only written");
  session.updateContext("The PC is offline.");
  session.prompt("Greet the user.", true);
  await until("turn-end", 3);
  const [first] = voice.sessions;
  assert.deepEqual(first!.asked, [
    { how: "spoken", text: "", spoken: true, ms: 1400, quietMs: 800 }, { how: "typed", text: "Hi", spoken: false, ms: 0, quietMs: 0 },
    { how: "prompt", text: "Greet the user.", spoken: true, ms: 0, quietMs: 0 },
  ]);
  assert.deepEqual(first!.said.map(({ text }) => text), ["Is it four?", "One moment, sir. Yes, it is.", "Hi", "Hello.", "Good evening, sir."]);
  assert.deepEqual([first!.context, voice.problems], [["The PC is offline."], []]);
});

test("the mock cuts a reply back to what was heard, and what was only shown stays whole", async () => {
  const { voice, session, events, until } = await open({ turns: [
    [{ say: "I have found six invoices from Sharma Traders." }, { usage: usageOf("a") }, { say: "I am building the sheet now." }, forever, { say: "Never said." }, { usage: usageOf("b") }],
    [{ say: "This was read." }, forever],
    [forever],
  ] });
  session.sendText("Make a sheet.", true);
  await until("assistant-transcript", 2);
  const before = events.length;
  session.cancelReply(500);
  assert.deepEqual(without(events.slice(before)), [["usage", { ...usageOf("b"), estimated: true }], ["assistant-transcript", "I have found six invoices—", true], ["turn-end"]]);
  await sleep(10);
  assert.equal(events.length, before + 3, "nothing follows");

  session.sendText("Write something.", false);
  await until("assistant-transcript", 4);
  session.cancelReply(0);
  assert.deepEqual(without(events).slice(-2), [["assistant-transcript", "This was read.", true], ["turn-end"]]);
  session.sendText("And now?", true);
  // Something new ends what was running.
  session.prompt("Say goodbye.", true);
  await until("turn-end", 4);
  assert.deepEqual([voice.sessions[0]!.cancelled, voice.problems], [[500, 0], ["the script has no answer to turn 4 (prompt)"]]);
});

test("a cut after the end of the turn is told once more as a final text, and only when it makes the reply shorter", async () => {
  const { voice, session, events, until } = await open({ turns: [
    [{ say: "It is four o'clock." }, { say: "Your meeting starts in ten minutes." }], [{ say: "Of course." }], [{ say: "This was read." }],
  ] });
  session.sendText("What is next?", true);
  await until("turn-end");
  const after = (from: number): unknown[][] => without(events.slice(from), "audio");
  let from = events.length;
  // All of it: 380 ms and 700 ms.
  session.cancelReply(1080);
  assert.deepEqual(after(from), []);
  session.cancelReply(780);
  assert.deepEqual(after(from), [["assistant-transcript", "It is four o'clock. Your meeting starts—", true]]);
  // The same again, and more than before: what is gone does not come back.
  session.cancelReply(780);
  session.cancelReply(1080);
  assert.equal(after(from).length, 1);
  assert.deepEqual(voice.sessions[0]!.said.at(-1), { who: "assistant", text: "It is four o'clock. Your meeting starts—" });

  session.sendText("Move it.", true);
  await until("turn-end", 2);
  from = events.length;
  session.cancelReply(0);
  assert.deepEqual(after(from), [["assistant-transcript", "", true]]);
  assert.deepEqual(voice.sessions[0]!.said.at(-1), { who: "user", text: "Move it." });

  session.sendText("Write something.", false);
  await until("turn-end", 3);
  from = events.length;
  session.cancelReply(0);
  assert.deepEqual([after(from), voice.problems], [[], []]);
});

test("the mock waits for the results of actions, and fails when it is told to", async () => {
  const { voice, session, events, until } = await open({ turns: [
    [{ heard: "Open both" }, { call: "app_open", args: { name: "Chrome" }, id: "a" }, { call: "app_open", id: "b", unreadable: true }, { say: "Both are open." }],
    [{ heard: "Hello?" }, { fail: "rate_limit", code: "busy" }], [{ fail: "quota" }],
  ] });
  speak(session, 200);
  session.commitUserTurn();
  await until("tool-call", 2);
  assert.deepEqual(without(events).slice(1), [["tool-call", { callId: "a", name: "app_open", arguments: { name: "Chrome" } }], ["tool-call", { callId: "b", name: "app_open", arguments: {}, unreadable: true }]]);
  session.sendToolResult("a", done);
  await sleep(10);
  assert.equal(events.length, 3);
  session.sendToolResult("b", done);
  await until("turn-end");

  speak(session, 60);
  session.commitUserTurn();
  await until("turn-end", 2);
  assert.deepEqual(without(events).slice(-2), [["error", { kind: "nothing_heard", code: "nothing_heard", fatal: false }], ["turn-end"]]);
  speak(session, 200);
  session.commitUserTurn();
  await until("turn-end", 3);
  assert.deepEqual(without(events).slice(-3), [["user-transcript", "Hello?", true], ["error", { kind: "rate_limit", code: "busy", fatal: false }], ["turn-end"]]);
  for (const turn of [4, 5]) {
    session.sendText("Again", true);
    await until("turn-end", turn);
    assert.deepEqual(without(events).slice(-2), [["error", { kind: "quota", code: "quota", fatal: true }], ["turn-end"]]);
  }
  assert.deepEqual(voice.problems, []);
  const count = events.length;
  await session.close();
  session.sendText("Anyone?", true);
  await sleep(10);
  assert.equal(events.length, count);
});

test("what was running when a conversation was closed still has to be paid for, and nothing else is told", async () => {
  const { session, events, until } = await open({ turns: [[{ say: "One." }, forever, { usage: usageOf("m", { characters: 4 }) }]] });
  session.sendText("Count.", false);
  await until("assistant-transcript");
  await session.close();
  assert.deepEqual(without(events), [["assistant-transcript", "One.", false], ["usage", { ...usageOf("m", { characters: 4 }), estimated: true }]]);
});

test("connecting, the check and a summary can fail as well", async () => {
  const down = (): never => { throw new VoiceFailure("outage", "502"); };
  const voice = createMockVoice({ id: "main", connect: down, check: forever, write: (_, text) => `Short: ${text}` });
  await assert.rejects(voice.connect(options), { kind: "outage", code: "502", fatal: false });
  const patience = new AbortController();
  setTimeout(() => patience.abort(), 5);
  await assert.rejects(voice.check(patience.signal), { kind: "timeout" });
  assert.equal((await voice.write("Sum up.", "a long talk", AbortSignal.timeout(1_000))).text, "Short: a long talk");
  assert.deepEqual([voice.id, voice.checks, voice.writes, voice.sessions], ["main", 1, [{ instructions: "Sum up.", text: "a long talk" }], []]);
});
