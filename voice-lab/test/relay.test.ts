import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { WebSocket } from "ws";
import { encodeWav } from "../src/audio/pcm.ts";
import { LabDriver, type SocketLike } from "../src/client/driver.ts";
import type { ActionDef, ActionResult, Catalogue, CommandSet } from "../src/content/types.ts";
import type {
  Candidate, ClientMessage, ClipInfo, OpenMessage, PriceTable, Rating, RecordingInfo, RecordingLabel, RelayMessage, RunFile,
  RunInfo, SetupReply, ToolResult, VoiceProvider, VoiceSession, VoiceSessionEvents, VoiceSessionOptions,
} from "../src/contract.ts";
import { wholePrompt } from "../src/contract.ts";
import { noUsage, SessionEmitter } from "../src/providers/emitter.ts";
import { createMockProvider } from "../src/providers/mock.ts";
import { createRelay, type RelayOptions } from "../src/relay/server.ts";

// -- A small world to test in -----------------------------------------------------------------

const PASSWORD = "a long enough password";
const KEY = "sk-very-secret-key";
const result = (code: ActionResult["code"], summary: string): ActionResult => ({ ok: code === "done", code, summary, data: {}, undo_id: null });
const action = (id: string, properties: ActionDef["parameters"]["properties"]): ActionDef => ({
  number: 1, id, kind: "action", group: "apps", runs_on: "pc", tier: "everyday", summary: id, description: `Does ${id}.`,
  parameters: { type: "object", properties: properties ?? {} },
});
const catalogue: Catalogue = {
  version: 1,
  actions: [
    action("app.open", { name: { type: "string", description: "The app." } }),
    action("files.find", { query: { type: "string", description: "The words." } }),
    action("files.open", { ref: { type: "string", description: "The file." } }),
  ],
};
const commands: CommandSet = {
  version: 1,
  now: { date: "2026-12-25", time: "10:24", weekday: "Friday", time_zone: "Asia/Kolkata", city: "Indore" },
  default_replies: { "app.open": result("done", "The app is open."), "files.find": result("done", "Found 3 files.") },
  commands: [
    {
      id: "open-budget", say: "Open the budget sheet.", lang: "en", topic: "find", before: "The user was just talking about invoices.",
      expect: { outcome: "action", calls: [[{ action: "files.find", args: { query: { has: "budget" } } }, { action: "files.open", args: { ref: "f_12" } }]] },
      replies: { "files.find": [result("done", "Found budget.xlsx."), result("not_found", "Nothing more.")], "files.open": [result("done", "Opened budget.xlsx.")] },
    },
  ],
};
const candidate = (id: string, needs: string[] = []): Candidate => ({
  id, letter: "A", name: `The ${id} voice`, model: id, needs,
  voices: [{ id: "tone-low", suits: "either", note: "" }, { id: "tone-own-script", suits: "either", note: "", hindi_script: "Devanagari" }],
  default_voice: { sterling: "tone-low", vesper: "tone-low" }, options: {},
});
const candidates = [candidate("mock"), candidate("cloud", ["CLOUD_KEY"])];
const price = { source: "test", checked: "2026-12-25" };
const prices: PriceTable = {
  usd_inr: { rate: 90, date: "2026-12-25", source: "test" },
  models: { mock: { ...price, input_text: 0, input_audio: 0, output_audio: 0 }, cloud: { ...price, input_audio: 1, output_audio: 2 } },
};

/** A model that does only what the test tells it to. */
class FakeVoice extends SessionEmitter implements VoiceSession {
  readonly options: VoiceSessionOptions;
  readonly told: string[] = [];
  readonly results: [callId: string, result: ToolResult][] = [];
  audio = Buffer.alloc(0);
  constructor(options: VoiceSessionOptions) {
    super();
    this.options = options;
  }
  fire<E extends keyof VoiceSessionEvents>(event: E, ...args: VoiceSessionEvents[E]): void {
    this.emit(event, ...args);
  }
  sendAudio(frame: Uint8Array): void {
    this.audio = Buffer.concat([this.audio, frame]);
  }
  commitUserTurn(): void {
    this.told.push("commit");
  }
  sendText(text: string): void {
    this.told.push(`text ${text}`);
  }
  sendToolResult(callId: string, value: ToolResult): void {
    this.results.push([callId, value]);
  }
  cancelReply(heardMs: number): void {
    this.told.push(`cancel ${heardMs}`);
  }
  updateContext(): void {}
  close(): Promise<void> {
    this.told.push("close");
    return Promise.resolve();
  }
}

const folder = await mkdtemp(join(tmpdir(), "voice-lab-test-"));
const running: (() => Promise<void>)[] = [];
after(async () => {
  await Promise.all(running.map((stop) => stop()));
  await rm(folder, { recursive: true, force: true });
});
let folders = 0;

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  json<T>(): T;
}
type Headers = Record<string, string>;

interface Lab {
  port: number;
  dataDir: string;
  webDir: string;
  /** Every line of the log. */
  log: string[];
  /** The fake models that were connected, in order. */
  voices: FakeVoice[];
  cookie: string;
  close(): Promise<void>;
  /** Sends the path exactly as it is written, which `fetch` does not. */
  ask(method: string, path: string, body?: Uint8Array | object, headers?: Headers): Promise<Answer>;
}

async function lab(options: Partial<RelayOptions> = {}, login = true): Promise<Lab> {
  const home = join(folder, String(++folders));
  const [dataDir, webDir] = [join(home, "data"), join(home, "web")];
  await mkdir(join(webDir, "models"), { recursive: true });
  await writeFile(join(home, "secret.txt"), "not for the page");
  await writeFile(join(webDir, "index.html"), "<!doctype html><title>Voice lab</title>");
  await writeFile(join(webDir, "app.js"), "export {};");
  await writeFile(join(webDir, ".hidden"), "not for the page");
  await writeFile(join(webDir, "models", "speech.wasm"), new Uint8Array(8));
  const log: string[] = [];
  const voices: FakeVoice[] = [];
  const relay = await createRelay({
    port: 0, password: PASSWORD, dataDir, webDir, env: { CLOUD_KEY: KEY }, log: (line) => log.push(line), actionDelayMs: () => 5,
    content: { catalogue, commands, candidates, prices },
    createProvider: ({ id }): VoiceProvider => ({
      id,
      connect: (o) => {
        voices.push(new FakeVoice(o));
        return Promise.resolve(voices.at(-1)!);
      },
      health: () => Promise.resolve({ ok: true, detail: "" }),
    }),
    ...options,
  });
  running.push(relay.close);
  const it: Lab = {
    port: relay.port, dataDir, webDir, log, voices, cookie: "", close: relay.close,
    ask: (method, path, body, headers = {}) =>
      new Promise((resolve, reject) => {
        const bytes = body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body);
        const all = { ...(it.cookie ? { cookie: it.cookie } : {}), ...headers };
        const request = httpRequest({ host: "127.0.0.1", port: relay.port, method, path, headers: all, agent: false }, (response) => {
          const parts: Buffer[] = [];
          response.on("data", (part: Buffer) => parts.push(part));
          response.on("end", () => {
            const got = Buffer.concat(parts);
            resolve({ status: response.statusCode!, headers: response.headers, body: got, json: <T>() => JSON.parse(got.toString()) as T });
          });
        });
        request.on("error", reject);
        request.end(bytes);
      }),
  };
  if (login) it.cookie = cookieOf(await it.ask("POST", "/api/login", { password: PASSWORD }));
  return it;
}
const cookieOf = (answer: Answer): string => answer.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";

