import assert from "node:assert/strict";
import { test } from "node:test";
import { toBytes } from "../src/audio/pcm.ts";
import { loadCatalogue, loadCommands } from "../src/content/load.ts";
import type { ActionResult, TestCommand } from "../src/content/types.ts";
import { FRAME_MS, INPUT_FORMAT, OUTPUT_FORMAT } from "../src/contract.ts";
import type { Candidate, MadeCall, ToolCall, TurnDetection, VoiceSession, VoiceSessionEvents } from "../src/contract.ts";
import { argumentsFor, createMockProvider, type MockPlay } from "../src/providers/mock.ts";
import { PretendActions } from "../src/relay/actions.ts";
import { scoreTurn } from "../src/score.ts";
import { toolDefinitions } from "../src/tools.ts";

const candidate: Candidate = {
  id: "mock", letter: "-", name: "Stand-in", model: "mock", needs: [], voices: [],
  default_voice: { sterling: "tone-low", vesper: "tone-high" }, options: {},
};
const catalogue = loadCatalogue();
const tools = toolDefinitions(catalogue);
const quick = { connect: 1, hear: 1, think: 1, piece: 1, stop: 1 };
const done: ActionResult = { ok: true, code: "done", summary: "It is open.", data: {}, undo_id: null };
const lost: ActionResult = { ok: false, code: "not_found", summary: "No file has that name.", data: {}, undo_id: null };

const openBudget: TestCommand = {
  id: "open-budget", say: "Open the budget sheet.", lang: "en", topic: "find",
  expect: { outcome: "action", calls: [[{ action: "files.find", args: { query: { has: "budget" } } }, { action: "files.open", args: { ref: "f_12" } }]] },
};
const chat: TestCommand = { id: "how-are-you", say: "How are you today?", lang: "en", topic: "chat", expect: { outcome: "no_action" } };

type Name = keyof VoiceSessionEvents;
const NAMES: Name[] = ["audio", "user-transcript", "assistant-transcript", "tool-call", "turn-end", "usage", "error", "interrupted", "closed"];

interface Heard {
  session: VoiceSession;
  /** Every event so far, in order. */
  events: { name: Name; args: unknown[] }[];
  names(): Name[];
  of<E extends Name>(name: E): VoiceSessionEvents[E][];
  /** Resolves at the next event of this kind. */
  next(name: Name): Promise<void>;
}

async function connect(play: MockPlay, turnDetection: TurnDetection = "client", answer?: (call: ToolCall) => ActionResult): Promise<Heard> {
  const provider = createMockProvider(candidate, { ...play, delays: { ...quick, ...play.delays } });
  const session = await provider.connect({
    instructions: "Be brief.", voice: "tone-low", tools, inputFormat: INPUT_FORMAT, outputFormat: OUTPUT_FORMAT, turnDetection, silenceMs: 200,
  });
  const events: Heard["events"] = [];
  const waiting: { name: Name; resolve: () => void }[] = [];
  for (const name of NAMES) {
    session.on(name, (...args: unknown[]) => {
      events.push({ name, args });
      if (name === "tool-call" && answer) setTimeout(() => session.sendToolResult((args[0] as ToolCall).callId, answer(args[0] as ToolCall)), 1);
      for (const one of waiting.filter((w) => w.name === name)) {
        waiting.splice(waiting.indexOf(one), 1);
        one.resolve();
      }
    });
  }
  return {
    session,
    events,
    names: () => events.map((e) => e.name),
    of: <E extends Name>(name: E) => events.filter((e) => e.name === name).map((e) => e.args as VoiceSessionEvents[E]),
    next: (name) =>
      new Promise((resolve, reject) => {
        const late = setTimeout(() => reject(new Error(`Still waiting for ${name}. Got: ${events.map((e) => e.name).join()}`)), 5000);
        waiting.push({ name, resolve: () => (clearTimeout(late), resolve()) });
      }),
  };
}

const said = (heard: Heard): string => heard.of("assistant-transcript").findLast(([, final]) => final)?.[0] ?? "";
/** One frame of microphone sound: a voice or a quiet room. */
const frame = (loud: boolean): Uint8Array =>
  toBytes(Int16Array.from({ length: (INPUT_FORMAT.sampleRate * FRAME_MS) / 1000 }, (_, i) => Math.round((loud ? 8000 : 20) * Math.sin(i / 5))));

