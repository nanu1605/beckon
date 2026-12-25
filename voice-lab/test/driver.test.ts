import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { LabDriver, type Clip, type DriverEvent, type SocketLike } from "../src/client/driver.ts";
import type { ClientMessage, RelayMessage } from "../src/contract.ts";
import { noUsage } from "../src/providers/emitter.ts";

/** Stands in for the relay. `answer` runs for every message and every audio frame. */
class FakeSocket implements SocketLike {
  binaryType = "blob";
  onopen: ((event: never) => void) | null = null;
  onmessage: ((event: never) => void) | null = null;
  onclose: ((event: never) => void) | null = null;
  onerror: ((event: never) => void) | null = null;
  messages: ClientMessage[] = [];
  frames: { at: number; bytes: Uint8Array }[] = [];
  answer: (what: ClientMessage | "audio", socket: FakeSocket) => void;

  constructor(answer: (what: ClientMessage | "audio", socket: FakeSocket) => void) {
    this.answer = answer;
    setTimeout(() => this.onopen?.({} as never), 0);
  }
  send(data: string | Uint8Array): void {
    if (typeof data === "string") {
      const message = JSON.parse(data) as ClientMessage;
      this.messages.push(message);
      if (message.type === "open") this.say({ type: "ready", candidate: "mock", model: "mock", voice: "v", connect_ms: 42 });
      this.answer(message, this);
    } else {
      this.frames.push({ at: performance.now(), bytes: data.slice() });
      this.answer("audio", this);
    }
  }
  close(): void {
    this.onclose?.({} as never);
  }
  say(message: RelayMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) } as never);
  }
  /** Sound that can be heard, after some silence. The silence can begin with a click. */
  speak(ms: number, silentMs = 0, clickMs = 0): void {
    this.onmessage?.({ data: new Int16Array(ms * 24).fill(8000, silentMs * 24).fill(500, 0, clickMs * 24).buffer } as never);
  }
}

const open = { candidate: "mock", character: "sterling", voice: "v", turns: "client", silence_ms: 200, address: "sir" } as const;
/** 1 second of clip: speech from 400 to 800 ms. The samples count up, so that lost frames show. */
const clip: Clip = { samples: Int16Array.from({ length: 16_000 }, (_, i) => i % 30_000), speech_start_ms: 400, speech_end_ms: 800 };
const speak = { test_id: "t", attempt: 1, clip, mode: "hands-free", silence_ms: 200, turns: "client" } as const;
/** Two timers that are due in the same millisecond may be a step apart. */
const near = (got: number | null, want: number): void => assert.ok(got !== null && Math.abs(got - want) <= 2, `got ${got}, want ${want}`);

/** A clock that runs as fast as the work allows, so that a busy computer changes no time. */
function runClock(t: TestContext): void {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 1_000;
  t.mock.method(performance, "now", () => now);
  let running = true;
  t.after(() => (running = false));
  const step = (): void => {
    if (!running) return;
    now++;
    t.mock.timers.tick(1);
    setImmediate(step);
  };
  setImmediate(step);
}

async function connect(answer: (what: ClientMessage | "audio", socket: FakeSocket) => void): Promise<{ driver: LabDriver; socket: FakeSocket }> {
  let socket!: FakeSocket;
  const driver = new LabDriver({ openSocket: () => (socket = new FakeSocket(answer)) });
  await driver.open(open);
  return { driver, socket };
}