/** The page's end of /lab. */
interface Page {
  socket: WebSocket;
  /** The size of a sound message, or the message itself, in the order in which they came. */
  order: (number | RelayMessage["type"])[];
  messages: RelayMessage[];
  audio: Buffer;
  closed: boolean;
  send(message: ClientMessage | Buffer | string): void;
  /** Waits until this has happened. A test that waits for nothing fails after five seconds. */
  until(what: string, test: () => boolean): Promise<void>;
  of<T extends RelayMessage["type"]>(type: T): Extract<RelayMessage, { type: T }>[];
}

async function page(at: Lab, headers: Headers = {}): Promise<Page> {
  const socket = new WebSocket(`ws://127.0.0.1:${at.port}/lab`, { headers: { cookie: at.cookie, ...headers } });
  const it: Page = {
    socket, order: [], messages: [], audio: Buffer.alloc(0), closed: false,
    send: (message) => socket.send(typeof message === "string" || Buffer.isBuffer(message) ? message : JSON.stringify(message)),
    until: async (what, happened) => {
      const limit = performance.now() + 5000;
      while (!happened()) {
        assert.ok(performance.now() < limit, `Still waiting for ${what}. Got: ${JSON.stringify(it.messages)}`);
        await new Promise((r) => setTimeout(r, 2));
      }
    },
    of: <T extends RelayMessage["type"]>(type: T) => it.messages.filter((m): m is Extract<RelayMessage, { type: T }> => m.type === type),
  };
  socket.on("message", (data: Buffer, binary) => {
    if (binary) it.audio = Buffer.concat([it.audio, data]);
    else it.messages.push(JSON.parse(data.toString()) as RelayMessage);
    it.order.push(binary ? data.length : it.messages.at(-1)!.type);
  });
  socket.on("close", () => (it.closed = true));
  await once(socket, "open");
  return it;
}

const opening: OpenMessage = { type: "open", candidate: "cloud", character: "sterling", voice: "tone-low", turns: "client", silence_ms: 600, address: "sir" };

async function talk(at: Lab, open: Partial<OpenMessage> = {}): Promise<{ page: Page; voice: FakeVoice }> {
  const it = await page(at);
  it.send({ ...opening, ...open });
  await it.until("ready", () => it.of("ready").length === 1);
  return { page: it, voice: at.voices.at(-1)! };
}

/** The status with which the relay refuses a WebSocket, or 101 when it accepts it. */
function knock(at: Lab, headers: Headers, path = "/lab"): Promise<number> {
  const socket = new WebSocket(`ws://127.0.0.1:${at.port}${path}`, { headers });
  return new Promise((resolve, reject) => {
    socket.on("open", () => (socket.close(), resolve(101)));
    socket.on("unexpected-response", (request, response) => (request.destroy(), resolve(response.statusCode!)));
    socket.on("error", reject);
  });
}

const wav = (seconds: number, rate = 16_000, level = 1000): Uint8Array => encodeWav(new Int16Array(seconds * rate).fill(level), rate);
const label: RecordingLabel = {
  id: "open-chrome", duration_ms: 500, speech_start_ms: 100, speech_end_ms: 400, peak_db: -6, noise_db: -60, recorded_at: "2026-12-25T05:00:00Z", labelled_by: "level",
};

// -- Who gets in ------------------------------------------------------------------------------

test("five wrong passwords close the door for a minute, also for the right one", async () => {
  let clock = Date.UTC(2026, 11, 25);
  const at = await lab({ now: () => clock }, false);
  const tryIt = async (password: unknown): Promise<number> => (await at.ask("POST", "/api/login", { password })).status;
  for (const wrong of ["wrong", "", undefined, 12, `${PASSWORD} `]) assert.equal(await tryIt(wrong), 401);
  assert.equal(await tryIt(PASSWORD), 429);
  clock += 59_000;
  const refused = await at.ask("POST", "/api/login", { password: PASSWORD });
  assert.deepEqual([refused.status, refused.headers["retry-after"]], [429, "1"]);
  // Cloudflare says who asks. A stranger who guesses must not keep the owner out.
  const from = (visitor: string, password: string): Promise<Answer> => at.ask("POST", "/api/login", { password }, { "cf-connecting-ip": visitor });
  assert.equal((await from("203.0.113.7", PASSWORD)).status, 204);
  for (let i = 0; i < 5; i++) assert.equal((await from("198.51.100.9", "wrong")).status, 401);
  assert.equal((await from("198.51.100.9", PASSWORD)).status, 429);
  assert.equal((await from("203.0.113.7", PASSWORD)).status, 204);
  assert.deepEqual(at.log.map((line) => (JSON.parse(line) as { event: string }).event), ["too_many_wrong_passwords", "too_many_wrong_passwords"]);
  assert.match(refused.json<{ error: string }>().error, /Wait a minute/);
  clock += 1000;
  const right = await at.ask("POST", "/api/login", { password: PASSWORD });
  assert.equal(right.status, 204);
  const cookie = right.headers["set-cookie"]![0]!;
  for (const part of ["HttpOnly", "SameSite=Strict", "Path=/"]) assert.ok(cookie.includes(part), cookie);

  // Four wrong ones and then the right one start the count again.
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 4; i++) assert.equal(await tryIt("wrong"), 401);
    assert.equal(await tryIt(PASSWORD), 204);
  }
});

test("everything but health and login needs the login", async () => {
  const at = await lab({}, false);
  assert.deepEqual((await at.ask("GET", "/api/health")).json(), { ok: true });
  const all: [string, string][] = [
    ["GET", "/api/setup"], ["GET", "/api/recordings"], ["GET", "/api/recordings/clean/a.wav"], ["PUT", "/api/recordings/clean/a.wav"],
    ["PUT", "/api/recordings/clean/a.json"], ["DELETE", "/api/recordings/clean/a"], ["GET", "/api/runs"], ["GET", "/api/runs/a"],
    ["POST", "/api/runs"], ["GET", "/api/ratings"], ["POST", "/api/ratings"], ["GET", "/api/clips"], ["POST", "/api/clips"],
    ["GET", "/api/clips/a.wav"], ["GET", "/api/backup.zip"], ["POST", "/api/logout"], ["GET", "/api/anything"],
  ];
  for (const cookie of ["", "voice_lab=guess", "voice_lab="]) {
    for (const [method, path] of all) assert.equal((await at.ask(method, path, undefined, { cookie })).status, 401, `${method} ${path}`);
    assert.equal(await knock(at, { cookie }), 401);
  }
  // The login works, and ends when the owner says so.
  at.cookie = cookieOf(await at.ask("POST", "/api/login", { password: PASSWORD }));
  assert.equal((await at.ask("GET", "/api/runs")).status, 200);
  assert.equal(await knock(at, { cookie: at.cookie }), 101);
  assert.equal((await at.ask("POST", "/api/logout")).status, 204);
  assert.equal((await at.ask("GET", "/api/runs")).status, 401);
});

