/**
 * The command test set (`voice-lab/commands.yaml`) against this server and the real models. It has to pass before a change of a model, a
 * prompt or the action list goes live (18.3). A made-up PC gives the prepared results, and nothing is ever done.
 *
 *   OPENROUTER_API_KEY=... node commands/run.ts
 *   --sound <folder>   says the commands with these recordings, <id>.wav with 16 or 48 thousand samples a second. Without it, they are typed
 *   --only <ids>       only these, with commas between them
 *   --set <file>       other commands than those of the test set, such as commands/traps.yaml
 *   --times <n>        so often. Without it: once
 *   --together <n>     so many in one conversation, because some models get careless in a longer one. Without it: a new one for each
 *   --at-once <n>      so many conversations at the same time. Without it: 8
 *   --away <ms>        every request to the models takes so much longer, such as 230 for a server in Mumbai
 *   --report <file>    writes everything that was said and called into this file, one line of JSON for each command
 *
 * All of them cost about 2 cents of a dollar typed, and 3 with recordings. It never prints a key.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { EnvHttpProxyAgent } from "undici";
import { parse } from "yaml";
import type { ActionRequestMessage, ActionResult } from "../../shared/generated/typescript/protocol.ts";
import { packSound } from "../../shared/generated/typescript/sound.ts";
import type { CommandSet, TestCommand } from "../../voice-lab/src/content/types.ts";
import { scoreTurn } from "../../voice-lab/src/score.ts";
import { TOOLS } from "../src/actions/catalogue.ts";
import { STANDARD_HELPERS } from "../src/actions/helper-settings.ts";
import { createHelpers } from "../src/actions/helpers.ts";
import type { VoiceChooser } from "../src/conversation/conversation.ts";
import { createLog } from "../src/lib/log.ts";
import { openForTests } from "../src/plans/plans.ts";
import { STANDARD_TASKS } from "../src/tasks/settings.ts";
import type { Planning } from "../src/tasks/start.ts";
import { createAskOnce } from "../src/voice/openrouter.ts";
import type { VoiceProvider } from "../src/voice/provider.ts";
import { STANDARD_VOICE } from "../src/voice/settings.ts";
import { createProvider } from "../src/voice/voices.ts";
import { FakePc } from "../test/helpers/pc.ts";
import { call, connect, type Line, pc, signedIn, startServer, wait } from "../test/helpers/server.ts";

const { values: options } = parseArgs({
  options: { sound: { type: "string" }, only: { type: "string" }, set: { type: "string" }, times: { type: "string", default: "1" }, together: { type: "string", default: "1" }, "at-once": { type: "string", default: "8" }, away: { type: "string", default: "0" }, report: { type: "string" } },
});
const key = process.env["OPENROUTER_API_KEY"];
if (!key) throw new Error("OPENROUTER_API_KEY is missing.");
const TOP_FIVE = ["apps", "play", "sound", "find", "reminders"];
const [LONGEST_TURN_MS, STEP_MS] = [60_000, 20];

const usual = parse(readFileSync(new URL("../../voice-lab/commands.yaml", import.meta.url), "utf8")) as CommandSet;
const set: CommandSet = options.set ? { ...usual, ...(parse(readFileSync(options.set, "utf8")) as Partial<CommandSet>) } : usual;
const known = new Set(TOOLS.map(({ name }) => name));
/** As long as the app cannot do something, saying so is right. */
const asItIsNow = (command: TestCommand): TestCommand => {
  const missing = (command.expect.calls ?? []).length > 0 && command.expect.calls!.every((list) => list.some(({ action, optional }) => !optional && !known.has(action.replaceAll(".", "_"))));
  if (!missing) return command;
  if (!command.meanwhile) throw new Error(`${command.id} needs an action that does not exist yet, and does not say what is right meanwhile`);
  return { ...command, expect: command.meanwhile };
};
const wanted = options.only?.split(",");
const commands = set.commands.filter(({ id }) => !wanted || wanted.includes(id)).map(asItIsNow);

// -- What the prepared results need ----------------------------------------------------------------

