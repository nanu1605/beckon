/** The command line against a small stand-in for the relay, which follows contract.ts. No network, no keys. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebSocketServer, type WebSocket } from "ws";
import { decodeWav, encodeWav } from "../src/audio/pcm.ts";
import { batch } from "../src/cli/batch.ts";
import { cost } from "../src/cli/cost.ts";
import type { Io } from "../src/cli/lab.ts";
import { explain, main } from "../src/cli/main.ts";
import { prepareScripts } from "../src/cli/prepare-scripts.ts";
import { lineFile, loadSessions, spokenLines } from "../src/cli/sessions.ts";
import { soak } from "../src/cli/soak.ts";
import { loadCandidates, loadPrices } from "../src/config.ts";
import { loadCommands } from "../src/content/load.ts";
import type { ClientMessage, OpenMessage, ProviderError, Rating, RelayMessage, RunFile, SetupReply } from "../src/contract.ts";
import { noUsage } from "../src/providers/emitter.ts";

const [A, B, C] = ["A", "B", "C"].map((letter) => loadCandidates().find((c) => c.letter === letter)!.id) as [string, string, string];
const PASSWORD = "a-long-test-password";
const commands = loadCommands();
/** 0.1 seconds of speech at the start, so that a turn takes no time. */
const RECORDING = encodeWav(new Int16Array(4800).fill(1200, 0, 1600), 16_000);

interface Answer {
  calls?: { action: string; args: Record<string, unknown>; code?: string }[];
  said?: string;
  audioMs?: number;
  cost?: number;
  /** Captions made by another service come after the turn has ended, and so does what they cost. */
  lateCost?: number;
  drop?: boolean;
  /** Keeps talking until it is talked over. */
  endless?: boolean;
}
interface StandIn {
  io: Io;
  /** What the command printed. */
  printed: () => string;
  runs: RunFile[];
  opened: OpenMessage[];
  /** When each turn started and ended, on this machine's clock. */
  turns: { started: number; ended: number }[];
  stop: AbortController;
}
interface Settings {
  answer?: (open: OpenMessage, turn: number, test_id: string | undefined) => Answer;
  refuse?: (opened: number) => ProviderError | null;
  recorded?: string[];
  runs?: RunFile[];
  ratings?: Rating[];
  /** Breaks the connection instead of taking a result. */
  losesRuns?: boolean;
}