test("another website in the same browser gets nowhere", async () => {
  const at = await lab({ env: { LAB_ALLOWED_HOSTS: "lab.example, other.example, .tunnel.example" } });
  const here = `localhost:${at.port}`;
  const rating: Rating = { at: "2026-12-25T05:00:00Z", candidate: "mock", voice: "tone-low", character: "sterling", question: "voice", score: 4, note: "" };
  const post = async (headers: Headers): Promise<number> => (await at.ask("POST", "/api/ratings", rating, headers)).status;

  for (const host of [here, `127.0.0.1:${at.port}`, "lab.example", "OTHER.example:443", "four-random-words-here.tunnel.example"]) {
    assert.equal(await post({ host, origin: `http://${host}` }), 201, host);
    assert.equal(await knock(at, { cookie: at.cookie, host, origin: `http://${host}` }), 101, host);
  }
  // The batch runner is no browser and does not say where it comes from.
  assert.equal(await post({}), 201);

  for (const origin of ["https://evil.example", "null", "http://localhost", `http://localhost:${at.port + 1}`, `http://${here}.evil.example`, ""]) {
    assert.equal(await post({ host: here, origin }), 403, origin);
    assert.equal(await knock(at, { cookie: at.cookie, host: here, origin }), 403, origin);
  }
  assert.equal(await post({ host: here, "sec-fetch-site": "cross-site" }), 403);
  // A website that has pointed its own name at this computer.
  for (const host of ["evil.example", `evil.example:${at.port}`, "localhost.evil.example", "localhost@evil.example", "[::1]", "tunnel.example", ".tunnel.example", "eviltunnel.example", "a.tunnel.example.evil.example"]) {
    for (const path of ["/", "/api/health", "/api/ratings"]) assert.equal((await at.ask("GET", path, undefined, { host })).status, 403, host);
    assert.equal(await knock(at, { cookie: at.cookie, host, origin: `http://${host}` }), 403, host);
  }
  // Its guesses do not count, or it could lock the owner out.
  for (let i = 0; i < 6; i++) assert.equal((await at.ask("POST", "/api/login", { password: "x" }, { host: here, origin: "https://evil.example" })).status, 403);
  assert.equal((await at.ask("POST", "/api/login", { password: PASSWORD })).status, 204);
});

test("under its public name, the page is only for https", async () => {
  const at = await lab({ env: { LAB_ALLOWED_HOSTS: ".tunnel.example" } }, false);
  const host = "four-random-words.tunnel.example";
  const ask = (method: string, headers: Headers): Promise<Answer> =>
    at.ask(method, method === "GET" ? "/?a=1" : "/api/login", method === "GET" ? undefined : { password: PASSWORD }, headers);
  const open = await ask("GET", { host, "x-forwarded-proto": "http" });
  assert.deepEqual([open.status, open.headers.location], [308, `https://${host}/?a=1`]);
  assert.equal((await ask("POST", { host, "x-forwarded-proto": "http" })).status, 403);

  const secure = { host, "x-forwarded-proto": "https" };
  assert.match(String((await ask("GET", secure)).headers["strict-transport-security"]), /^max-age=\d+$/);
  const login = await ask("POST", { ...secure, origin: `https://${host}` });
  // The login never goes out over http.
  assert.match(login.headers["set-cookie"]![0]!, /; HttpOnly; SameSite=Strict; .*; Secure$/);
  assert.equal(await knock(at, { ...secure, cookie: cookieOf(login), origin: `https://${host}` }), 101);
  // Somebody on the way can put a page under the same name, but only by http.
  assert.equal((await ask("POST", { ...secure, origin: `http://${host}` })).status, 403);
  assert.equal(await knock(at, { ...secure, cookie: cookieOf(login), origin: `http://${host}` }), 403);

  const local = await ask("POST", {});
  assert.doesNotMatch(local.headers["set-cookie"]![0]!, /Secure/);
  assert.equal(local.headers["strict-transport-security"], undefined);
});

test("only a few conversations at once, and none goes on after its login has ended", async () => {
  const at = await lab();
  const mine = at.cookie;
  const pages = [await page(at), await page(at)];
  at.cookie = cookieOf(await at.ask("POST", "/api/login", { password: PASSWORD }));
  const others = await Promise.all([1, 2, 3, 4].map(() => page(at)));
  assert.equal(await knock(at, { cookie: at.cookie }), 503);

  assert.equal((await at.ask("POST", "/api/logout", undefined, { cookie: mine })).status, 204);
  for (const it of pages) await it.until("the end", () => it.closed);
  assert.deepEqual(pages.map((it) => it.of("closed")[0]!.reason), ["You have signed out.", "You have signed out."]);
  assert.ok(others.every((it) => !it.closed));
  assert.equal(await knock(at, { cookie: at.cookie }), 101);
});

test("a connection on which nothing is said gets a sign of life twice a minute", async (t) => {
  const at = await lab();
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { page: it } = await talk(at);
  let signs = 0;
  it.socket.on("ping", () => signs++);
  for (const seen of [1, 2, 3]) {
    t.mock.timers.tick(30_000);
    await it.until("a sign of life", () => signs === seen);
  }
});

// -- The page and the files -------------------------------------------------------------------

test("the page is served with strict headers, and nothing outside its folder is", async () => {
  const at = await lab({}, false);
  const index = await at.ask("GET", "/");
  assert.equal(index.status, 200);
  assert.match(index.body.toString(), /Voice lab/);
  assert.equal(index.headers["content-type"], "text/html; charset=utf-8");
  const policy = String(index.headers["content-security-policy"]);
  for (const part of ["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:", "frame-ancestors 'none'"]) {
    assert.ok(policy.includes(part), policy);
  }
  assert.ok(!policy.includes("unsafe-inline") && !policy.includes("'unsafe-eval'"), policy);
  assert.match(String(index.headers["permissions-policy"]), /microphone=\(self\)/);
  assert.equal(index.headers["x-content-type-options"], "nosniff");
  assert.equal((await at.ask("GET", "/app.js")).headers["content-type"], "text/javascript; charset=utf-8");
  const wasm = await at.ask("GET", "/models/speech.wasm");
  assert.deepEqual([wasm.headers["content-type"], wasm.body.length], ["application/wasm", 8]);

  // Large files are not sent twice.
  const again = await at.ask("GET", "/models/speech.wasm", undefined, { "if-none-match": wasm.headers.etag! });
  assert.deepEqual([again.status, again.body.length], [304, 0]);
  const head = await at.ask("HEAD", "/app.js");
  assert.deepEqual([head.status, head.body.length, head.headers["content-length"]], [200, 0, "10"]);

  for (const path of [
    "/models", "/models/", "/nothing.js", "/.hidden", "/../secret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/models/../../secret.txt",
    "/models/..%2f..%2fsecret.txt", "//secret.txt", "/..\\secret.txt", "/..%5csecret.txt", "/app.js%00.html", "/api", "/index.html/",
  ]) {
    const answer = await at.ask("GET", path);
    assert.equal(answer.status, 404, path);
    assert.ok(!answer.body.includes("not for the page"), path);
  }
  assert.equal((await at.ask("GET", "/%")).status, 400);
  assert.equal((await at.ask("POST", "/")).status, 405);
  assert.equal((await at.ask("DELETE", "/api/health")).status, 405);
});

test("a page that was never built says how to build it", async () => {
  const at = await lab({ webDir: join(folder, "nowhere") }, false);
  const answer = await at.ask("GET", "/");
  assert.equal(answer.status, 404);
  assert.match(answer.json<{ error: string }>().error, /build-web/);
});

test("setup tells the page what can be tested, and never a key", async () => {
  const at = await lab({ env: { CLOUD_KEY: KEY, LAB_SILENCE_MS: "450" } });
  const answer = await at.ask("GET", "/api/setup");
  const setup = answer.json<SetupReply>();
  assert.deepEqual(setup.candidates.map((c) => [c.id, c.ready, c.missing]), [["mock", true, []], ["cloud", true, []]]);
  assert.equal(setup.commands.commands[0]!.id, "open-budget");
  assert.equal(setup.prices.usd_inr.rate, 90);
  assert.deepEqual(setup.defaults, { silence_ms: 450, address: "sir" });
  assert.ok(!answer.body.includes(KEY));
  const without = (await (await lab({ env: {} })).ask("GET", "/api/setup")).json<SetupReply>();
  assert.deepEqual(without.candidates.map((c) => c.missing), [[], ["CLOUD_KEY"]]);
  assert.equal(without.defaults.silence_ms, 600);
});