test("hands-free: the reply is timed from the last sound, with the silence wait shown apart", async (t) => {
  runClock(t);
  const { driver, socket } = await connect((what, s) => {
    if (typeof what === "object" && what.type === "speech.end") {
      setTimeout(() => {
        s.say({ type: "caption", who: "user", text: "Open Chrome.", final: true });
        s.speak(100);
        s.say({ type: "caption", who: "assistant", text: "Certainly.", final: true });
        s.say({ type: "usage", usage: noUsage("mock"), cost_usd: 0.001 });
        s.say({ type: "turn.end" });
      }, 120);
    }
  });
  const began = performance.now();
  const record = await driver.speak(speak);
  near(record.timings.silence_wait_ms, 200);
  near(record.timings.reply_after_end_ms, 120);
  near(record.timings.reply_ms, 320);
  // 300 ms of lead, 400 ms of speech and 200 ms of waiting, in frames of 20 ms, at real speed.
  assert.equal(socket.frames.length, 45);
  near(performance.now() - began, 900 + 120);
  assert.equal(record.user_seconds, 0.9);
  assert.equal(record.assistant_seconds, 0.1);
  assert.equal(new Int16Array(socket.frames[0]!.bytes.buffer)[0], 1600, "starts 300 ms before the speech");
  assert.deepEqual([record.heard, record.said, record.cost_usd, record.connect_ms], ["Open Chrome.", "Certainly.", 0.001, 42]);
  assert.deepEqual(record.errors, []);
});

test("silence at the start of a reply is no reply yet", async (t) => {
  runClock(t);
  const answer = (...pieces: (readonly [at: number, ms: number, silentMs: number, clickMs?: number])[]) => connect((what, s) => {
    if (typeof what !== "object" || what.type !== "speech.end") return;
    for (const [at, ...sound] of pieces) setTimeout(() => s.speak(...sound), at);
    setTimeout(() => s.say({ type: "turn.end" }), 400);
  });
  // Two pieces that arrive at once play one after the other: 200 ms and 50 ms of silence, then the voice.
  const together = await (await answer([100, 200, 200], [100, 100, 50], [100, 100, 50])).driver.speak(speak);
  near(together.timings.reply_after_end_ms, 100 + 250);
  near(together.timings.reply_ms, 200 + 100 + 250);
  assert.equal(together.assistant_seconds, 0.4, "silence is sound that was sent");
  // The second arrives when the first is long over.
  const late = await (await answer([100, 20, 20], [300, 100, 0])).driver.speak(speak);
  near(late.timings.reply_after_end_ms, 300);
  // Google's voice clicks faintly long before it speaks.
  const click = await (await answer([100, 200, 200, 20], [100, 100, 50])).driver.speak(speak);
  near(click.timings.reply_after_end_ms, 100 + 250);
  // The voice begins 20 ms before the end of a piece. The next one, which proves it, is late.
  const split = await (await answer([100, 100, 80], [300, 100, 0])).driver.speak(speak);
  near(split.timings.reply_after_end_ms, 100 + 80);
  const never = await (await answer([100, 200, 200])).driver.speak(speak);
  assert.deepEqual([never.timings.reply_ms, never.timings.reply_after_end_ms], [null, null]);
});

test("after ready-made first words, the answer itself has a time of its own", async (t) => {
  runClock(t);
  const answerAt = async (ms: number, ready: boolean) => (await connect((what, s) => {
    if (typeof what !== "object" || what.type !== "speech.end") return;
    if (ready) setTimeout(() => (s.say({ type: "first.words", ms: 100 }), s.speak(100)), 50);
    setTimeout(() => s.speak(100, 20), ms);
    setTimeout(() => s.say({ type: "turn.end" }), 450);
  })).driver.speak(speak);
  const { timings } = await answerAt(400, true);
  near(timings.reply_ms, 200 + 50);
  near(timings.answer_ms!, 200 + 400 + 20);
  // It is there before they are over, so it follows them at once.
  near((await answerAt(80, true)).timings.answer_ms!, 200 + 50 + 100 + 20);
  assert.ok(!("answer_ms" in (await answerAt(80, false)).timings));
});

test("push-to-talk ends the turn at the last sound", async (t) => {
  runClock(t);
  const { driver, socket } = await connect((what, s) => {
    if (typeof what === "object" && what.type === "speech.end") setTimeout(() => (s.speak(40), s.say({ type: "turn.end" })), 50);
  });
  const record = await driver.speak({ ...speak, mode: "push-to-talk" });
  near(record.timings.silence_wait_ms, 0);
  near(record.timings.reply_ms, 50);
  assert.equal(socket.frames.length, 35);
});