/** What a user has before the command: the server itself looks after reminders, facts and routines. */
const SEEDS: Record<string, (userId: string) => [string, unknown[]][]> = {
  "list-reminders-hi": (userId) => [["INSERT INTO reminders (user_id, kind, text, due_at) VALUES ($1, 'reminder', 'Call the bank', '2026-12-25T16:00+05:30'), ($1, 'reminder', 'Collect the parcel from the gate', '2026-12-25T18:30+05:30')", [userId]]],
  "start-work-day-en": (userId) => [[`INSERT INTO routines (user_id, name, phrases, steps) VALUES ($1, 'Start my work day', '{"start work"}', $2)`, [userId, JSON.stringify([
    { action: "app.open", parameters: { name: "Outlook" } }, { action: "app.open", parameters: { name: "VS Code" } }, { action: "system.volume", parameters: { level: 30 } }, { action: "reminders", parameters: { op: "list" } },
  ])]]],
};

// -- The clock -------------------------------------------------------------------------------------

/** All commands happen at the same moment, or "at four" would have no one right answer. The clock of the test runs a thousand times slower. */
const pretend = (): void => {
  const [Real, begin, since] = [Date, Date.parse(`${set.now.date}T${set.now.time}:06+05:30`), performance.now()];
  const now = (): number => begin + Math.round((performance.now() - since) / 1_000);
  globalThis.Date = new Proxy(Real, {
    construct: (target, given, as) => Reflect.construct(target, given.length ? given : [now()], as) as Date,
    apply: () => new Real(now()).toString(),
    get: (target, name) => (name === "now" ? now : Reflect.get(target, name)),
  });
};

// -- The models ------------------------------------------------------------------------------------

const near = new EnvHttpProxyAgent({ keepAliveTimeout: 60_000 });
/** Each request takes as much longer as the way from a server that is further away. */
const away = Number(options.away);
const connections = away ? near.compose((dispatch) => (given, handler) => { setTimeout(() => dispatch(given, handler), away); return true; }) : near;
const quiet = createLog({ write: () => undefined });
let dollars = 0;
const models = STANDARD_VOICE.companies.openrouter;
const real = createProvider("openrouter", STANDARD_VOICE, { key, connections } as never, { log: quiet, spent: ({ reported_cost_usd: paid }) => { dollars += paid ?? 0; } });

interface Called { action: string; args: Record<string, unknown> }
/** What the model has called, by the first name of the user. That is the one thing that the model and the test both know. */
const calledBy = new Map<string, Called[]>();
const tapped: VoiceProvider = {
  ...real, id: real.id, check: (signal) => real.check(signal), write: (instructions, text, signal) => real.write(instructions, text, signal),
  async connect(options) {
    const session = await real.connect(options);
    const name = /The user's name[^\n]*: (.+)/.exec(options.context)?.[1] ?? "";
    session.on("tool-call", ({ name: tool, arguments: args }) => { calledBy.get(name)?.push({ action: actionOf(tool), args }); });
    session.on("usage", ({ reported_cost_usd: paid }) => { dollars += paid ?? 0; });
    return session;
  },
};
/** `type_text` has its underscore in the list of actions as well. */
const ids = new Map((JSON.parse(readFileSync(new URL("../../shared/actions/catalogue.json", import.meta.url), "utf8")) as { actions: { id: string }[] }).actions.map(({ id }) => [id.replaceAll(".", "_"), id]));
const actionOf = (tool: string): string => ids.get(tool) ?? tool;
const voices: VoiceChooser = {
  pick: () => ({ provider: tapped, backup: false }), report: () => undefined, voiceId: (_, character) => models.voices[character as "sterling"],
  write: async (instructions, text) => ({ ...(await tapped.write(instructions, text, AbortSignal.timeout(20_000))), provider: tapped.id }),
} as VoiceChooser;

const inHand = new Map<string, TestCommand>();
const commandOf = (userId: string): TestCommand => inHand.get(userId)!;
const reads = createHelpers({ ask: createAskOnce({ key, connections } as never), settings: STANDARD_HELPERS, log: quiet, takeLive: async () => true, returnLive: async () => undefined, isThere: async () => undefined } as never);
const pay = (_: string, { reported_cost_usd: paid }: { reported_cost_usd?: number }): void => { dollars += paid ?? 0; };
/** Reading a document is asked for real. What stands on the screen or on the web is prepared. */
const helpers = {
  reader: ((question: Parameters<NonNullable<typeof reads.reader>>[0]) => reads.reader!({ ...question, spent: pay } as never)) as typeof reads.reader,
  live: async ({ userId }: { userId: string }) => {
    const result = answerFor(commandOf(userId), "web.live_answer", 0);
    const { answer, sources } = result.data as { answer?: string; sources?: { name: string; link: string }[] };
    return answer ? { say: answer, sources: (sources ?? []).map(({ name, link }) => ({ title: name, url: link })), found: true } : result;
  },
  eyes: async ({ picture }: { picture: { bytes: Buffer } }) => String(answerFor(set.commands.find(({ id }) => id === picture.bytes.toString())!, "screen.explain", 0).data["answer"]),
};