test("a second way to a model is offered only when its keys are there", async () => {
  const direct = { ...candidates[1]!, id: "direct", needs: ["DIRECT_KEY"], optional: true };
  const offered = async (env: Record<string, string>): Promise<string[]> => {
    const at = await lab({ env, content: { candidates: [...candidates, direct], prices, commands } });
    return (await at.ask("GET", "/api/setup")).json<SetupReply>().candidates.map((c) => c.id);
  };
  assert.deepEqual(await offered({ CLOUD_KEY: KEY }), ["mock", "cloud"]);
  assert.deepEqual(await offered({ CLOUD_KEY: KEY, DIRECT_KEY: KEY }), ["mock", "cloud", "direct"]);
});

test("recordings are kept, labelled, replaced and deleted", async () => {
  const at = await lab();
  const list = async (): Promise<RecordingInfo[]> => (await at.ask("GET", "/api/recordings")).json();
  assert.deepEqual(await list(), []);
  assert.equal((await at.ask("PUT", "/api/recordings/clean/open-chrome.json", label)).status, 404, "a label needs its recording");
  assert.equal((await at.ask("PUT", "/api/recordings/clean/open-chrome.wav", wav(0.5))).status, 204);
  assert.equal((await at.ask("PUT", "/api/recordings/noise/open-chrome.wav", wav(0.6))).status, 204);
  assert.equal((await at.ask("PUT", "/api/recordings/clean/open-chrome.json", label)).status, 204);
  assert.deepEqual(await list(), [{ set: "clean", id: "open-chrome", label }, { set: "noise", id: "open-chrome", label: null }]);
  const sound = await at.ask("GET", "/api/recordings/clean/open-chrome.wav");
  assert.equal(sound.headers["content-type"], "audio/wav");
  assert.deepEqual(new Uint8Array(sound.body), wav(0.5));

  await at.ask("PUT", "/api/recordings/clean/open-chrome.wav", wav(0.7));
  assert.equal((await list())[0]!.label, null, "the old label does not fit the new recording");
  assert.deepEqual(new Uint8Array((await at.ask("GET", "/api/recordings/clean/open-chrome.wav")).body), wav(0.7));
  assert.equal((await at.ask("DELETE", "/api/recordings/clean/open-chrome.wav")).status, 405, "to delete, the id is given without an ending");
  assert.equal((await at.ask("DELETE", "/api/recordings/clean/open-chrome")).status, 204);
  assert.equal((await at.ask("GET", "/api/recordings/clean/open-chrome.wav")).status, 404);
  assert.deepEqual((await list()).map((r) => r.set), ["noise"]);
  assert.deepEqual(await readdir(join(at.dataDir, "recordings", "clean")), [], "nothing is left behind");
});

test("what does not fit is refused with a reason, and no name leads out of the data folder", async () => {
  const at = await lab();
  const put = async (path: string, body: Uint8Array | object): Promise<[number, string]> => {
    const answer = await at.ask("PUT", path, body);
    return [answer.status, answer.status === 204 ? "" : answer.json<{ error: string }>().error];
  };
  const [status, reason] = await put("/api/recordings/clean/a.wav", wav(0.1, 44_100));
  assert.deepEqual([status, /16 kHz.*44\.1 kHz/.test(reason)], [400, true]);
  assert.deepEqual(await put("/api/recordings/clean/a.wav", new Uint8Array(100)), [400, "This is not a WAV file."]);
  assert.equal((await put("/api/recordings/clean/a.wav", wav(0)))[0], 400);
  assert.equal((await put("/api/recordings/clean/a.wav", wav(200)))[0], 413);
  assert.equal((await put("/api/recordings/clean/a.wav", wav(0.1)))[0], 204);
  assert.equal((await put("/api/recordings/clean/a.json", label))[0], 400, "a label for another recording");
  assert.equal((await put("/api/recordings/clean/a.json", { ...label, id: "a", speech_end_ms: "400" }))[0], 400);
  assert.equal((await put("/api/recordings/clean/a.json", new TextEncoder().encode("{")))[0], 400);
  for (const path of [
    "/api/recordings/other/a.wav", "/api/recordings/clean/..%2f..%2fa.wav", "/api/recordings/clean/../../a.wav", "/api/recordings/clean/.a.wav",
    "/api/recordings/clean/a%00.wav", `/api/recordings/clean/${"a".repeat(130)}.wav`, "/api/recordings/clean/a b.wav",
  ]) {
    // Some of these are not even an address.
    const answer = await at.ask("PUT", encodeURI(decodeURI(path)), wav(0.1)).catch(() => null);
    assert.ok(answer === null || answer.status === 404 || answer.status === 405, `${path} gave ${answer?.status}`);
  }
  assert.equal((await at.ask("POST", "/api/login", { password: "x".repeat(5000) })).status, 413);
  assert.deepEqual((await readdir(at.dataDir, { recursive: true })).sort(), ["clips", "recordings", "recordings/clean", "recordings/clean/a.wav", "recordings/noise", "runs"]);
});

const run = (id: string, started_at: string): RunFile => ({
  version: 1, id, kind: "commands", candidate: "mock", model: "mock", voice: "tone-low", character: "sterling", turns: "client",
  mode: "hands-free", silence_ms: 600, recordings: "clean", measured_from: "pc", started_at, ended_at: started_at,
  records: [true, false, null].map((pass, i) => ({
    test_id: `t${i}`, attempt: 1, heard: "", said: "", calls: [],
    timings: { silence_wait_ms: 600, reply_ms: 900, reply_after_end_ms: 300, tool_call_ms: null, tool_call_after_end_ms: null, model_stop_ms: null, playback_stop_ms: null },
    user_seconds: 1, assistant_seconds: 1, usage: [], cost_usd: 0, connect_ms: 50, errors: [],
    verdict: pass === null ? null : { pass, reasons: [], false_action: false, needs_ear: false },
  })),
});

test("results are listed newest first and can be marked again", async () => {
  const at = await lab();
  const older = run("2026-12-25T05.00.00_mock", "2026-12-25T05:00:00.000Z");
  const newer = run("2026-12-25T06.00.00_mock", "2026-12-25T06:00:00.000Z");
  const saved = await at.ask("POST", "/api/runs", newer);
  assert.equal(saved.status, 201);
  const { records: _records, ...about } = newer;
  assert.deepEqual(saved.json<RunInfo>(), { ...about, turns_done: 3, passed: 1, judged: 2 });
  await at.ask("POST", "/api/runs", older);
  assert.deepEqual((await at.ask("GET", "/api/runs")).json<RunInfo[]>().map((r) => r.id), [newer.id, older.id]);
  assert.deepEqual((await at.ask("GET", `/api/runs/${older.id}`)).json(), older);

  // The owner has listened to the third turn.
  older.records[2]!.verdict = { pass: true, reasons: [], false_action: false, needs_ear: false };
  assert.equal((await at.ask("POST", "/api/runs", older)).json<RunInfo>().passed, 2);
  assert.equal((await at.ask("GET", "/api/runs")).json<RunInfo[]>().length, 2);

  assert.equal((await at.ask("GET", "/api/runs/none")).status, 404);
  for (const bad of [{ ...older, id: "../../evil" }, { ...older, id: "" }, { ...older, version: 2 }, { ...older, records: [null] }, { ...older, started_at: 5 }, [], "text"]) {
    assert.equal((await at.ask("POST", "/api/runs", new TextEncoder().encode(JSON.stringify(bad)))).status, 400, JSON.stringify(bad).slice(0, 80));
  }
});

test("ratings that arrive together are all kept", async () => {
  const at = await lab();
  const rating = (score: number, note: string): object => ({
    at: "2026-12-25T05:00:00Z", candidate: "mock", voice: "tone-low", character: "vesper", question: "natural", score, note,
  });
  const answers = await Promise.all([1, 2, 3, 4, 5, 5, 4, 3].map((score, i) => at.ask("POST", "/api/ratings", rating(score, `note ${i}`))));
  assert.ok(answers.every((a) => a.status === 201));
  const kept = (await at.ask("GET", "/api/ratings")).json<Rating[]>();
  assert.deepEqual(kept.map((r) => r.note).sort(), Array.from({ length: 8 }, (_, i) => `note ${i}`));
  for (const bad of [rating(0, ""), rating(2.5, ""), rating(6, ""), { ...rating(3, ""), question: "looks" }, { ...rating(3, ""), character: "x" }]) {
    assert.equal((await at.ask("POST", "/api/ratings", bad)).status, 400);
  }
});