async function body(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

/** A folder and a listening server that are gone when the test ends. */
function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "lab-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function listen(t: TestContext, server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function standIn(t: TestContext, settings: Settings = {}): Promise<StandIn> {
  const { answer = (): Answer => ({ said: "Certainly." }), refuse = () => null, recorded = commands.commands.map((c) => c.id) } = settings;
  const runs = settings.runs ?? [];
  const opened: OpenMessage[] = [];
  const turns: StandIn["turns"] = [];
  const setup: SetupReply = {
    candidates: loadCandidates().filter((c) => !c.optional).map((c) => ({ ...c, ready: c.id !== B, missing: c.id === B ? ["ITS_API_KEY"] : [] })),
    commands,
    prices: loadPrices(),
    defaults: { silence_ms: 20, address: "sir" },
  };
  const label = { duration_ms: 300, speech_start_ms: 0, speech_end_ms: 100, peak_db: -10, noise_db: -60, recorded_at: "2026-12-25T10:00:00Z", labelled_by: "level" };

  const server = createServer(async (request, response) => {
    const send = (status: number, value?: unknown, headers = {}): void => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(value === undefined ? undefined : JSON.stringify(value));
    };
    const path = decodeURIComponent(request.url!.replace("/api/", ""));
    if (path === "login") {
      const { password } = (await body(request)) as { password: string };
      return password === PASSWORD ? send(204, undefined, { "set-cookie": "voice_lab=abc; Path=/; HttpOnly" }) : send(401, { error: "That is not the password." });
    }
    if (request.headers.cookie !== "voice_lab=abc") return send(401, { error: "Log in first." });
    if (path === "setup") return send(200, setup);
    if (path === "recordings") return send(200, recorded.map((id) => ({ set: "clean", id, label: { id, ...label } })));
    if (path.startsWith("recordings/")) return void response.writeHead(200, { "content-type": "audio/wav" }).end(RECORDING);
    if (path === "ratings") return send(200, settings.ratings ?? []);
    if (path === "clips") return send(200, []);
    if (path === "runs" && request.method === "POST") {
      if (settings.losesRuns) return void request.socket.destroy();
      const run = (await body(request)) as RunFile;
      const at = runs.findIndex((r) => r.id === run.id);
      runs.splice(at < 0 ? runs.length : at, 1, run);
      return send(201, {});
    }
    if (path === "runs") return send(200, runs.map(({ records, ...run }) => ({ ...run, turns_done: records.length, passed: 0, judged: 0 })));
    return send(200, runs.find((r) => `runs/${r.id}` === path));
  });
  const sockets = new WebSocketServer({ server, path: "/lab", verifyClient: ({ req }: { req: IncomingMessage }) => req.headers.cookie === "voice_lab=abc" });
  sockets.on("connection", (socket) => converse(socket));

  function converse(socket: WebSocket): void {
    const say = (message: RelayMessage): void => socket.send(JSON.stringify(message));
    const end = (): void => {
      turns.at(-1)!.ended = performance.now();
      say({ type: "turn.end" });
    };
    let open: OpenMessage;
    let asked: string | undefined;
    let n = 0;
    const usage = (cost_usd: number): RelayMessage => ({ type: "usage", usage: { ...noUsage("mock"), reported_cost_usd: cost_usd }, cost_usd });
    const reply = ({ calls = [], said = "", audioMs = 0, cost: money, lateCost, drop, endless }: Answer): void => {
      say({ type: "caption", who: "user", text: "PRIVATE WORDS", final: true });
      for (const [i, { action, args, code = "done" }] of calls.entries()) {
        say({ type: "tool.call", call_id: String(i), action, args });
        say({ type: "tool.result", call_id: String(i), action, took_ms: 1, result: { ok: code === "done", code: code as "done", summary: "x", data: {}, undo_id: null } });
      }
      if (audioMs > 0) socket.send(new Int16Array(audioMs * 24).fill(8000));
      if (drop) return socket.terminate();
      if (said) say({ type: "caption", who: "assistant", text: said, final: true });
      if (money !== undefined) say(usage(money));
      if (endless) return;
      end();
      if (lateCost === undefined) return;
      setTimeout(() => {
        say({ type: "caption", who: "user", text: "LATE WORDS", final: true });
        say(usage(lateCost));
      }, 5);
    };
    socket.on("message", (data, binary) => {
      if (binary) return;
      const message = JSON.parse(String(data)) as ClientMessage;
      if (message.type === "open") {
        open = message;
        opened.push(message);
        const error = refuse(opened.length);
        if (error) {
          say({ type: "error", error });
          say({ type: "closed", reason: error.message });
          socket.close();
        } else say({ type: "ready", candidate: open.candidate, model: "x", voice: open.voice, connect_ms: 12 });
      } else if (message.type === "speech.start") {
        turns.push({ started: performance.now(), ended: 0 });
        asked = message.test_id;
      } else if (message.type === "speech.end") setTimeout(() => reply(answer(open, ++n, asked)), 5);
      else if (message.type === "interrupt") {
        setTimeout(() => {
          say({ type: "interrupted" });
          end();
        }, 40);
      }
    });
  }

  const url = await listen(t, server);
  const stop = new AbortController();
  const lines: string[] = [];
  const env = { LAB_PASSWORD: PASSWORD, LAB_PORT: new URL(url).port, LAB_DATA: folder(t) };
  return { io: { env, say: (line) => lines.push(line), signal: stop.signal }, printed: () => lines.join("\n"), runs, opened, turns, stop };
}

const ON_MOCK = ["--candidate", "mock", "--from", "test"];

