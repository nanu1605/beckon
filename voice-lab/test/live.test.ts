/** Live talk with a relay, a loudspeaker and a speech detector that do as they are told, on a clock moved by hand. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { SocketLike } from "../src/client/driver.ts";
import { LiveTalk, type Phase, type WatcherEvents } from "../src/client/live.ts";
import type { ClientMessage, RelayMessage, TurnDetection, TurnRecord } from "../src/contract.ts";

const FRAME = new Int16Array(320);

async function talk(t: TestContext, turns: TurnDetection = "client") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 1000;
  t.mock.method(performance, "now", () => now);

  /** What went to the relay: the type of each message, and the milliseconds of sound in between. */
  const sent: (string | number)[] = [];
  const socket: SocketLike = {
    binaryType: "", onopen: null, onmessage: null, onclose: null, onerror: null, close: () => {},
    send: (data) => {
      if (typeof data === "string") sent.push((JSON.parse(data) as ClientMessage).type);
      else if (typeof sent.at(-1) === "number") sent[sent.length - 1] = Number(sent.at(-1)) + data.length / 32;
      else sent.push(data.length / 32);
    },
  };
  const say = (message: RelayMessage): void => socket.onmessage?.({ data: JSON.stringify(message) } as never);
  const phases: Phase[] = [];
  const records: TurnRecord[] = [];
  const closed: string[] = [];
  let voice!: WatcherEvents;
  let heardAll = (): void => {};
  const watcher = { push: () => {}, reset: () => {}, lastSoundAt: 0 };
  const live = new LiveTalk({
    openSocket: () => socket,
    speaker: {
      play: () => {},
      end: () => new Promise((resolve) => (heardAll = resolve)),
      stop: () => Promise.resolve({ heard_ms: 700, silent_at: now }),
    },
    watch: (events) => ((voice = events), watcher),
    turns, onPhase: (phase) => phases.push(phase), onTurnStart: () => {}, onEvent: () => {},
    onTurn: (record) => records.push(record), onClosed: (reason) => closed.push(reason),
  });
  const opened = live.open({ candidate: "mock", character: "sterling", voice: "v", turns, silence_ms: 600, address: "" });
  socket.onopen?.({} as never);
  say({ type: "ready", candidate: "mock", model: "mock", voice: "v", connect_ms: 1 });
  await opened;
  live.listen(true);
  sent.length = 0;

  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  /** Time passes, and the microphone hands over its sound every 20 ms. */
  const pass = async (ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += 20) {
      now += 20;
      t.mock.timers.tick(20);
      live.hear(FRAME, now);
      await settle();
    }
  };
  return {
    sent, phases, records, closed, socket, say, pass, settle,
    sound: (ms: number): void => socket.onmessage?.({ data: new Int16Array(ms * 24).fill(8000).buffer } as never),
    heardAll: (): void => heardAll(),
    /** The user speaks. It is noticed 100 ms after it began. */
    speaks: async (ms: number): Promise<void> => {
      await pass(100);
      watcher.lastSoundAt = now;
      voice.onStart(now - 100);
      await settle();
      await pass(ms - 100);
      watcher.lastSoundAt = now;
    },
    falls: async (): Promise<void> => {
      await pass(600);
      voice.onEnd(watcher.lastSoundAt);
      await settle();
    },
  };
}

test("the user talks over a reply: silence, the model is told, and the new words follow when it has stopped", async (t) => {
  const it = await talk(t);
  await it.pass(1000);
  await it.speaks(500);
  await it.falls();
  await it.pass(400);
  it.sound(300);
  await it.pass(200);
  assert.deepEqual(it.sent, ["speech.start", 300 + 500 + 600, "speech.end"], "the sound begins 300 ms before the speech");

  await it.speaks(140);
  it.say({ type: "interrupted" });
  it.say({ type: "turn.end" });
  assert.deepEqual(it.sent.slice(3), ["interrupt", "speech.start", 300 + 140]);
  const [{ timings }] = it.records as [TurnRecord];
  assert.deepEqual([timings.reply_ms, timings.reply_after_end_ms], [1000, 400]);
  // From the first sound, and not from the moment it was noticed. The model is timed from the moment it was told.
  assert.deepEqual([timings.playback_stop_ms, timings.model_stop_ms], [100, 40]);
});

test("the model decides: after a cough that it ignores, the next sentence still goes out at once", async (t) => {
  const it = await talk(t, "provider");
  await it.pass(1000);
  await it.speaks(200);
  await it.pass(12_000);
  assert.equal(it.phases.at(-1), "waiting");
  const cough = Number(it.sent[1]);
  assert.ok(cough > 8000 && cough < 9000, `sent ${cough} ms, although nobody spoke after the first`);

  await it.speaks(500);
  assert.deepEqual(it.sent, ["speech.start", cough + 300 + 500], "the same turn goes on, and nothing is stopped");
  await it.pass(700);
  it.sound(100);
  it.say({ type: "turn.end" });
  it.heardAll();
  await it.settle();
  const [turn, ...others] = it.records;
  assert.equal(others.length, 0);
  assert.deepEqual(turn!.errors, []);
  assert.deepEqual([turn!.timings.reply_ms, turn!.timings.silence_wait_ms, turn!.timings.reply_after_end_ms], [700, null, null]);
});

test("a long reply that arrives at once is not given up while it is still being heard", async (t) => {
  const it = await talk(t);
  await it.speaks(500);
  await it.falls();
  it.sound(60_000);
  await it.pass(60_000);
  assert.deepEqual([it.records.length, it.phases.at(-1)], [0, "assistant"]);
  it.say({ type: "turn.end" });
  it.heardAll();
  await it.settle();
  assert.deepEqual(it.records.map((r) => [r.errors.length, r.assistant_seconds]), [[0, 60]]);

  // A model that says nothing at all is given up.
  await it.speaks(500);
  await it.falls();
  await it.pass(45_000);
  assert.deepEqual(it.records.map((r) => r.errors[0]?.code), [undefined, "turn_timeout"]);
});

test("a line that drops while nobody speaks ends the talk with a reason", async (t) => {
  const it = await talk(t);
  await it.pass(200);
  it.socket.onclose?.({} as never);
  assert.deepEqual(it.closed, ["The connection to the lab server was lost."]);
});