test("reply clips and the backup hold everything that was kept", async () => {
  let clock = Date.UTC(2026, 11, 25, 5, 0, 0);
  const at = await lab({ now: () => clock });
  const post = (query: Headers, body: Uint8Array): Promise<Answer> => at.ask("POST", `/api/clips?${new URLSearchParams(query)}`, body);
  const about = { candidate: "mock", voice: "tone-low", character: "sterling", said: "Certainly, sir. Chrome khol diya & done." };
  const first = await post(about, wav(1.5, 24_000));
  assert.equal(first.status, 201);
  const clip = first.json<ClipInfo>();
  assert.match(clip.id, /^mock-20261225-050000-[0-9a-f]{4}$/);
  assert.deepEqual({ ...clip, id: "" }, { ...about, id: "", at: "2026-12-25T05:00:00.000Z", seconds: 1.5 });
  clock += 60_000;
  const second = (await post(about, wav(1, 24_000))).json<ClipInfo>();
  assert.deepEqual((await at.ask("GET", "/api/clips")).json<ClipInfo[]>().map((c) => c.id), [second.id, clip.id]);
  assert.deepEqual(new Uint8Array((await at.ask("GET", `/api/clips/${clip.id}.wav`)).body), wav(1.5, 24_000));
  assert.equal((await at.ask("GET", "/api/clips/none.wav")).status, 404);
  for (const bad of [{ ...about, candidate: "../x" }, { ...about, voice: "x" }, { ...about, character: "x" }]) assert.equal((await post(bad, wav(1, 24_000))).status, 400);

  await at.ask("PUT", "/api/recordings/noise/open-chrome.wav", wav(0.5));
  await at.ask("PUT", "/api/recordings/noise/open-chrome.json", label);
  await at.ask("POST", "/api/runs", run("r1", "2026-12-25T05:00:00Z"));
  await at.ask("POST", "/api/ratings", { at: "", candidate: "mock", voice: "tone-low", character: "vesper", question: "voice", score: 5, note: "" });
  await writeFile(join(at.dataDir, "runs", "r2.json.x.tmp"), "half a file");
  const backup = await at.ask("GET", "/api/backup.zip");
  assert.equal(backup.headers["content-type"], "application/zip");
  const files = unzipSync(backup.body);
  assert.deepEqual(Object.keys(files).sort(), [
    `clips/${clip.id}.json`, `clips/${clip.id}.wav`, `clips/${second.id}.json`, `clips/${second.id}.wav`, "ratings.json",
    "recordings/noise/open-chrome.json", "recordings/noise/open-chrome.wav", "runs/r1.json",
  ].sort());
  assert.deepEqual(files["recordings/noise/open-chrome.wav"], wav(0.5));
  assert.equal((JSON.parse(Buffer.from(files["runs/r1.json"]!).toString()) as RunFile).id, "r1");
});

// -- Conversations ----------------------------------------------------------------------------

test("a whole command through the page's own driver, the relay and the stand-in", async () => {
  const at = await lab({
    createProvider: (c, _env, command) => createMockProvider(c, { get command() { return command(); }, delays: { connect: 1, hear: 20, think: 20, piece: 2 } }),
    actionDelayMs: () => 100 + Math.random() * 20,
  });
  const driver = new LabDriver({
    openSocket: () => new WebSocket(`ws://127.0.0.1:${at.port}/lab`, { headers: { cookie: at.cookie } }) as unknown as SocketLike,
  });
  const { type: _type, ...open } = opening;
  const ready = await driver.open({ ...open, candidate: "mock", test_id: "open-budget" });
  assert.deepEqual([ready.candidate, ready.model, ready.voice], ["mock", "mock", "tone-low"]);
  const clip = { samples: new Int16Array(16_000 * 0.6).fill(500), speech_start_ms: 100, speech_end_ms: 300 };
  const record = await driver.speak({ test_id: "open-budget", attempt: 1, clip, mode: "push-to-talk", silence_ms: 0, turns: "client" });
  driver.close();
  assert.deepEqual(record.errors, []);
  assert.equal(record.heard, "Open the budget sheet.");
  assert.equal(record.said, "Done. Opened budget.xlsx.");
  assert.deepEqual(record.calls.map((c) => [c.action, c.args, c.result_code]), [["files.find", { query: "budget" }, "done"], ["files.open", { ref: "f_12" }, "done"]]);
  assert.equal(record.usage.length, 3);
  // Two actions of at least 100 ms each lie between the end of the speech and the first sound.
  const { tool_call_after_end_ms, reply_after_end_ms } = record.timings;
  assert.ok(tool_call_after_end_ms! >= 35 && reply_after_end_ms! >= tool_call_after_end_ms! + 200, JSON.stringify(record.timings));
  assert.ok(record.assistant_seconds > 1);
});

test("a later command in the same conversation gets its own prepared answers, from the first one on", async () => {
  const { page: it, voice } = await talk(await lab());
  const summaries: string[] = [];
  for (const [turn, test_id] of [undefined, "open-budget", "open-budget"].entries()) {
    it.send({ type: "speech.start", ...(test_id ? { test_id } : {}) });
    it.send({ type: "speech.end" });
    await it.until("the end of the speech", () => voice.told.length === turn + 1);
    voice.fire("tool-call", { callId: String(turn), name: "files_find", arguments: { query: "budget" } });
    await it.until("the result", () => it.of("tool.result").length === turn + 1);
    summaries.push(it.of("tool.result")[turn]!.result.summary);
    voice.fire("turn-end");
  }
  assert.deepEqual(summaries, ["Found 3 files.", "Found budget.xlsx.", "Found budget.xlsx."]);
});

test("a test happens at the moment of commands.yaml, live talk happens now", async () => {
  // 25 December, 23:40 in London is already the 26th in India.
  const at = await lab({ now: () => Date.UTC(2026, 11, 25, 23, 40) });
  const { voice: inTest } = await talk(at, { test_id: "open-budget", address: "" });
  assert.match(inTest.options.context!, /Friday, 2026-12-25, 10:24, Asia\/Kolkata\. City for weather: Indore/);
  assert.match(inTest.options.context!, /summary\): The user was just talking about invoices\./);
  const { voice: live } = await talk(at, { character: "vesper", turns: "provider", silence_ms: 450 });
  const text = wholePrompt(live.options);
  assert.match(text, /Saturday, 2026-12-26, 05:10, Asia\/Kolkata/);
  assert.match(text, /summary\): \(nothing yet\)/);
  for (const part of ["CHARACTER: VESPER", 'Address the user as "sir"', 'The PC "Office-PC" is online', "Plan: Standard. Voice minutes left today: 14", "Humour level: Light", "use Roman letters"]) {
    assert.ok(text.includes(part), part);
  }
  const { instructions: _, context: __, ...rest } = live.options;
  assert.deepEqual(rest.tools.map((t) => t.name), ["app_open", "files_find", "files_open"]);
  assert.deepEqual([rest.voice, rest.turnDetection, rest.silenceMs, rest.inputFormat.sampleRate, rest.outputFormat.sampleRate], ["tone-low", "provider", 450, 16_000, 24_000]);
  assert.equal(inTest.options.silenceMs, undefined);
});