test("a tool call is timed when it arrives, and keeps its result", async (t) => {
  runClock(t);
  const { driver } = await connect((what, s) => {
    if (typeof what !== "object" || what.type !== "speech.end") return;
    setTimeout(() => s.say({ type: "tool.call", call_id: "1", action: "app.open", args: { name: "Chrome" } }), 60);
    setTimeout(() => {
      s.say({ type: "tool.result", call_id: "1", action: "app.open", took_ms: 80, result: { ok: true, code: "done", summary: "Opened.", data: {}, undo_id: null } });
      s.speak(40);
      s.say({ type: "caption", who: "assistant", text: "Done", final: false });
      s.say({ type: "turn.end" });
    }, 140);
  });
  const record = await driver.speak(speak);
  near(record.timings.tool_call_after_end_ms, 60);
  near(record.timings.tool_call_ms, 260);
  near(record.timings.reply_after_end_ms, 140);
  assert.equal(record.calls.length, 1);
  assert.deepEqual([record.calls[0]!.action, record.calls[0]!.result_code], ["app.open", "done"]);
  assert.equal(record.said, "Done", "an unfinished caption is kept");
});

test("when the model decides, silence is sent until it answers and no end is sent", async (t) => {
  runClock(t);
  let quiet = 0;
  const { driver, socket } = await connect((what, s) => {
    if (what !== "audio") return;
    const samples = new Int16Array(s.frames.at(-1)!.bytes.buffer);
    quiet = samples.every((v) => v === 0) ? quiet + 1 : 0;
    if (quiet === 15) setTimeout(() => (s.speak(40), s.say({ type: "turn.end" })), 10);
  });
  const record = await driver.speak({ ...speak, turns: "provider" });
  assert.ok(!socket.messages.some((m) => m.type === "speech.end"));
  assert.equal(record.timings.silence_wait_ms, null);
  // The clip runs on for 200 ms after the speech, then 15 silent frames of 20 ms, then 10 ms.
  near(record.timings.reply_ms, 200 + 300 + 10);
});

/** Answers with half a second of sound, and confirms 90 ms after it was talked over. */
const talkedOver = (what: ClientMessage | "audio", s: FakeSocket): void => {
  if (typeof what !== "object") return;
  if (what.type === "speech.end") s.speak(500);
  if (what.type === "interrupt") setTimeout(() => (s.say({ type: "interrupted" }), s.say({ type: "turn.end" })), 90);
};

test("talking over the reply is timed until the model says that it has stopped", async (t) => {
  runClock(t);
  const { driver, socket } = await connect(talkedOver);
  const record = await driver.speak({ ...speak, interrupt_after_ms: 100 });
  near(record.timings.model_stop_ms, 90);
  assert.deepEqual(socket.messages.at(-1), { type: "interrupt", heard_ms: 100 });
});

test("a reply that was complete before it could be talked over is not timed as one that stopped", async (t) => {
  runClock(t);
  const { driver, socket } = await connect((what, s) => {
    if (typeof what === "object" && what.type === "speech.end") (s.speak(500), s.say({ type: "turn.end" }));
  });
  const record = await driver.speak({ ...speak, interrupt_after_ms: 50 });
  assert.equal(record.timings.model_stop_ms, null);
  assert.ok(!socket.messages.some((m) => m.type === "interrupt"));

  // Nor is one that was stopped before its first sound.
  const early = await connect(talkedOver);
  early.driver.startTurn("t");
  early.driver.interrupt(0);
  assert.equal((await early.driver.finishTurn()).timings.model_stop_ms, null);
});

test("what comes after the end of a turn still belongs to it, until the next one begins", async (t) => {
  runClock(t);
  const { driver, socket } = await connect((what, s) => {
    if (typeof what === "object" && what.type === "speech.end") s.say({ type: "turn.end" });
  });
  const late = (words: string, cost_usd: number): void => {
    socket.say({ type: "caption", who: "user", text: words, final: true });
    socket.say({ type: "usage", usage: noUsage("ears"), cost_usd });
  };
  const first = await driver.speak(speak);
  late("Open Chrome.", 0.002);
  assert.deepEqual([first.heard, first.usage.length, first.cost_usd], ["Open Chrome.", 1, 0.002]);
  const second = await driver.speak(speak);
  late("Close it.", 0.003);
  assert.deepEqual([first.heard, first.cost_usd, second.heard, second.cost_usd], ["Open Chrome.", 0.002, "Close it.", 0.003]);
});