function answerFor({ replies }: TestCommand, action: string, count: number): ActionResult {
  const own = replies?.[action];
  return structuredClone((own?.[Math.min(count, own.length - 1)] ?? set.default_replies[action]!) as ActionResult);
}

// -- One user --------------------------------------------------------------------------------------

/** A longer task is only begun here. What becomes of it is tried in commands/tasks.ts. */
const PLAN = { title: "The task", say: "I'll find what it needs, and put it together for you.", steps: [{ label: "Finding what it needs", done: "Found it" }], documents: 0, sources: 0, written_pages: 0 };
const planning: Planning = {
  settings: STANDARD_TASKS, research: async () => undefined,
  planner: async ({ messages }) => ({ text: "", cut: false, thinking: undefined, model: "none", calls: [messages.length === 1 ? { id: "1", name: "plan", arguments: JSON.stringify(PLAN) } : { id: "2", name: "finish", arguments: JSON.stringify({ complete: true, say: "It is done." }) }] }),
};
const server = await startServer({}, { voices, helpers: helpers as never, planning });
await openForTests(server.database);
await server.database.query("UPDATE settings SET value = '{\"typed_chat\": true, \"voice\": true, \"actions\": true, \"tasks\": true}' WHERE key = 'features'");

const FIRST = ["Asha", "Rohan", "Meenal", "Kabir", "Leela", "Arjun", "Nisha", "Dev", "Farah", "Imran", "Kavya", "Manav", "Pooja", "Ravi", "Sana", "Tara", "Uday", "Varun", "Zoya", "Neel"];
let users = 0;

interface User { userId: string; name: string; line: Line; hands: FakePc; tokens: { access_token: string; refresh_token: string }; asked: Map<string, number> }
const newUser = async (): Promise<User> => {
  users += 1;
  const name = `${FIRST[users % FIRST.length]} ${String.fromCharCode(65 + (Math.floor(users / FIRST.length) % 26))}${Math.floor(users / FIRST.length / 26) || ""}`;
  const account = await signedIn(server, `user${users}@example.com`, pc());
  await call(server, "PATCH", "/v1/me", { name, address: "sir", city: set.now.city, time_zone: set.now.time_zone, humour: "light", hindi_script: "roman" }, account.tokens.access_token);
  calledBy.set(name, []);
  const line = await connect(server, account, undefined, 3);
  const user: User = { userId: account.user.id, name, line, hands: new FakePc(line), tokens: account.tokens, asked: new Map() };
  for (const [id] of Object.entries(set.default_replies)) user.hands.answers[id] = (request) => carryOut(user, request);
  return user;
};

/** The made-up PC. What needs an approval asks for it, and gets it a moment later. */
const carryOut = async (user: User, request: ActionRequestMessage): Promise<Partial<ActionResult> | undefined> => {
  const command = commandOf(user.userId);
  const count = user.asked.get(request.action) ?? 0;
  user.asked.set(request.action, count + 1);
  const result = answerFor(command, request.action, count);
  const upload = async (type: string, bytes: string): Promise<void> => {
    // A token from before the clock was changed comes from the future now.
    user.tokens = (await call<User["tokens"]>(server, "POST", "/v1/auth/refresh", { refresh_token: user.tokens.refresh_token })).body;
    const { ok, status } = await fetch(`${server.url}/v1/actions/${request.id}/content`, { method: "POST", headers: { authorization: `Bearer ${user.tokens.access_token}`, "content-type": type }, body: bytes });
    if (!ok) throw new Error(`The server did not take the content: ${status}`);
  };
  if (request.action === "screen.explain" && result.ok) {
    await upload("image/jpeg", command.id);
    return undefined;
  }
  if ((request.action === "files.read" || request.action === "clipboard") && typeof result.data["text"] === "string") {
    await upload("text/plain", result.data["text"]);
    delete result.data["text"];
  }
  if (["files.move_rename", "files.delete", "system.power"].includes(request.action) || (request.action === "files.open" && command.expect.approval === "dangerous")) {
    const answer = user.hands.asks(request, "Is this right?");
    setTimeout(() => { answer("once"); user.hands.result(request.id, result); }, 1_500);
    return undefined;
  }
  return result;
};

// -- One command -----------------------------------------------------------------------------------