test("a voice that reads Hindi only in its own script gets instructions that ask for it", async () => {
  const at = await lab();
  const { voice } = await talk(at, { voice: "tone-own-script" });
  assert.match(voice.options.instructions, /use Devanagari\./);
  assert.doesNotMatch(voice.options.instructions, /Roman letters/);
});

test("audio, captions and turns pass through in both directions", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at);
  it.send({ type: "speech.start" });
  const frames = [1, 2, 3].map((n) => Buffer.alloc(640, n));
  for (const frame of frames) it.send(frame);
  it.send({ type: "speech.end" });
  await it.until("the end of speech at the model", () => voice.told.includes("commit"));
  assert.deepEqual(voice.audio, Buffer.concat(frames));

  voice.fire("user-transcript", "Open", false);
  voice.fire("user-transcript", "Open Chrome.", true);
  voice.fire("audio", new Uint8Array([1, 2, 3, 4]));
  voice.fire("assistant-transcript", "Certainly.", true);
  voice.fire("turn-end");
  await it.until("the end of the turn", () => it.of("turn.end").length === 1);
  assert.deepEqual(it.of("caption").map((c) => [c.who, c.text, c.final]), [["user", "Open", false], ["user", "Open Chrome.", true], ["assistant", "Certainly.", true]]);
  assert.deepEqual([...it.audio], [1, 2, 3, 4]);

  it.send({ type: "speech.start" });
  it.send({ type: "text", text: "Aur Excel bhi." });
  await it.until("the typed text", () => voice.told.includes("text Aur Excel bhi."));
});

test("speech from before the model is ready is not lost", async () => {
  let connected!: (voice: VoiceSession) => void;
  let voice!: FakeVoice;
  const at = await lab({
    createProvider: () => ({
      id: "slow",
      connect: (o) => (voice = new FakeVoice(o), new Promise((resolve) => (connected = resolve))),
      health: () => Promise.resolve({ ok: true, detail: "" }),
    }),
  });
  const it = await page(at);
  for (const message of [opening, { type: "speech.start" }, Buffer.alloc(640, 7), { type: "speech.end" }] as const) it.send(message);
  await it.until("the model", () => connected !== undefined);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(it.messages.length, 0);
  connected(voice);
  await it.until("the turn at the model", () => voice.told.includes("commit"));
  assert.deepEqual(voice.audio, Buffer.alloc(640, 7));
  assert.equal(it.messages[0]!.type, "ready");
});

test("tool calls get their prepared answers in order, and nothing is made up for an unknown tool", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at, { test_id: "open-budget" });
  const call = (callId: string, name: string, more = {}): void => voice.fire("tool-call", { callId, name, arguments: { a: callId }, ...more });
  call("1", "files_find");
  call("2", "files_find");
  call("3", "files_find");
  call("4", "app_open");
  call("5", "format_disk");
  call("6", "files_open", { arguments: {}, invalidArguments: "{oops" });
  call("7", "files_open");
  await it.until("all results", () => it.of("tool.result").length === 7);
  await it.until("all results at the model", () => voice.results.length === 7);

  const answers = new Map(it.of("tool.result").map((m) => [m.call_id, m]));
  const summaries = ["1", "2", "3", "4", "7"].map((id) => answers.get(id)!.result.summary);
  assert.deepEqual(summaries, ["Found budget.xlsx.", "Nothing more.", "Nothing more.", "The app is open.", "Opened budget.xlsx."]);
  for (const id of ["5", "6"]) assert.deepEqual([answers.get(id)!.result.ok, answers.get(id)!.result.code], [false, "failed"]);
  assert.deepEqual([answers.get("4")!.action, answers.get("5")!.action], ["app.open", "format_disk"]);
  for (const [callId, given] of voice.results) assert.deepEqual(given, answers.get(callId)!.result);
  for (const { call_id } of it.of("tool.call")) {
    const at = (type: string): number => it.messages.findIndex((m) => m.type === type && (m as { call_id?: string }).call_id === call_id);
    assert.ok(at("tool.call") < at("tool.result"));
  }
  assert.deepEqual(it.of("tool.call")[0], { type: "tool.call", call_id: "1", action: "files.find", args: { a: "1" } });
});

test("a model that never stops calling actions is stopped", async () => {
  const { page: it, voice } = await talk(await lab());
  for (let i = 1; i <= 21; i++) voice.fire("tool-call", { callId: String(i), name: "app_open", arguments: {} });
  await it.until("the end", () => it.closed);
  assert.equal(it.of("tool.call").length, 20);
  assert.deepEqual(it.of("error").map((m) => [m.error.code, m.error.fatal]), [["too_many_steps", true]]);
  assert.ok(voice.told.includes("close"));
});

test("a pretend action takes 100 to 300 ms", async () => {
  const at = await lab({ actionDelayMs: undefined as never });
  const { page: it, voice } = await talk(at);
  for (let i = 0; i < 12; i++) voice.fire("tool-call", { callId: String(i), name: "app_open", arguments: {} });
  await it.until("the results", () => it.of("tool.result").length === 12);
  const times = it.of("tool.result").map((m) => m.took_ms);
  // The upper side is generous, because a busy computer runs timers late.
  assert.ok(Math.min(...times) >= 99 && Math.max(...times) < 1000, times.join());
  assert.ok(new Set(times).size > 3, `not random: ${times.join()}`);
});

test("after an interruption nothing of that reply is passed on, and the next one is", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at);
  const sound = (n: number): void => voice.fire("audio", new Uint8Array(480).fill(n));
  const heard = (): number[] => [...new Set(it.audio)];
  it.send({ type: "speech.start" });
  it.send({ type: "speech.end" });
  await it.until("the question", () => voice.told.includes("commit"));
  sound(1);
  await it.until("the reply", () => it.audio.length > 0);
  it.send({ type: "interrupt", heard_ms: 120 });
  await it.until("the cancel", () => voice.told.includes("cancel 120"));
  sound(2);
  it.send({ type: "speech.start" });
  it.send(Buffer.alloc(640));
  await it.until("the next question", () => voice.audio.length > 0);
  sound(3);
  voice.fire("interrupted");
  voice.fire("turn-end");
  await it.until("the end of the old reply", () => it.of("turn.end").length === 1);
  assert.equal(it.of("interrupted").length, 1);
  assert.deepEqual(heard(), [1], "late sound of the old reply has to stay behind");
  assert.deepEqual(it.order, ["ready", 480, "interrupted", "turn.end"]);

  it.send({ type: "speech.end" });
  await it.until("the second commit", () => voice.told.filter((t) => t === "commit").length === 2);
  sound(4);
  await it.until("the next reply", () => heard().includes(4));
  voice.fire("turn-end");
  await it.until("its end", () => it.of("turn.end").length === 2);

  // The reply had already arrived in full and was only still playing: nothing may be held back.
  it.send({ type: "interrupt", heard_ms: 900 });
  await it.until("the late cancel", () => voice.told.includes("cancel 900"));
  it.send({ type: "speech.start" });
  it.send({ type: "speech.end" });
  await it.until("the third commit", () => voice.told.filter((t) => t === "commit").length === 3);
  // Should an adapter confirm although there was nothing to stop, the next interruption must still work.
  voice.fire("interrupted");
  sound(5);
  await it.until("the third reply", () => heard().includes(5));
  it.send({ type: "interrupt", heard_ms: 50 });
  await it.until("the last cancel", () => voice.told.includes("cancel 50"));
  sound(6);
  voice.fire("turn-end");
  await it.until("the end", () => it.of("turn.end").length === 3);
  assert.deepEqual(heard(), [1, 4, 5]);
});