test("two calls of one action keep their own results, whichever comes first", async (t) => {
  runClock(t);
  const { driver, socket } = await connect(() => {});
  const call = (call_id: string): void => socket.say({ type: "tool.call", call_id, action: "app.open", args: { name: call_id } });
  const result = (call_id: string, code: "done" | "not_found"): void =>
    socket.say({ type: "tool.result", call_id, action: "app.open", took_ms: 1, result: { ok: code === "done", code, summary: "", data: {}, undo_id: null } });
  driver.startTurn("t");
  call("1");
  call("2");
  result("2", "done");
  result("1", "not_found");
  assert.deepEqual(driver.takeTurn().calls.map((c) => [c.args["name"], c.result_code]), [["1", "not_found"], ["2", "done"]]);
});

test("a long reply that was sent at once is waited for until it would have been heard", async (t) => {
  runClock(t);
  const { driver } = await connect((what, s) => {
    if (typeof what !== "object" || what.type !== "speech.end") return;
    s.speak(300);
    setTimeout(() => s.say({ type: "turn.end" }), 330);
  });
  // It says nothing for far longer than the limit, but the user is still listening.
  const record = await driver.speak({ ...speak, timeout_ms: 80 });
  assert.deepEqual(record.errors, []);
  assert.equal(driver.playingMs, 0);
});

test("a lost connection, a refusal and a silent model are errors, not hangs", async (t) => {
  runClock(t);
  const lost = await connect((what, s) => {
    if (typeof what === "object" && what.type === "speech.end") s.close();
  });
  const record = await lost.driver.speak(speak);
  assert.deepEqual(record.errors.map((e) => [e.kind, e.fatal]), [["network", true]]);
  assert.ok(lost.driver.closed);

  const silent = await connect(() => {});
  const late = await silent.driver.speak({ ...speak, timeout_ms: 50 });
  assert.equal(late.errors[0]?.kind, "timeout");
  assert.equal(late.timings.reply_ms, null);

  const refusing = new LabDriver({
    openSocket: () => {
      const s = new FakeSocket(() => {});
      s.send = (): void => s.say({ type: "error", error: { kind: "auth", code: "401", message: "The key was refused.", fatal: true } });
      return s;
    },
  });
  await assert.rejects(refusing.open(open), /The key was refused/);
});

test("a line that drops between two turns is reported, and closing it ourselves is not", async (t) => {
  runClock(t);
  const events: string[] = [];
  const sockets: FakeSocket[] = [];
  const openSocket = (): FakeSocket => (sockets.push(new FakeSocket(() => {})), sockets.at(-1)!);
  const onEvent = (event: DriverEvent): void => void (event.type === "closed" && events.push(event.reason));
  const dropped = new LabDriver({ openSocket, onEvent });
  await dropped.open(open);
  sockets[0]!.close();
  assert.deepEqual(events, ["The connection to the lab server was lost."]);

  // The relay's own reason comes first, and is told once.
  const ended = new LabDriver({ openSocket, onEvent });
  await ended.open(open);
  sockets[1]!.say({ type: "closed", reason: "Nobody has spoken." });
  sockets[1]!.close();
  assert.deepEqual(events.slice(1), ["Nobody has spoken."]);

  const left = new LabDriver({ openSocket, onEvent });
  await left.open(open);
  const cut = left.speak(speak);
  left.close();
  const record = await cut;
  assert.equal(events.length, 2);
  assert.deepEqual(record.errors, []);
  assert.equal(sockets[2]!.frames.length, 0, "nothing is sent after closing");

  // Also while it is still connecting.
  const early = new LabDriver({ openSocket, onEvent });
  const opening = assert.rejects(early.open(open), /closed/);
  early.close();
  await opening;
});