/** Sound as the app sends it: 16,000 samples a second. */
const soundOf = (file: string): Int16Array => {
  const bytes = readFileSync(file);
  const rate = bytes.readUInt32LE(24);
  let at = 12;
  while (bytes.toString("latin1", at, at + 4) !== "data") at += 8 + bytes.readUInt32LE(at + 4);
  const samples = new Int16Array(bytes.subarray(at + 8, at + 8 + bytes.readUInt32LE(at + 4)).slice().buffer);
  if (rate === 16_000) return samples;
  const step = rate / 16_000;
  if (!Number.isInteger(step)) throw new Error(`${file} has ${rate} samples a second`);
  return Int16Array.from({ length: Math.floor(samples.length / step) }, (_, i) => samples.subarray(i * step, (i + 1) * step).reduce((sum, one) => sum + one, 0) / step);
};

interface Turn { said: string; heard: string; errors: string[]; ms: number }

const typed = async ({ line }: User, command: TestCommand): Promise<Turn> => {
  const [from, begin] = [line.received.length, performance.now()];
  const id = line.send({ type: "text.input", text: command.say });
  while (performance.now() - begin < LONGEST_TURN_MS) {
    const since = line.received.slice(from);
    const answer = since.find((message) => message.type === "answer.panel" && message.text !== "");
    if (answer?.type === "answer.panel") return { said: answer.text, heard: command.say, errors: [], ms: performance.now() - begin };
    const error = since.find((message) => message.type === "error" && (message.about === id || message.code === "bad_message"));
    if (error?.type === "error") return { said: "", heard: command.say, errors: [error.code], ms: performance.now() - begin };
    await wait(20);
  }
  return { said: "", heard: command.say, errors: ["turn_timeout"], ms: LONGEST_TURN_MS };
};

const spoken = async ({ line }: User, command: TestCommand): Promise<Turn> => {
  const session_id = randomUUID();
  line.send({ type: "session.start", session_id, trigger: "hotkey", codec: "pcm16", push_to_talk: false });
  while (!line.received.some((message) => message.type === "session.ready" && message.session_id === session_id)) await wait(10);
  const samples = soundOf(join(options.sound!, `${command.id}.wav`));
  const pieces = Math.ceil(samples.length / 320);
  const start = performance.now();
  for (let number = 0; number < pieces + 30; number += 1) {
    const sound = new Int16Array(320);
    if (number < pieces) sound.set(samples.subarray(number * 320, (number + 1) * 320));
    line.socket.send(packSound({ session_id, turn: 1, number, codec: "pcm16", ...(number >= pieces ? { quiet: true } : {}), sound: new Uint8Array(sound.buffer) }));
    await wait(Math.max(0, start + (number + 1) * STEP_MS - performance.now()));
  }
  const begin = performance.now();
  line.send({ type: "speech.end", session_id, turn: 1, silence_ms: 600 });
  const mine = () => line.received.filter((message) => "session_id" in message && message.session_id === session_id);
  while (performance.now() - begin < LONGEST_TURN_MS && !mine().some((message) => message.type === "state" && message.turn === 1 && (message.state === "listening" || message.state === "idle"))) await wait(20);
  const text = (who: "user" | "assistant"): string => { const last = mine().findLast((message) => message.type === "caption" && message.turn === 1 && message.who === who); return last?.type === "caption" ? last.text : ""; };
  const errors = mine().filter((message) => message.type === "error").map((message) => (message.type === "error" ? message.code : ""));
  line.send({ type: "session.end", session_id });
  const ms = performance.now() - begin;
  return { said: text("assistant"), heard: text("user"), errors: ms >= LONGEST_TURN_MS ? ["turn_timeout"] : errors, ms };
};

interface Judged extends Turn { command: TestCommand; calls: Called[]; pass: boolean; reasons: string[]; falseAction: boolean }
const judged: Judged[] = [];