test("the driver can still time how long the model took to stop", async () => {
  const at = await lab({ createProvider: (c, _env, command) => createMockProvider(c, { get command() { return command(); }, delays: { connect: 1, hear: 1, think: 1, piece: 10, stop: 80 } }) });
  const driver = new LabDriver({
    openSocket: () => new WebSocket(`ws://127.0.0.1:${at.port}/lab`, { headers: { cookie: at.cookie } }) as unknown as SocketLike,
  });
  const { type: _type, ...open } = opening;
  await driver.open({ ...open, candidate: "mock" });
  const clip = { samples: new Int16Array(3200), speech_start_ms: 0, speech_end_ms: 100 };
  const record = await driver.speak({ test_id: "t", attempt: 1, clip, mode: "push-to-talk", silence_ms: 0, turns: "client", interrupt_after_ms: 30 });
  driver.close();
  assert.deepEqual(record.errors, []);
  const { model_stop_ms } = record.timings;
  assert.ok(model_stop_ms !== null && model_stop_ms >= 75 && model_stop_ms < 1000, `${model_stop_ms} ms`);
  assert.ok(record.assistant_seconds < 4, `${record.assistant_seconds} s of a reply that would have lasted more than 5`);
});

test("a model that never confirms the interruption does not silence the next reply", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at);
  it.send({ type: "speech.end" });
  it.send({ type: "interrupt", heard_ms: 0 });
  it.send({ type: "speech.start" });
  it.send({ type: "speech.end" });
  await it.until("both commits", () => voice.told.filter((t) => t === "commit").length === 2);
  voice.fire("audio", new Uint8Array(480));
  await it.until("the reply", () => it.audio.length > 0);
});

test("costs are added up, and a missing price is an error the page sees", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at);
  const used = { ...noUsage("cloud"), input: { ...noUsage("").input, audio: 1_000_000 }, output: { text: 0, audio: 500_000 } };
  voice.fire("usage", used);
  await it.until("the cost", () => it.of("usage").length === 1);
  assert.deepEqual(it.of("usage")[0], { type: "usage", usage: used, cost_usd: 2 });
  assert.equal(it.of("error").length, 0);

  voice.fire("usage", { ...used, output: { text: 10, audio: 0 } });
  voice.fire("usage", { ...used, model: "unheard-of" });
  voice.fire("usage", { ...used, input: { ...used.input, audio: NaN } });
  await it.until("the other costs", () => it.of("usage").length === 4);
  const errors = it.of("error").map((m) => m.error);
  assert.deepEqual(errors.map((e) => [e.code, e.fatal]), [["no_price", false], ["no_price", false], ["no_price", false]]);
  assert.match(errors[0]!.message, /output_text for cloud\. The cost shown is too low/);
  assert.match(errors[1]!.message, /no entry for unheard-of/);
  const order = it.messages.slice(-2).map((m) => m.type);
  assert.deepEqual(order, ["error", "usage"], "the warning comes before the number it is about");
});

test("a session that cannot start says why", async () => {
  const at = await lab({
    env: { CLOUD_KEY: KEY },
    createProvider: (c) => ({
      id: c.id,
      connect: () => Promise.reject(Object.assign(new Error(`The key ${KEY} was refused.`), { code: "InvalidApiKey", kind: "auth" })),
      health: () => Promise.resolve({ ok: false, detail: "" }),
    }),
  });
  const refused = async (lab: Lab, first: object | string): Promise<{ code: string; message: string; kind: string }> => {
    const it = await page(lab);
    it.send(typeof first === "string" ? first : JSON.stringify(first));
    await it.until("the end", () => it.closed);
    const error = it.of("error")[0]!.error;
    assert.equal(error.fatal, true);
    assert.deepEqual(it.messages.at(-1), { type: "closed", reason: error.message });
    return error;
  };
  assert.deepEqual(await refused(at, opening), { kind: "auth", code: "InvalidApiKey", message: "The key (hidden) was refused.", fatal: true });
  assert.equal((await refused(at, { ...opening, candidate: "other" })).code, "unknown_candidate");
  assert.equal((await refused(at, { ...opening, voice: "other" })).code, "unknown_voice");
  assert.equal((await refused(at, { ...opening, test_id: "other" })).code, "unknown_test");
  for (const bad of [{ character: "jarvis" }, { turns: "maybe" }, { silence_ms: "600" }, { silence_ms: -1 }, { address: 5 }, { address: "x".repeat(61) }]) {
    assert.equal((await refused(at, { ...opening, ...bad })).code, "bad_message", JSON.stringify(bad));
  }
  for (const first of ["not json", "null", "[]", { type: "speech.start" }]) assert.equal((await refused(at, first)).code, "bad_message");
  const poor = await lab({ env: {} });
  const missing = await refused(poor, opening);
  assert.deepEqual([missing.kind, missing.code], ["auth", "missing_key"]);
  assert.match(missing.message, /needs CLOUD_KEY/);
  assert.equal(poor.voices.length, 0, "no model is called without its key");
});

test("messages the relay cannot use do not end the conversation", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at, { turns: "provider" });
  const bad = ["{", "7", { type: "dance" }, { type: "text", text: "" }, { type: "text", text: 5 }, { type: "text", text: "x".repeat(4001) }, { type: "speech.end" }, opening];
  for (const message of bad) it.send(typeof message === "string" ? message : JSON.stringify(message));
  await it.until("the complaints", () => it.of("error").length === bad.length);
  assert.ok(it.of("error").every((m) => m.error.kind === "protocol" && !m.error.fatal));
  assert.deepEqual(voice.told, []);
  it.send({ type: "text", text: "Hello" });
  await it.until("the text", () => voice.told.includes("text Hello"));
});

test("errors of the model reach the page, and a fatal one or a lost line ends the session", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at);
  voice.fire("error", { kind: "rate_limit", code: "429", message: "Too many requests.", fatal: false });
  await it.until("the error", () => it.of("error").length === 1);
  assert.equal(it.closed, false);
  voice.fire("error", { kind: "quota", code: `quota/${KEY}`, message: `No credit is left on ${KEY}.`, fatal: true });
  await it.until("the end", () => it.closed);
  assert.equal(it.of("error").at(-1)!.error.code, "quota/(hidden)");
  assert.deepEqual(it.messages.at(-1), { type: "closed", reason: "No credit is left on (hidden)." });
  assert.ok(at.log.length === 1 && at.log[0]!.includes("quota_") && !at.log[0]!.includes(KEY), at.log[0]);
  assert.ok(voice.told.includes("close"));

  const lostLine = await talk(at);
  lostLine.voice.fire("closed", "The model hung up.");
  await lostLine.page.until("the end", () => lostLine.page.closed);
  assert.deepEqual(lostLine.page.messages.at(-1), { type: "closed", reason: "The model hung up." });

  // An adapter that throws takes only its own session with it.
  const broken = await talk(at);
  broken.voice.commitUserTurn = (): never => {
    throw new Error("socket is gone");
  };
  broken.page.send({ type: "speech.end" });
  await broken.page.until("the end", () => broken.page.closed);
  assert.equal(broken.page.of("error")[0]!.error.code, "adapter_fault");
  assert.equal((await at.ask("GET", "/api/health")).status, 200);
});

test("leaving the page closes the model, even while it is still connecting", async () => {
  let connected!: (voice: VoiceSession) => void;
  const late: FakeVoice[] = [];
  const at = await lab();
  const slow = await lab({
    createProvider: () => ({
      id: "slow",
      connect: (o) => (late.push(new FakeVoice(o)), new Promise((resolve) => (connected = resolve))),
      health: () => Promise.resolve({ ok: true, detail: "" }),
    }),
  });
  const { page: gone, voice } = await talk(at);
  gone.socket.terminate();
  await gone.until("the close at the model", () => voice.told.includes("close"));
  const { page: polite, voice: second } = await talk(at);
  polite.send({ type: "close" });
  await polite.until("the close", () => polite.closed && second.told.includes("close"));
  assert.equal(polite.of("closed").length, 0);

  const early = await page(slow);
  early.send(opening);
  await early.until("the model", () => late.length === 1);
  early.socket.close();
  await early.until("the end of the session in the log", () => slow.log.length === 1);
  connected(late[0]!);
  await early.until("the late close", () => late[0]!.told.includes("close"));
});