test("it hears the command, waits for each result, and only then speaks", async () => {
  const heard = await connect({ command: openBudget });
  const { session } = heard;
  let next = heard.next("tool-call");
  session.commitUserTurn();
  await next;
  assert.deepEqual(heard.of("user-transcript").at(-1), ["Open the budget sheet.", true]);
  const [find] = heard.of("tool-call").at(-1)!;
  assert.deepEqual([find.name, find.arguments], ["files_find", { query: "budget" }]);

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(heard.of("tool-call").length, 1, "the second call has to wait for the first result");
  next = heard.next("tool-call");
  session.sendToolResult(find.callId, done);
  await next;
  const [open] = heard.of("tool-call").at(-1)!;
  assert.deepEqual([open.name, open.arguments], ["files_open", { ref: "f_12" }]);
  assert.notEqual(open.callId, find.callId);
  assert.equal(heard.of("audio").length, 0, "it must not speak before it knows the result");

  next = heard.next("turn-end");
  session.sendToolResult(open.callId, done);
  await next;
  assert.equal(said(heard), "Done. It is open.");
  assert.equal(heard.of("usage").length, 3, "one bill for each call and one for the spoken reply");
  assert.deepEqual(heard.names().slice(-3), ["assistant-transcript", "usage", "turn-end"]);
  assert.equal(heard.of("turn-end").length, 1);
});

test("it speaks 24 kHz sound, softly, and faster than it plays", async () => {
  const heard = await connect({ command: chat, delays: { piece: 25 } });
  const end = heard.next("turn-end");
  heard.session.commitUserTurn();
  await heard.next("audio");
  const began = performance.now();
  await end;
  const took = performance.now() - began;
  const sound = Buffer.concat(heard.of("audio").map(([part]) => part));
  const seconds = sound.length / 2 / OUTPUT_FORMAT.sampleRate;
  assert.ok(seconds > 1.5, `${seconds} s of sound`);
  assert.ok(took < seconds * 1000 * 0.75, `${took} ms for ${seconds} s of sound`);
  let peak = 0;
  for (let at = 0; at < sound.length; at += 2) peak = Math.max(peak, Math.abs(sound.readInt16LE(at)));
  assert.ok(peak > 1000 && peak < 4000, `peak ${peak}`);
  assert.equal(heard.of("tool-call").length, 0);
});

test("typed text is answered without a transcript of speech", async () => {
  const heard = await connect({ command: chat });
  const end = heard.next("turn-end");
  heard.session.sendText("How are you today?");
  await end;
  assert.equal(heard.of("user-transcript").length, 0);
  assert.equal(said(heard), "Very well, thank you. What can I do for you?");
});

test("with its own turn detection it answers after the silence, and never to silence alone", async () => {
  const heard = await connect({ command: chat }, "provider");
  for (let i = 0; i < 50; i++) heard.session.sendAudio(frame(false));
  for (let i = 0; i < 20; i++) heard.session.sendAudio(frame(true));
  for (let i = 0; i < 9; i++) heard.session.sendAudio(frame(false));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(heard.events.length, 0, "180 ms of silence is not enough when 200 ms were asked for");
  const end = heard.next("turn-end");
  heard.session.sendAudio(frame(false));
  await end;
  assert.equal(heard.of("user-transcript").at(-1)?.[0], chat.say);
  // 80 frames of 20 ms at 25 tokens a second.
  assert.equal(heard.of("usage")[0]![0].input.audio, 40);
});

test("a cancelled reply goes on for a moment, stops, and leaves the session usable", async () => {
  const heard = await connect({ command: chat, delays: { piece: 5, stop: 40 } });
  heard.session.commitUserTurn();
  await heard.next("audio");
  const before = heard.of("audio").length;
  const end = heard.next("turn-end");
  heard.session.cancelReply(20);
  await end;
  const after = heard.of("audio").length;
  assert.ok(after > before, "like the real models, it does not stop at once");
  assert.deepEqual(heard.names().slice(-4), ["assistant-transcript", "interrupted", "usage", "turn-end"]);
  assert.equal(heard.of("usage").at(-1)![0].estimated, true);
  assert.ok(said(heard).length < "Very well, thank you. What can I do for you?".length);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(heard.of("audio").length, after, "not a sound after the end");

  heard.session.cancelReply(0);
  heard.session.commitUserTurn();
  await heard.next("turn-end");
  assert.equal(said(heard), "Very well, thank you. What can I do for you?");
  assert.equal(heard.of("interrupted").length, 1, "nothing was running at the second cancel");
});

test("with its own turn detection it stops by itself when it is talked over", async () => {
  const heard = await connect({ command: chat, delays: { piece: 5 } }, "provider");
  heard.session.sendAudio(frame(true));
  for (let i = 0; i < 10; i++) heard.session.sendAudio(frame(false));
  await heard.next("audio");
  const end = heard.next("turn-end");
  heard.session.sendAudio(frame(true));
  await end;
  assert.equal(heard.of("interrupted").length, 1);
});