const one = async (user: User, command: TestCommand): Promise<void> => {
  inHand.set(user.userId, command);
  user.asked.clear();
  const calls = calledBy.get(user.name)!;
  calls.length = 0;
  for (const [text, given] of SEEDS[command.id]?.(user.userId) ?? []) await server.database.query(text, given);
  if (command.before) {
    const { rows } = await server.database.query<{ id: string }>("SELECT id FROM conversations WHERE user_id = $1", [user.userId]);
    await server.database.query(rows.length ? "UPDATE conversations SET summary = $2 WHERE user_id = $1" : "INSERT INTO conversations (user_id, summary) VALUES ($1, $2)", [user.userId, command.before]);
  }
  user.line.send({ type: "pc.status", status: { online: true, locked: false, foreground_app: command.front ?? set.front!, untrusted_content: false } });
  const turn = await (options.sound ? spoken(user, command) : typed(user, command));
  // What was called after the answer belongs to the approval, and nothing should be.
  const made = structuredClone(calls);
  const verdict = scoreTurn(command, { calls: made as never, said: turn.said, errors: turn.errors.map((code) => ({ code: code as never, message: code, fatal: true })) as never });
  const result: Judged = { ...turn, command, calls: made, pass: verdict.pass, reasons: verdict.reasons, falseAction: verdict.false_action };
  judged.push(result);
  if (options.report) appendFileSync(options.report, `${JSON.stringify({ id: command.id, pass: result.pass, say: command.say, heard: turn.heard, calls: made, said: turn.said, wanted: command.expect.reply, reasons: result.reasons, errors: turn.errors, ms: Math.round(turn.ms) })}\n`);
  if (!result.pass) console.log(`✗ ${command.id}\n    said:    ${command.say}${turn.heard && turn.heard !== command.say ? `\n    heard:   ${turn.heard}` : ""}\n    called:  ${made.map(({ action, args }) => `${action} ${JSON.stringify(args)}`).join(", ") || "nothing"}\n    answer:  ${turn.said || "nothing"}\n    problem: ${result.reasons.join(" ")}`);
  await wait(command.expect.approval ? 2_500 : 100);
};

if (options.report) writeFileSync(options.report, "");
const together = Number(options.together);
/** Mixed in the same way each time, so that no kind of command follows itself in one conversation. */
const mixed = <T>(all: T[]): T[] => all.map((item, i) => [item, (i * 7_919) % 104_729] as const).toSorted((a, b) => a[1] - b[1]).map(([item]) => item);
const jobs: TestCommand[][] = [];
for (let time = 0; time < Number(options.times); time += 1) {
  const ready = commands.filter(({ id }) => !options.sound || existsSync(join(options.sound, `${id}.wav`)));
  const [alone, talk] = together === 1 ? [ready, []] : [ready.filter(({ before, id }) => before || SEEDS[id]), mixed(ready.filter(({ before, id }) => !before && !SEEDS[id]))];
  jobs.push(...alone.map((command) => [command]));
  for (let at = 0; at < talk.length; at += together) jobs.push(talk.slice(at, at + together));
}
// Everybody signs in before the clock is changed, because the database keeps its own.
const people: User[] = [];
for (let at = 0; at < jobs.length; at += 10) people.push(...(await Promise.all(jobs.slice(at, at + 10).map(newUser))));
pretend();
const begun = performance.now();
let next = 0;
await Promise.all(Array.from({ length: Number(options["at-once"]) }, async () => {
  while (next < jobs.length) {
    const at = next;
    next += 1;
    for (const command of jobs[at]!) await one(people[at]!, command);
    people[at]!.line.socket.close();
  }
}));

// -- What came of it -------------------------------------------------------------------------------

const share = (all: Judged[]): string => `${all.filter(({ pass }) => pass).length} of ${all.length} (${((all.filter(({ pass }) => pass).length / Math.max(1, all.length)) * 100).toFixed(1)}%)`;
const talk = judged.filter(({ command }) => command.expect.outcome === "no_action");
const times = judged.map(({ ms }) => ms).toSorted((a, b) => a - b);
console.log(`\nTop five actions: ${share(judged.filter(({ command }) => TOP_FIVE.includes(command.topic)))}, wanted 95%`);
console.log(`All together: ${share(judged)}, wanted 90%`);
console.log(`Chit-chat that called something: ${talk.filter(({ falseAction }) => falseAction).length} of ${talk.length}, wanted at most 2%`);
console.log(`Half of the turns were over after ${Math.round(times[Math.floor(times.length / 2)] ?? 0)} ms. Cost: $${dollars.toFixed(4)}. ${Math.round((performance.now() - begun) / 1_000)} seconds.`);
// From the end of the recording until the made-up PC has done it. On a real PC, the pause that ends a sentence and the way come on top.
const { rows: [acted] } = await server.database.query<{ many: number; half: number; most: number }>("SELECT count(acted_ms)::int AS many, percentile_cont(0.5) WITHIN GROUP (ORDER BY acted_ms)::int AS half, percentile_cont(0.95) WITHIN GROUP (ORDER BY acted_ms)::int AS most FROM turns");
console.log(`Half of the ${acted!.many} actions were done after ${acted!.half} ms, and 19 of 20 after ${acted!.most} ms.`);
await server.stop();
process.exit(0);
