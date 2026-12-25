import assert from "node:assert/strict";
import { test } from "node:test";
import { LabDriver, type Clip, type SocketLike } from "../src/client/driver.ts";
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
  speak(ms: number): void {
    this.onmessage?.({ data: new Uint8Array(ms * 48).buffer } as never);
  }
}

const open = { candidate: "mock", character: "sterling", voice: "v", turns: "client", silence_ms: 200, address: "sir" } as const;
/** 1 second of clip: speech from 400 to 800 ms. The samples count up, so that lost frames show. */
const clip: Clip = { samples: Int16Array.from({ length: 16_000 }, (_, i) => i % 30_000), speech_start_ms: 400, speech_end_ms: 800 };
const speak = { test_id: "t", attempt: 1, clip, mode: "hands-free", silence_ms: 200, turns: "client" } as const;
const near = (got: number | null, want: number, slack = 25): void =>
  assert.ok(got !== null && got >= want - 3 && got <= want + slack, `got ${got}, want about ${want}`);

async function connect(answer: (what: ClientMessage | "audio", socket: FakeSocket) => void): Promise<{ driver: LabDriver; socket: FakeSocket }> {
  let socket!: FakeSocket;
  const driver = new LabDriver({ openSocket: () => (socket = new FakeSocket(answer)) });
  await driver.open(open);
  return { driver, socket };
}

test("hands-free: the reply is timed from the last sound, with the silence wait shown apart", async () => {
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
  near(record.timings.reply_ms, 320, 40);
  // 300 ms of lead, 400 ms of speech and 200 ms of waiting, in frames of 20 ms, at real speed.
  assert.equal(socket.frames.length, 45);
  near(performance.now() - began, 900 + 120, 60);
  assert.equal(record.user_seconds, 0.9);
  assert.equal(record.assistant_seconds, 0.1);
  assert.equal(new Int16Array(socket.frames[0]!.bytes.buffer)[0], 1600, "starts 300 ms before the speech");
  assert.deepEqual([record.heard, record.said, record.cost_usd, record.connect_ms], ["Open Chrome.", "Certainly.", 0.001, 42]);
  assert.deepEqual(record.errors, []);
});

test("push-to-talk ends the turn at the last sound", async () => {
  const { driver, socket } = await connect((what, s) => {
    if (typeof what === "object" && what.type === "speech.end") setTimeout(() => (s.speak(20), s.say({ type: "turn.end" })), 50);
  });
  const record = await driver.speak({ ...speak, mode: "push-to-talk" });
  near(record.timings.silence_wait_ms, 0);
  near(record.timings.reply_ms, 50, 40);
  assert.equal(socket.frames.length, 35);
});

test("a tool call is timed when it arrives, and keeps its result", async () => {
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
  near(record.timings.tool_call_ms, 260, 40);
  near(record.timings.reply_after_end_ms, 140);
  assert.equal(record.calls.length, 1);
  assert.deepEqual([record.calls[0]!.action, record.calls[0]!.result_code], ["app.open", "done"]);
  assert.equal(record.said, "Done", "an unfinished caption is kept");
});

test("when the model decides, silence is sent until it answers and no end is sent", async () => {
  let quiet = 0;
  const { driver, socket } = await connect((what, s) => {
    if (what !== "audio") return;
    const samples = new Int16Array(s.frames.at(-1)!.bytes.buffer);
    quiet = samples.every((v) => v === 0) ? quiet + 1 : 0;
    if (quiet === 15) setTimeout(() => (s.speak(20), s.say({ type: "turn.end" })), 10);
  });
  const record = await driver.speak({ ...speak, turns: "provider" });
  assert.ok(!socket.messages.some((m) => m.type === "speech.end"));
  assert.equal(record.timings.silence_wait_ms, null);
  // The clip runs on for 200 ms after the speech, then 15 silent frames of 20 ms, then 10 ms.
  near(record.timings.reply_ms, 200 + 300 + 10, 45);
});

test("talking over the reply times how long audio keeps coming", async () => {
  const { driver, socket } = await connect((what, s) => {
    if (typeof what !== "object") return;
    if (what.type === "speech.end") s.speak(500);
    if (what.type === "interrupt") {
      setTimeout(() => s.speak(20), 70);
      setTimeout(() => (s.say({ type: "interrupted" }), s.say({ type: "turn.end" })), 90);
    }
  });
  const record = await driver.speak({ ...speak, interrupt_after_ms: 100 });
  near(record.timings.model_stop_ms, 70);
  assert.deepEqual(socket.messages.at(-1), { type: "interrupt", heard_ms: 100 });
});

test("a lost connection, a refusal and a silent model are errors, not hangs", async () => {
  const lost = await connect((what, s) => {
    if (typeof what === "object" && what.type === "speech.end") s.close();
  });
  const record = await lost.driver.speak(speak);
  assert.equal(record.errors[0]?.kind, "network");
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