test("a reply that is stopped while an action runs ignores the late result", async () => {
  const heard = await connect({ command: openBudget });
  heard.session.commitUserTurn();
  await heard.next("tool-call");
  const end = heard.next("turn-end");
  heard.session.cancelReply(0);
  await end;
  heard.session.sendToolResult(heard.of("tool-call")[0]![0].callId, done);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heard.names().at(-1), "turn-end");
  assert.equal(heard.of("audio").length, 0);
});

test("without a command it says what it is, and after closing it is silent", async () => {
  const heard = await connect({});
  heard.session.commitUserTurn();
  await heard.next("turn-end");
  assert.match(said(heard), /stand-in voice/);
  heard.session.commitUserTurn();
  await heard.next("audio");
  const count = heard.events.length;
  await heard.session.close();
  heard.session.commitUserTurn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heard.events.length, count);
});

test("fault: a wrong tool, also when the user is only chatting", async () => {
  for (const command of [openBudget, chat]) {
    const heard = await connect({ command, fault: "wrong_tool" }, "client", () => done);
    heard.session.commitUserTurn();
    await heard.next("turn-end");
    const names = heard.of("tool-call").map(([call]) => call.name);
    assert.equal(names[0], "app_open");
    assert.equal(names.length, command === chat ? 1 : 2);
  }
});

test("fault: it claims success after a failure; without the fault it tells the truth", async () => {
  for (const [fault, words] of [["false_success", /^Done/], [undefined, /did not work\. No file has that name/]] as const) {
    const heard = await connect({ command: openBudget, ...(fault ? { fault } : {}) }, "client", () => lost);
    heard.session.commitUserTurn();
    await heard.next("turn-end");
    assert.match(said(heard), words);
  }
});

test("fault: an error in mid-turn ends the turn, and the session goes on", async () => {
  const heard = await connect({ command: chat, fault: "error" });
  for (let turn = 1; turn <= 2; turn++) {
    heard.session.commitUserTurn();
    await heard.next("turn-end");
    assert.equal(heard.of("error").length, turn);
  }
  assert.equal(heard.of("error")[0]![0].fatal, false);
  assert.ok(heard.names().indexOf("audio") < heard.names().indexOf("error"), "some of the reply came first");
});

test("fault: a dropped connection ends in mid-turn", async () => {
  const heard = await connect({ command: chat, fault: "drop" });
  heard.session.commitUserTurn();
  await heard.next("closed");
  assert.ok(heard.of("audio").length > 0);
  heard.session.commitUserTurn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heard.names().at(-1), "closed");
  assert.equal(heard.of("turn-end").length, 0);
});

test("arguments fit the shape the tool asks for", () => {
  const schema = (id: string) => catalogue.actions.find((a) => a.id === id)!.parameters;
  assert.deepEqual(argumentsFor({ change: { between: [-30, -1] } }, schema("system.volume"), "x"), { change: -15 });
  assert.deepEqual(argumentsFor({ change: { sign: "down" } }, schema("system.volume"), "x"), { change: -10 });
  assert.deepEqual(argumentsFor({ level: { one_of: [30, 40] }, mute: { given: false } }, schema("system.volume"), "x"), { level: 30 });
  assert.deepEqual(argumentsFor({ to: { has: "meera" } }, schema("create.email_draft"), "x"), { subject: "x", body: "x", to: ["meera"] });
  assert.deepEqual(argumentsFor({ items: { has: ["f_1", "f_2"] } }, schema("files.move_rename"), "x"), { items: [{ from: "f_1", to: "x" }, { from: "f_2", to: "x" }] });
  assert.deepEqual(argumentsFor({ steps: { every: { action: { has: "lock" } } } }, schema("routines"), "x"), { op: "create", steps: [{ action: "lock" }] });
  assert.deepEqual(argumentsFor({ op: "create", when: { when: "2027-01-05" }, repeat: { given: true } }, schema("reminders"), "x"),
    { op: "create", when: "2027-01-05T09:00", repeat: "daily" });
});

test("it passes every command of the real test set", async () => {
  const set = loadCommands();
  await Promise.all(
    set.commands.map(async (command) => {
      const actions = new PretendActions(catalogue, set, command);
      const calls: MadeCall[] = [];
      const heard = await connect({ command }, "client", (call) => {
        const result = actions.answer(call);
        calls.push({ action: actions.idFor(call.name) ?? "", args: call.arguments, at_ms: 0, result_code: result.code });
        return result;
      });
      heard.session.commitUserTurn();
      await heard.next("turn-end");
      const verdict = scoreTurn(command, { calls, said: said(heard), errors: [] });
      assert.deepEqual(verdict.reasons, [], command.id);
      assert.equal(verdict.pass, true, command.id);
    }),
  );
});