test("a forgotten session ends by itself and says why", async () => {
  let clock = Date.UTC(2026, 11, 25);
  const minutes = (n: number): void => void (clock += n * 60_000);
  let slow = false;
  let stuckCalls = 0;
  const at = await lab({
    now: () => clock,
    createProvider: () => ({
      id: "any",
      connect: (o) => {
        if (slow) return new Promise(() => void stuckCalls++);
        at.voices.push(new FakeVoice(o));
        return Promise.resolve(at.voices.at(-1)!);
      },
      health: () => Promise.resolve({ ok: true, detail: "" }),
    }),
  });
  const reason = async (it: Page): Promise<string> => {
    await it.until("the end", () => it.closed);
    return it.of("closed")[0]!.reason;
  };
  const silent = await page(at);
  const idle = await talk(at);
  const busy = await talk(at);
  slow = true;
  const stuck = await page(at);
  stuck.send(opening);
  await stuck.until("the call to the model", () => stuckCalls === 1);

  clock += 10_000;
  assert.match(await reason(silent), /did not say what to test/);
  clock += 5_000;
  assert.match(await reason(stuck), /did not answer within 15 seconds/);
  assert.equal(stuck.of("error")[0]!.error.kind, "timeout");

  // Sound alone is not a turn: a microphone that was left on must not keep a session alive.
  for (let turn = 1; turn <= 11; turn++) {
    minutes(4);
    if (!idle.page.closed) idle.page.send(Buffer.alloc(640));
    busy.page.send({ type: "speech.start" });
    busy.page.send({ type: "speech.end" });
    await busy.page.until("the turn", () => busy.voice.told.length === turn);
  }
  assert.match(await reason(idle.page), /5 minutes.*save money/);
  assert.equal(busy.page.closed, false, "44 minutes with turns are fine");
  minutes(1);
  assert.match(await reason(busy.page), /45 minutes/);
  assert.ok(idle.voice.told.includes("close") && busy.voice.told.includes("close"));
});

test("the log holds times, sizes and codes, and nothing that was said or typed", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at, { test_id: "open-budget", address: "Maharaj" });
  it.send({ type: "speech.start" });
  it.send(Buffer.alloc(3200));
  it.send({ type: "speech.end" });
  await it.until("the turn", () => voice.told.includes("commit"));
  voice.fire("user-transcript", "Secret question", true);
  voice.fire("tool-call", { callId: "1", name: "files_find", arguments: { query: "salary list" } });
  voice.fire("tool-call", { callId: "2", name: "secret tool name", arguments: {} });
  await it.until("the results", () => voice.results.length === 2);
  voice.fire("audio", new Uint8Array(4800));
  voice.fire("assistant-transcript", "Secret answer", true);
  voice.fire("error", { kind: "other", code: "odd code: Secret question", message: "Secret message", fatal: false });
  voice.fire("usage", { ...noUsage("cloud"), input: { ...noUsage("").input, audio: 1000 } });
  voice.fire("turn-end");
  it.send({ type: "speech.start" });
  it.send({ type: "text", text: "Typed secret" });
  await it.until("the typed text", () => voice.told.length === 2);
  it.send({ type: "close" });
  await it.until("the end", () => it.closed);

  const lines = at.log.map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(lines.map((l) => l["event"]), ["turn", "turn", "session"]);
  const [turn, , session] = lines as [Record<string, unknown>, unknown, Record<string, unknown>];
  assert.equal(turn["session"], session["session"]);
  assert.deepEqual([turn["turn"], turn["user_ms"], turn["reply_ms"], turn["cost_usd"]], [1, 100, 100, 0.001]);
  assert.deepEqual((turn["calls"] as string[]).sort(), ["files.find:done", "unknown:failed"]);
  assert.ok(Number(turn["first_call_ms"]) >= 0 && Number(turn["first_audio_ms"]) >= 3);
  assert.deepEqual(
    [session["ended"], session["candidate"], session["test"], session["turns"], session["user_ms"], session["errors"]],
    ["page_closed", "cloud", "open-budget", 2, 100, ["odd_code:_Secret_question"]],
  );
  const text = at.log.join("\n");
  for (const secret of [PASSWORD, KEY, at.cookie.split("=")[1]!, "Maharaj", "salary", "Secret answer", "Secret message", "secret tool", "Typed", "budget.xlsx", "Kiran"]) {
    assert.ok(!text.includes(secret), secret);
  }
});

test("an unexpected fault is logged by its kind only", async () => {
  const at = await lab();
  await writeFile(join(at.dataDir, "runs", "broken.json"), "secret words, not JSON");
  const answer = await at.ask("GET", "/api/runs/broken?said=more%20secrets");
  assert.equal(answer.status, 500);
  assert.match(answer.json<{ error: string }>().error, /went wrong in the lab server/);
  const { at: _at, ...line } = JSON.parse(at.log[0]!) as Record<string, unknown>;
  assert.deepEqual(line, { event: "http_fault", method: "GET", path: "/api/runs/broken", code: "SyntaxError" });
  assert.equal((await at.ask("GET", "/api/health")).status, 200);
});

test("stopping the relay tells the page and lets go of everything", async () => {
  const at = await lab();
  const { page: it, voice } = await talk(at);
  await at.close();
  await it.until("the end", () => it.closed);
  assert.match(it.of("closed")[0]!.reason, /lab server was stopped/);
  assert.ok(voice.told.includes("close"));
  await assert.rejects(at.ask("GET", "/api/health"));
});

test("started from the command line: refuses a weak password, serves, and stops when asked", async () => {
  const main = fileURLToPath(new URL("../src/relay/main.ts", import.meta.url));
  const start = (env: Headers, ...before: string[]) => {
    const child = spawn(process.execPath, [...before, main], { env: { PATH: process.env["PATH"] ?? "", LAB_PORT: "0", LAB_DATA: join(folder, "main"), ...env } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part: Buffer) => (output += part.toString()));
    // "close" comes after the last of the output, "exit" may come before it.
    const exit = once(child, "close");
    const port = async (): Promise<number> => {
      while (!/localhost:\d+/.test(output)) await Promise.race([once(child.stdout, "data"), exit.then(() => assert.fail(output))]);
      return Number(/localhost:(\d+)/.exec(output)![1]);
    };
    return { child, exit, port, output: () => output };
  };
  const weak = start({ LAB_PASSWORD: "short" });
  assert.deepEqual(await weak.exit, [1, null]);
  assert.match(weak.output(), /at least 12 characters/);

  const good = start({ LAB_PASSWORD: PASSWORD });
  const port = await good.port();
  assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/health`)).json(), { ok: true });
  const taken = start({ LAB_PASSWORD: PASSWORD, LAB_PORT: String(port) });
  assert.deepEqual(await taken.exit, [1, null]);
  assert.match(taken.output(), /already in use/);
  good.child.kill("SIGTERM");
  assert.deepEqual(await good.exit, [0, null]);
  assert.ok(!good.output().includes(PASSWORD));

  // What Node prints for a crash by itself would include the message.
  const crashing = start({ LAB_PASSWORD: PASSWORD }, "--import", "data:text/javascript,process.on('SIGUSR2',()=>{throw new TypeError('secret words')})");
  await crashing.port();
  crashing.child.kill("SIGUSR2");
  assert.deepEqual(await crashing.exit, [1, null]);
  assert.match(crashing.output(), /"event":"crash","code":"TypeError"/);
  assert.ok(!crashing.output().includes("secret words"), crashing.output());
});