const turn = (test_id: string, more: Partial<RunFile["records"][number]> = {}): RunFile["records"][number] => ({
  test_id, attempt: 1, heard: "PRIVATE WORDS", said: "PRIVATE WORDS", calls: [], user_seconds: 3, assistant_seconds: 3, usage: [{ ...noUsage("mock"), reported_cost_usd: 0.001 }],
  cost_usd: 0.001, connect_ms: 300, errors: [], verdict: null,
  timings: {
    silence_wait_ms: 600, reply_ms: 1504, reply_after_end_ms: 904, tool_call_ms: null, tool_call_after_end_ms: null, model_stop_ms: null, playback_stop_ms: null,
  }, ...more,
});
const saved = (id: string, more: Partial<RunFile>): RunFile => ({
  version: 1, id, kind: "commands", candidate: A, model: "qwen3.8-omni-flash-realtime", voice: "Andre", character: "sterling", turns: "client",
  mode: "hands-free", silence_ms: 600, recordings: "clean", measured_from: "pc", started_at: "2026-12-28T10:00:00Z", ended_at: "2026-12-28T10:30:00Z", records: [], ...more,
});

// Side by side, because most of them only wait.
describe("the command line", { concurrency: true }, () => {
  test("batch plays each command in its own session, judges it, saves the run and prints a table", async (t) => {
    const answers: Record<string, Answer> = {
      "open-chrome-en": { calls: [{ action: "app.open", args: { name: "Chrome" } }], said: "Certainly, sir.", audioMs: 40, cost: 0.001, lateCost: 0.0002 },
      "volume-30-en": { calls: [{ action: "system.volume", args: { level: 13 } }], said: "Thirteen.", audioMs: 40, cost: 0.001 },
      "how-are-you-en": { said: "Very well.", audioMs: 40, cost: 0.001 },
      "open-the-report-en": { calls: [{ action: "files.find", args: {} }], said: "Which one?", audioMs: 40, cost: 0.001 },
    };
    const { io, runs, opened, printed } = await standIn(t, { answer: (open) => answers[open.test_id!]! });
    await batch([...ON_MOCK, "--only", Object.keys(answers).join(","), "--character", "vesper", "--silence", "30"], io, 100);

    assert.deepEqual(opened.map((o) => o.test_id).sort(), Object.keys(answers).sort());
    assert.deepEqual([opened[0]!.voice, opened[0]!.silence_ms, opened[0]!.address], ["tone-high", 30, "sir"]);
    assert.equal(runs.length, 1, "saved again under the same name as it grew");
    const [run] = runs;
    assert.match(run!.id, /^\d{8}-\d{6}-commands-mock-[0-9a-z]{4}$/);
    assert.deepEqual([run!.kind, run!.recordings, run!.mode, run!.silence_ms, run!.measured_from, run!.character], ["commands", "clean", "hands-free", 30, "test", "vesper"]);
    const verdicts = Object.fromEntries(run!.records.map((r) => [r.test_id, r.verdict]));
    assert.deepEqual(verdicts["volume-30-en"], { pass: false, reasons: ["system.volume: level was 13, expected 30."], false_action: false, needs_ear: false });
    assert.deepEqual([verdicts["open-chrome-en"]?.pass, verdicts["how-are-you-en"]?.pass, verdicts["open-the-report-en"]?.needs_ear], [true, true, true]);
    const chrome = run!.records.find((r) => r.test_id === "open-chrome-en")!;
    assert.ok(Math.abs(chrome.cost_usd - 0.0012) < 1e-9 && chrome.heard === "LATE WORDS", "what comes late still belongs to its command");
    // 30 ms of silence and 5 ms of thinking.
    assert.ok(chrome.timings.tool_call_ms! >= 33 && chrome.timings.tool_call_ms! < 1000, `call after ${chrome.timings.tool_call_ms} ms`);

    const text = printed();
    assert.match(text, /volume-30-en +wrong/);
    assert.match(text, /level was 13, expected 30/);
    assert.match(text, /open-the-report-en +your ear/);
    assert.match(text, /Right: 3 of 4\. Top five actions: 1 of 2\. Chit-chat that called a tool: 0 of 1\./);
    assert.match(text, /\| First sound, from the last word +\| 4 /);
    assert.match(text, /\| First sound, when nothing had to be done +\| 1 /);
    assert.doesNotMatch(text, /PRIVATE WORDS|LATE WORDS|Certainly|Thirteen|Which one/, "nothing that was said is printed");
  });

  test("batch can play several commands in one conversation, and keeps those results apart", async (t) => {
    const answers: Record<string, Answer> = {
      "open-chrome-en": { calls: [{ action: "app.open", args: { name: "Chrome" } }], said: "Certainly.", audioMs: 40 },
      "lock-pc-en": { said: "Your PC is locked.", audioMs: 40 },
      "how-are-you-en": { said: "Very well.", audioMs: 40 },
    };
    const played: string[] = [];
    const { io, runs, opened, printed } = await standIn(t, { answer: (_, _turn, test_id) => (played.push(test_id!), answers[test_id!]!) });
    await batch([...ON_MOCK, "--only", [...Object.keys(answers), "install-driver-en"].join(","), "--together", "2", "--silence", "30"], io, 0);
    assert.deepEqual([...played].sort(), Object.keys(answers).sort(), "a command that needs something before it is left out");
    assert.deepEqual(opened.map((o) => o.test_id), [played[0], played[2]], "two conversations for three commands, each at the moment of the test");
    assert.equal(runs[0]!.together, 2);
    assert.match(printed(), /Right: 2 of 3\. Chit-chat/);
    assert.equal(runs[0]!.records.find((r) => r.test_id === "lock-pc-en")!.verdict!.reasons[0], "It did not call system.lock.");
  });

  test("batch times how fast the model stops, and judges nothing then", async (t) => {
    const { io, runs, printed } = await standIn(t, { answer: () => ({ said: "A long story", audioMs: 500, endless: true }) });
    await batch([...ON_MOCK, "--interrupt", "30", "--only", "tell-a-joke-hg"], io, 0);
    const [record] = runs[0]!.records;
    assert.equal(record!.verdict, null);
    assert.ok(record!.timings.model_stop_ms! >= 38 && record!.timings.model_stop_ms! < 1000, `stopped after ${record!.timings.model_stop_ms} ms`);
    assert.match(runs[0]!.id, /-interruptions-mock-/);
    assert.match(printed(), /Until the model stopped +\| 1 /);
  });

  test("batch stops when every later command would fail too, and says what to run again", async (t) => {
    const broken = (kind: ProviderError["kind"]): ProviderError => ({ kind, code: "x", message: "The provider said no.", fatal: true });
    const spent = await standIn(t, { refuse: () => broken("quota") });
    await batch(ON_MOCK, spent.io, 0);
    assert.equal(spent.opened.length, 1);
    assert.match(spent.printed(), /every other command would fail/);
    assert.match(spent.printed(), /not played[^]*--only open-chrome-en,open-chrome-hg,open-photoshop-missing-hi/, "the ones it never came to are named as well");
    assert.equal(spent.runs[0]!.records[0]!.verdict?.reasons[0], "An error ended the turn: The provider said no.");

    const down = await standIn(t, { refuse: () => broken("network") });
    await batch(ON_MOCK, down.io, 0);
    assert.equal(down.opened.length, 3);
    assert.match(down.printed(), /3 commands in a row[^]*--only open-chrome-en,open-chrome-hg,open-photoshop-missing-hi/);
  });

  test("Ctrl+C ends a batch after the current command and keeps what was done", async (t) => {
    const { io, runs, stop } = await standIn(t, {
      answer: (_, turn) => {
        if (turn === 1) stop.abort();
        return { said: "Yes." };
      },
    });
    await batch(ON_MOCK, io, 0);
    assert.equal(runs[0]!.records.length, 1);
  });

  test("the results are kept on disk when the relay is gone at the end", async (t) => {
    const { io, printed } = await standIn(t, { answer: () => ({ said: "Yes.", drop: true }), losesRuns: true });
    await batch([...ON_MOCK, "--only", "lock-pc-en"], io, 0);
    const [name] = readdirSync(join(io.env.LAB_DATA!, "runs"));
    const run = JSON.parse(readFileSync(join(io.env.LAB_DATA!, "runs", name!), "utf8")) as RunFile;
    assert.equal(run.records[0]!.errors[0]?.code, "closed");
    assert.match(printed(), /did not take the results/);
  });

  test("cost keeps one session at the pace of a person and counts money that is reported late", async (t) => {
    const { io, runs, opened, turns, printed } = await standIn(t, { answer: () => ({ said: "Done.", audioMs: 60, cost: 0.001, lateCost: 0.0005 }) });
    await cost([...ON_MOCK, "--session", "commands"], io, 80);
    assert.equal(opened.length, 1, "one session for all ten");
    assert.equal(opened[0]!.test_id, undefined);
    const [run] = runs;
    assert.deepEqual([run!.kind, run!.script, run!.recordings, run!.records.length], ["cost", "commands", "clean", 10]);
    assert.deepEqual(run!.records.map((r) => r.test_id), loadSessions(commands).sessions.commands.ids);
    const money = run!.records.reduce((sum, r) => sum + r.cost_usd, 0);
    assert.ok(Math.abs(money - 0.015) < 1e-9, `$${money}, with what came after the end of each turn`);
    // The next line waits until 60 ms of reply would have been heard, and then 80 ms more.
    const gaps = turns.slice(1).map((turn, i) => turn.started - turns[i]!.ended);
    assert.ok(Math.min(...gaps) >= 125, `shortest wait ${Math.min(...gaps)} ms`);
    // Ten turns of 120 ms and 60 ms are 1.8 seconds of speech for $0.015.
    const rupees = (0.015 * loadPrices().usd_inr.rate) / (1.8 / 60);
    assert.match(printed(), new RegExp(`so ₹${rupees.toFixed(2)} a voice minute`));
    assert.match(printed(), /\| First sound, from the last word +\| 10 /, "and how quick it was");
    assert.doesNotMatch(printed(), /Until the model stopped/, "nobody talked over it");
  });

  test("a scripted session stops when its time is up", async (t) => {
    const { io, runs, printed } = await standIn(t, { answer: () => ({ said: "Done.", audioMs: 40, cost: 0.001 }) });
    const { measure } = await import("../src/cli/cost.ts");
    const { Lab } = await import("../src/cli/lab.ts");
    const { readChoice } = await import("../src/cli/talk.ts");
    const lab = await Lab.login(io);
    const setup = await lab.get<SetupReply>("setup");
    const clip = { samples: decodeWav(RECORDING).samples, speech_start_ms: 0, speech_end_ms: 100 };
    const lines = Array.from({ length: 50 }, (_, i) => ({ test_id: String(i + 1), clip }));
    const about = { pauseMs: 0, choice: readChoice({ candidate: "mock", from: "test" }, setup), setup, lab, io };
    await measure("chat", lines, { ...about, minutes: 0.015 });
    assert.ok(runs[0]!.records.length >= 1 && runs[0]!.records.length <= 8, `${runs[0]!.records.length} turns in 0.9 seconds`);
    assert.doesNotMatch(printed(), /ran out/);
    await measure("long", lines.slice(0, 2), { ...about, minutes: 0.05 });
    assert.match(printed(), /meant to last 0\.05 minutes, but the lines ran out/);
  });

  test("a cost session that breaks off is saved, but says that it does not count", async (t) => {
    const { io, runs, printed } = await standIn(t, { answer: (_, turn) => ({ said: "Done.", audioMs: 40, cost: 0.001, drop: turn === 3 }) });
    await cost([...ON_MOCK, "--session", "commands"], io, 0);
    assert.equal(runs[0]!.records.length, 3);
    assert.match(printed(), /broke off after 3 turns[^]*Run it again with --session commands/);
  });

  test("cost checks that everything is there before it spends money", async (t) => {
    const few = await standIn(t, { recorded: ["open-chrome-en"] });
    await assert.rejects(cost(ON_MOCK, few.io, 0), /Record these commands on the test page first: open-youtube-hg/);
    await assert.rejects(cost([...ON_MOCK, "--session", "chat"], few.io, 0), /lines have not been spoken yet\. Run prepare-scripts first/);
    assert.equal(few.opened.length, 0);
  });

  test("a soak goes on after a lost session and a refusal, and records both", async (t) => {
    const { io, runs, opened, printed, stop } = await standIn(t, {
      recorded: ["open-chrome-en", "lock-pc-en"],
      answer: (_, turn) => {
        if (opened.length === 3 && turn === 2) stop.abort();
        return { said: "Yes.", audioMs: 40, cost: 0.001, drop: opened.length === 1 && turn === 2 };
      },
      refuse: (n) => (n === 2 ? { kind: "rate_limit", code: "429", message: "Too many sessions.", fatal: true } : null),
    });
    await soak([...ON_MOCK, "--minutes", "5"], io, 0);
    const [run] = runs;
    assert.equal(run!.kind, "soak");
    assert.deepEqual(run!.records.map((r) => r.errors.map((e) => e.kind)), [[], ["network"], ["rate_limit"], [], []]);
    assert.deepEqual(run!.records.map((r) => r.test_id), ["open-chrome-en", "lock-pc-en", "open-chrome-en", "lock-pc-en", "open-chrome-en"]);
    assert.match(printed(), /5 turns\. Sessions lost: 1\. Rate limits: 1\. All errors: network 1, rate_limit 1\./);
  });

  test("a soak ends in time, without starting a turn that would run over", async (t) => {
    const { io, runs } = await standIn(t, { answer: () => ({ said: "Yes.", audioMs: 40 }) });
    const began = performance.now();
    await soak([...ON_MOCK, "--minutes", "0.01"], io, 0);
    // Turns take 125 ms or more, so four fit into 600 ms and a fifth would end too late.
    const turns = runs[0]!.records.length;
    assert.ok(turns >= 1 && turns <= 4, `${turns} turns`);
    assert.ok(performance.now() - began < 10_000);
  });

  test("limits works with costs given by hand, with measured ones, and with none", async (t) => {
    const { io, printed } = await standIn(t);
    const warned: string[] = [];
    const run = (...args: string[]): Promise<number> => main(["limits", ...args], io, (line) => warned.push(line));
    assert.equal(await run("--cost", `${A}=0.85`, "--cost", "c=1.2"), 0);
    assert.match(printed(), /\| A +\| given by hand \| 20 a day/);
    assert.equal(await run("--cost", "nobody=1"), 1);
    assert.match(warned.at(-1)!, /--cost needs a model and rupees/);
    assert.equal(await run(), 0);
    assert.match(printed(), /\| A +\| 5-minute chat +\| not measured/);
  });

  test("report compares with the targets, says what is missing, and recommends nothing", async (t) => {
    const right = { pass: true, reasons: [], false_action: false, needs_ear: false };
    const { io, printed } = await standIn(t, {
      runs: [
        saved("run-1", { records: [turn("how-are-you-en", { verdict: right }), turn("open-chrome-en", { verdict: { ...right, pass: false } }), turn("stop-windows-update-hg", { verdict: { ...right, needs_ear: true } })] }),
        saved("run-2", { kind: "cost", script: "chat", records: [turn("1")] }),
        saved("run-3", { kind: "soak", records: [turn("1"), turn("2", { errors: [{ kind: "rate_limit", code: "429", message: "x", fatal: false }] })] }),
        saved("run-4", { candidate: C, measured_from: "server", records: [turn("open-chrome-en", { verdict: right })] }),
        saved("run-5", { candidate: B, measured_from: "test", records: [turn("open-chrome-en", { verdict: right })] }),
        saved("run-6", {
          candidate: C, measured_from: "server", kind: "cost", script: "commands",
          records: [turn("1", { usage: [{ ...noUsage("mock"), reported_cost_usd: 0.001 }, { ...noUsage("mock"), reported_cost_usd: 0.003, estimated: true }] })],
        }),
      ],
      ratings: [{ at: "2026-12-28T11:00:00Z", candidate: A, voice: "Andre", character: "sterling", question: "voice", score: 4, note: "PRIVATE WORDS" }],
    });
    assert.equal(await main(["report"], io, assert.fail), 0);
    const text = printed();
    const row = (name: string): string[] => text.split("\n").find((line) => line.startsWith(`| ${name}`))!.split("|").map((cell) => cell.trim()).slice(2, -1);
    assert.deepEqual(row("Reply, hands-free"), ["1.00 s / 1.80 s", "1.50 s (missed) / 1.50 s (met), 5 turns", "not measured", "1.50 s (missed) / 1.50 s (met), 2 turns"]);
    assert.deepEqual(row("Reply, from the end of the turn").slice(1, 2), ["0.90 s (met) / 0.90 s (met), 5 turns"]);
    assert.deepEqual(row("Right action, all commands, hands-free"), ["90%", "66%, 2 of 3 (missed)", "not measured", "100%, 1 of 1 (met)"]);
    assert.deepEqual(row("Chit-chat that called a tool"), ["at most 2%", "0 of 1 (met)", "not measured", "not measured"]);
    assert.deepEqual(row("Best voice for Sterling"), ["4", "Andre: 4 (met)", "not measured", "not measured"]);
    // $0.001 for a tenth of a minute.
    assert.deepEqual(row("A voice minute, 5-minute chat"), ["recorded", `₹${(0.01 * loadPrices().usd_inr.rate).toFixed(2)}`, "not measured", "not measured"]);
    assert.deepEqual(row("Stability"), ["recorded", "30 minutes, 2 turns, sessions lost: 0, errors: rate_limit 1", "not measured", "not measured"]);
    assert.deepEqual(row("Hinglish, how natural it sounds"), ["4", "not measured", "not measured", "not measured"]);
    assert.match(text, /The times of C were taken on the server/);
    assert.match(text, /- 75% of the cost of C in run run-6 is worked out/);
    assert.doesNotMatch(text, /% of the cost of A/);
    assert.match(text, /For A, the words of 1 answer have not been judged by a person yet/);
    assert.match(text, /Wrong with A: open-chrome-en\./);
    assert.match(text, /## Plan limits/);
    assert.match(text, /Written by hand, not by this tool/);
    assert.doesNotMatch(text, /PRIVATE WORDS|recommend/i, "no words that were spoken, and no advice");

    const out = join(folder(t), "tables.md");
    assert.equal(await main(["report", "--out", out], io, assert.fail), 0);
    assert.match(readFileSync(out, "utf8"), /^Made by the report command/);
  });

  test("every wrong start says what to do next", async (t) => {
    const { io, printed } = await standIn(t);
    const warned: string[] = [];
    const run = (args: string[], env = {}): Promise<number> => main(args, { ...io, env: { ...io.env, ...env } }, (line) => warned.push(line));
    const says = async (what: RegExp, args: string[], env = {}): Promise<void> => {
      assert.equal(await run(args, env), 1, args.join(" "));
      assert.match(warned.at(-1)!, what);
    };
    await says(/There is no command "dance"/, ["dance"]);
    await says(/LAB_PASSWORD is not set/, ["batch"], { LAB_PASSWORD: "" });
    await says(/not the password\. It is read from LAB_PASSWORD/, ["batch"], { LAB_PASSWORD: "wrong" });
    await says(/Nothing answers at http:\/\/localhost:1\./, ["batch", "--relay", "http://localhost:1/"]);
    await says(/--relay needs an address/, ["batch", "--relay", "localhost"]);
    await says(/Unknown option '--password'/, ["batch", "--password", "x"]);
    await says(/--candidate with one of [a-z]/, ["batch"]);
    await says(/no voice model "gpt"/, ["batch", "--candidate", "gpt"]);
    await says(/Set ITS_API_KEY on the server/, ["batch", "--candidate", "B"]);
    await says(/--voice must be one of: tone-low, tone-high/, ["batch", "--candidate", "mock", "--voice", "Andre"]);
    await says(/leave out --turns provider/, ["batch", "--candidate", "mock", "--mode", "push-to-talk", "--turns", "provider"]);
    await says(/Not found there: open-crome/, ["batch", "--candidate", "mock", "--only", "open-crome"]);
    await says(/None of these commands has been recorded/, ["batch", "--candidate", "mock", "--set", "noise"]);
    await says(/--minutes must be a number up to 40/, ["soak", "--candidate", "mock", "--minutes", "90"]);
    assert.equal(await run(["cost", "--help"]), 0);
    assert.match(printed(), /--session <name>/);
    assert.equal(existsSync(join(io.env.LAB_DATA!, "runs")), false);
  });

  test("a slip in a file of the lab is explained, but a fault in the program shows only its place", () => {
    assert.equal(explain(new Error('limits.json: "users" must be a number.'), "usage"), 'limits.json: "users" must be a number.');
    for (const fault of [new TypeError("PRIVATE WORDS"), new SyntaxError("PRIVATE WORDS"), Object.assign(new Error("PRIVATE WORDS"), { code: "EIO" }), null]) {
      const text = explain(fault, "usage");
      assert.match(text, /^The command stopped because of a fault in the program \(/);
      assert.doesNotMatch(text, /PRIVATE/);
    }
    assert.match(explain(new TypeError("x"), ""), /TypeError at cli\.test\.ts:\d+/);
  });

  test("cost-sessions.yaml has enough to say, and a slip in it is named", (t) => {
    const { sessions } = loadSessions(commands);
    assert.equal(sessions.commands.ids.length, 10);
    // At a brisk 9 seconds for a line and its reply.
    for (const script of [sessions.chat, sessions.long]) assert.ok(script.lines.length * 9 >= script.minutes * 60, `${script.lines.length} lines`);

    const path = join(folder(t), "cost-sessions.yaml");
    const slip = (ids: string, line: string): string =>
      `sessions:\n  commands: { ids: [${ids}] }\n  chat: { minutes: 5, lines: [Hello] }\n  long:\n    minutes: 20\n    lines:\n      - ${line}\n`;
    for (const [text, what] of [
      [slip("open-crome", "Hello"), /not in commands\.yaml: open-crome/],
      [slip("open-chrome-en", "Make a note: call Rahul"), /long needs its minutes and a list of lines/],
      ["sessions: [", /cannot be read/],
    ] as const) {
      writeFileSync(path, text);
      assert.throws(() => loadSessions(commands, path), what);
    }
  });

  test("it runs as a program and says by its exit code whether it worked", async () => {
    const program = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));
    const run = promisify(execFile);
    const { stdout } = await run(process.execPath, [program, "limits", "--cost", "A=0.5"]);
    assert.match(stdout, /### What reaches you/);
    await assert.rejects(run(process.execPath, [program, "dance"]), (error: { code: number; stderr: string }) => error.code === 1 && /no command "dance"/.test(error.stderr));
  });
});

// By itself, because turning so many lines into sound keeps the machine busy.
test("prepare-scripts speaks every line once, waits when it is told to, and keeps what it has", async (t) => {
  const dir = folder(t);
  const { speaker, sessions } = loadSessions(commands);
  const all = sessions.chat.lines.length + sessions.long.lines.length;
  const asked: { voice: string; input: string; key: string | undefined }[] = [];
  // A tone from 100 to 200 ms, in a quarter of a second.
  const beep = new Int16Array(6000);
  for (let i = 2400; i < 4800; i++) beep[i] = Math.round(9000 * Math.sin(i / 8));
  let refusing = true;
  const url = await listen(t, createServer(async (request, response) => {
    const { voice, input } = (await body(request)) as { voice: string; input: string };
    if (refusing) return void response.writeHead(401, { "content-type": "application/json" }).end('{"error":{"code":401}}');
    asked.push({ voice, input, key: request.headers.authorization });
    if (asked.length === 2) return void response.writeHead(429, { "content-type": "application/json" }).end('{"error":{"code":429}}');
    response.writeHead(200, { "content-type": "audio/pcm;rate=24000;channels=1" }).end(Buffer.from(beep.buffer));
  }));
  const printed: string[] = [];
  const io: Io = { env: { LAB_DATA: dir }, say: (line) => printed.push(line), signal: new AbortController().signal };
  await assert.rejects(prepareScripts([], io), new RegExp(`OPENROUTER_API_KEY is not set, so the ${all} missing lines cannot be spoken`));

  const env = { ...io.env, OPENROUTER_API_KEY: "test-key", OPENROUTER_BASE_URL: url };
  await assert.rejects(prepareScripts([], { ...io, env }, [1]), /Line 1 could not be spoken\. OpenRouter refused the key.* The 0 lines made so far are kept/);
  refusing = false;
  await prepareScripts([], { ...io, env }, [1]);
  assert.equal(asked.length, all + 1, "one was tried again");
  assert.deepEqual(asked[0], { voice: speaker.voice, input: sessions.chat.lines[0], key: "Bearer test-key" });
  assert.match(printed.at(-1)!, new RegExp(`${all} lines are ready: ${Math.round(all / 4)} seconds of speech, about ₹`));

  const [clip] = spokenLines(env, speaker, sessions.chat.lines);
  assert.ok(Math.abs(clip!.speech_start_ms - 100) <= 20 && Math.abs(clip!.speech_end_ms - 200) <= 20);
  assert.equal(decodeWav(readFileSync(lineFile(env, speaker, sessions.long.lines[0]!))).rate, 16_000);

  await prepareScripts([], io);
  assert.match(printed.at(-1)!, /spoken already/, "no key is needed once all are there");
  assert.equal(asked.length, all + 1);
});
