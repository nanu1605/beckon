/**
 * Longer tasks with the real planners and a made-up PC (18.3): the five examples of level 2 in section 11.1, and what can go wrong with them.
 * To be run whenever a planner, its prompt, its tools or the action list changes.
 *
 *   OPENROUTER_API_KEY=... node commands/tasks.ts
 *   --only <ids>        only these, with commas between them
 *   --times <n>         so often. Without it: once
 *   --at-once <n>       so many at the same time. Without it: 5
 *   --low <model>       another low-cost planner, as model@host,host@effort. --strong the same for the stronger one
 *   --plan premium      lets hard tasks go to the stronger planner, as in Premium. Without it: as in Standard
 *   --talk              says what people say while a task works, such as "How is it going?", in place of the tasks
 *   --report <file>     writes everything that was called and said into this file
 *
 * All of them once cost about 10 cents of a dollar. It never prints a key.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { EnvHttpProxyAgent } from "undici";
import type { ActionRequestMessage, ServerToApp, SignedIn } from "../../shared/generated/typescript/protocol.ts";
import { STANDARD_HELPERS } from "../src/actions/helper-settings.ts";
import { createHelpers } from "../src/actions/helpers.ts";
import type { VoiceChooser } from "../src/conversation/conversation.ts";
import { createLog } from "../src/lib/log.ts";
import { openForTests } from "../src/plans/plans.ts";
import { STANDARD_TASKS, type PlannerModel } from "../src/tasks/settings.ts";
import { createPlanner } from "../src/tasks/planner.ts";
import { createResearch } from "../src/tasks/research.ts";
import { createAskOnce } from "../src/voice/openrouter.ts";
import { STANDARD_VOICE } from "../src/voice/settings.ts";
import { createProvider } from "../src/voice/voices.ts";
import { FakePc } from "../test/helpers/pc.ts";
import { call, connect, type Line, pc, signedIn, startServer, wait } from "../test/helpers/server.ts";
import { type File, MadeUpPc } from "./made-up-pc.ts";
import { TASKS, type TaskCase } from "./tasks-set.ts";

const { values: options } = parseArgs({ options: {
  only: { type: "string" }, times: { type: "string", default: "1" }, "at-once": { type: "string", default: "5" }, low: { type: "string" }, strong: { type: "string" }, plan: { type: "string", default: "standard" }, talk: { type: "boolean", default: false }, report: { type: "string" },
} });
const key = process.env["OPENROUTER_API_KEY"];
if (!key) throw new Error("OPENROUTER_API_KEY is missing.");
const LONGEST_MS = 5 * 60_000;

const other = (said: string | undefined): PlannerModel[] | undefined => {
  if (!said) return undefined;
  const [model, hosts, effort] = said.split("@");
  return [{ company: "openrouter", model: model!, ...(hosts ? { hosts: hosts.split(",") } : {}), ...(effort ? { effort } : {}) }];
};
const settings = { ...STANDARD_TASKS, low: { ...STANDARD_TASKS.low, planners: other(options.low) ?? STANDARD_TASKS.low.planners }, strong: { ...STANDARD_TASKS.strong, planners: other(options.strong) ?? STANDARD_TASKS.strong.planners } };

const connections = new EnvHttpProxyAgent({ keepAliveTimeout: 60_000 });
const quiet = createLog({ write: () => undefined });
const access = { key, connections } as never;
const real = createProvider("openrouter", STANDARD_VOICE, access, { log: quiet, spent: () => undefined });
const voices = {
  pick: () => ({ provider: real, backup: false }), report: () => undefined, voiceId: () => STANDARD_VOICE.companies.openrouter.voices.sterling,
  write: async (instructions: string, text: string) => ({ ...(await real.write(instructions, text, AbortSignal.timeout(20_000))), provider: real.id }),
} as unknown as VoiceChooser;
const ask = createAskOnce(access);
const planner = createPlanner({ keys: { openrouter: key }, silentMs: settings.silent_ms, log: quiet, access: { openrouter: access } })!;
const planning = { planner, research: createResearch({ ask, planner, settings, log: quiet }), settings };
const helpers = createHelpers({ ask, settings: STANDARD_HELPERS, log: quiet, takeLive: async () => true, returnLive: async () => undefined, isThere: async () => undefined } as never);

const server = await startServer({ resultMs: 15_000 }, { voices, helpers, planning });
await openForTests(server.database);
await server.database.query("UPDATE plans SET complex_tasks_a_day = 1000, hard_tasks_a_month = $1 WHERE id = 'trial'", [options.plan === "premium" ? 1000 : 0]);
await server.database.query("UPDATE settings SET value = '{\"typed_chat\": true, \"voice\": true, \"actions\": true, \"tasks\": true}' WHERE key = 'features'");
await server.database.query("UPDATE settings SET value = value || '{\"cap_a_day_inr\": 100000, \"cap_a_user_a_day_inr\": 100000}' WHERE key = 'money'");

interface Ran { id: string; problems: string[]; state: string; say: string; first: string; firstMs: number; ms: number; actions: number; asks: number; inr: number; lane: number }
let people = 0;

const carryOut = async (made: MadeUpPc, hands: FakePc, account: SignedIn, one: TaskCase, request: ActionRequestMessage): Promise<undefined> => {
  const { result, text, asks } = one.fails?.[request.action] ? { result: one.fails[request.action]! } as ReturnType<MadeUpPc["do"]> : one.refuses ? refused(made, request) : made.do(request);
  if (text !== undefined) {
    const { ok, status } = await fetch(`${server.url}/v1/actions/${request.id}/content`, { method: "POST", headers: { authorization: `Bearer ${account.tokens.access_token}`, "content-type": "text/plain" }, body: text });
    if (!ok) throw new Error(`The server did not take the content: ${status}`);
  }
  // Whoever reads the card needs a moment.
  if (asks) { const answer = hands.asks(request, asks); await wait(400); answer(result.code === "denied" ? "cancelled" : "once"); await wait(50); }
  hands.result(request.id, result);
  return undefined;
};
const refused = (made: MadeUpPc, request: ActionRequestMessage): ReturnType<MadeUpPc["do"]> =>
  (request.action === "files.move_rename" || request.action === "files.delete" ? { result: { code: "denied", summary: "The user has not allowed this, so nothing was done." }, asks: "Move?" } : made.do(request));

/** Somebody new, with an app and a PC that holds these files. */
const somebody = async (one: TaskCase, slowMs = 0): Promise<{ account: SignedIn; line: Line; made: MadeUpPc; files: File[]; hands: FakePc; today: string }> => {
  people += 1;
  const account = await signedIn(server, `task${people}@example.com`, pc());
  await call(server, "PATCH", "/v1/me", { name: "Asha", address: "sir", city: "Indore", time_zone: "Asia/Kolkata", humour: "light", hindi_script: "roman" }, account.tokens.access_token);
  for (const fact of one.facts ?? []) await server.database.query("INSERT INTO memories (user_id, text, source) VALUES ($1, $2, 'asked')", [account.user.id, fact]);
  const line: Line = await connect(server, account, undefined, 3);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const files: File[] = one.files(today);
  const made = new MadeUpPc(files, today);
  const hands = new FakePc(line);
  for (const action of ACTIONS) hands.answers[action] = async (request) => { await wait(slowMs); return carryOut(made, hands, account, one, request); };
  return { account, line, made, files, hands, today };
};

const run = async (one: TaskCase): Promise<Ran> => {
  const { account, line, made, files, today } = await somebody(one);
  const begun = performance.now();
  line.send({ type: "text.input", text: one.say });
  const updates = (): Extract<ServerToApp, { type: "task.update" }>[] => line.received.filter((message) => message.type === "task.update") as never;
  let [first, firstMs] = ["", 0];
  let answered = false;
  while (performance.now() - begun < LONGEST_MS) {
    const panel = line.received.find((message) => message.type === "answer.panel" && message.text !== "");
    if (panel?.type === "answer.panel" && !first) [first, firstMs] = [panel.text, performance.now() - begun];
    const now = updates().at(-1);
    if (now && ["done", "failed", "stopped", "paused"].includes(now.state)) break;
    if (now?.state === "waiting_for_answer" && !answered && one.answer) {
      answered = true;
      line.send({ type: "text.input", text: one.answer });
    } else if (now?.state === "waiting_for_answer" && !one.answer) break;
    // The assistant itself has asked before it has begun, now and then without a question mark.
    if (!now && !answered && one.answer && first && performance.now() - begun - firstMs > 2_500) {
      answered = true;
      firstMs = performance.now() - begun;
      line.received.length = 0;
      line.send({ type: "text.input", text: one.answer });
    }
    // It has done it itself, without a task.
    if (!now && first && performance.now() - begun - firstMs > 8_000) break;
    await wait(50);
  }
  // What the assistant has answered to the answer.
  const then = answered ? line.received.flatMap((message) => (message.type === "answer.panel" && message.text ? [message.text] : [])).at(-1) : undefined;
  const ms = performance.now() - begun;
  const last = updates().at(-1);
  const { rows: [task] } = await server.database.query<{ id: string; state: string; result: string | null; lane: number; actions: number; cost_inr: string; work: { messages: unknown[] } | null }>("SELECT id, state, result, lane, actions, cost_inr, work FROM tasks WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1", [account.user.id]);
  const { rows: did } = await server.database.query("SELECT step, label, action, summary, state FROM task_steps WHERE task_id = $1 ORDER BY number", [task?.id ?? null]);
  const problems = task || one.withoutTask ? [] : ["no task was begun"];
  if (task && task.state !== (one.ends ?? "done")) problems.push(`it has ended as "${task.state}"`);
  problems.push(...one.check({ pc: made, before: files, say: last?.text ?? first, steps: last?.steps ?? [], today }));
  if (options.report) appendFileSync(options.report, `${JSON.stringify({ id: one.id, problems, say: one.say, first, then, last, did, made: made.made, files: made.files.map(({ folder, name }) => `${folder}\\${name}`), left: task?.work?.messages.slice(-4) }, null, 1)}\n`);
  line.socket.close();
  return { id: one.id, problems, state: task?.state ?? "none", say: last?.text ?? "", first: then ? `${first} | ${one.answer} | ${then}` : first, firstMs, ms, actions: task?.actions ?? 0, asks: made.made.filter(({ action }) => /move|delete/.test(action)).length, inr: Number(task?.cost_inr ?? 0), lane: task?.lane ?? 0 };
};
const ACTIONS = ["files.find", "files.read", "files.new_folder", "files.move_rename", "files.delete", "files.open", "create.spreadsheet", "create.document", "create.note", "create.email_draft", "web.open", "app.open", "clipboard", "web.search_play"];

/** What people say while a task works, and what has to come of it. The PC takes its time, so that there is something to talk about. */
const TALKS: { begins: string; says: [words: string, wants: (now: { state: string; answer: string; tasks: { state: string; words: string }[]; done: string[] }) => boolean][] }[] = [
  { begins: "invoice-sheet", says: [
    ["How is it going?", ({ state, answer }) => state === "running" && /step|invoice|sheet|found|read/i.test(answer)], ["Volume thirty.", ({ state, done }) => state === "running" && done.includes("system.volume")],
    ["Stop.", ({ state, answer }) => state === "running" && /goes on/.test(answer)], ["Take a break with it.", ({ state }) => state === "paused"], ["Carry on.", ({ state }) => state === "running"],
    ["And then sort my desktop by type.", ({ tasks }) => tasks.length === 2 && tasks[1]!.state === "planned"], ["Forget the desktop, I don't want that any more.", ({ tasks }) => tasks[0]!.state === "running" && tasks[1]!.state === "stopped"],
    ["Only the invoice from Airtel, please, not the others.", ({ tasks }) => /Airtel/.test(tasks[0]!.words)], ["Cancel the task.", ({ state }) => state === "stopped"],
  ] },
  { begins: "three-pdfs", says: [
    ["Kitna kaam ho gaya?", ({ state, answer }) => state === "running" && answer.length > 10], ["Isko abhi rok do, baad mein karna.", ({ state }) => state === "paused"], ["Chalo, ab aage badho.", ({ state }) => state === "running"],
    ["What's the capital of France?", ({ state, answer }) => state === "running" && /Paris/.test(answer)], ["Yeh task cancel kar do.", ({ state }) => state === "stopped"],
  ] },
];
const talk = async ({ begins, says }: (typeof TALKS)[number]): Promise<number> => {
  const one = TASKS.find(({ id }) => id === begins)!;
  const { account, line, hands } = await somebody(one, 9_000);
  hands.answers["system.volume"] = () => ({ summary: "The volume is 30 now.", data: { level: 30 } });
  const answers = (): string[] => line.received.flatMap((message) => (message.type === "answer.panel" && message.text ? [message.text] : []));
  const state = (): string => (line.received.findLast((message) => message.type === "task.update") as { state: string } | undefined)?.state ?? "none";
  line.send({ type: "text.input", text: one.say });
  for (let waited = 0; waited < 200 && (state() !== "running" || answers().length === 0); waited += 1) await wait(50);
  let right = 0;
  for (const [words, wants] of says) {
    await wait(300);
    const before = answers().length;
    line.send({ type: "text.input", text: words });
    for (let waited = 0; waited < 160 && answers().length === before; waited += 1) await wait(50);
    let fine = false;
    for (let waited = 0; waited < 50 && !fine; waited += 1) {
      const { rows } = await server.database.query<{ state: string; words: string | null }>("SELECT state, work->>'words' AS words FROM tasks WHERE user_id = $1 ORDER BY created_at", [account.user.id]);
      fine = wants({ state: state(), answer: answers().at(-1) ?? "", tasks: rows.map((row) => ({ state: row.state, words: row.words ?? "" })), done: hands.asked.map(({ action }) => action) });
      if (!fine) await wait(50);
    }
    right += fine ? 1 : 0;
    console.log(`${fine ? "✓" : "✗"} ${begins}: ${words}\n    ${answers().slice(before).join(" | ") || "(no answer)"}${fine ? "" : `\n    PROBLEM: the task is "${state()}"`}`);
  }
  line.socket.close();
  return right;
};

if (options.report) writeFileSync(options.report, "");
if (options.talk) {
  const right = (await Promise.all(Array.from({ length: Number(options.times) }, () => TALKS.map(talk)).flat())).reduce((sum, one) => sum + one, 0);
  console.log(`\n${right} of ${TALKS.reduce((sum, { says }) => sum + says.length, 0) * Number(options.times)} sentences did what they should.`);
  await server.stop();
  process.exit(0);
}
const wanted = options.only?.split(",");
const jobs = Array.from({ length: Number(options.times) }, () => TASKS.filter(({ id }) => !wanted || wanted.includes(id))).flat();
const all: Ran[] = [];
let next = 0;
await Promise.all(Array.from({ length: Number(options["at-once"]) }, async () => {
  while (next < jobs.length) {
    const one = jobs[next++]!;
    const ran = await run(one).catch((error: unknown): Ran => ({ id: one.id, problems: [`broken: ${(error as Error).stack}`], state: "broken", say: "", first: "", firstMs: 0, ms: 0, actions: 0, asks: 0, inr: 0, lane: 0 }));
    all.push(ran);
    console.log(`${ran.problems.length ? "✗" : "✓"} ${ran.id}  ${(ran.ms / 1_000).toFixed(0)} s, ${ran.actions} actions, ${ran.asks} cards, ₹${ran.inr.toFixed(2)}, lane ${ran.lane}, first words after ${(ran.firstMs / 1_000).toFixed(1)} s\n    first: ${ran.first}\n    last:  ${ran.say}${ran.problems.map((one) => `\n    PROBLEM: ${one}`).join("")}`);
  }
}));
const middle = (numbers: number[]): number => numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? 0;
console.log(`\n${all.filter(({ problems }) => problems.length === 0).length} of ${all.length} went right. Half of them took at most ${(middle(all.map(({ ms }) => ms)) / 1_000).toFixed(0)} s and ₹${middle(all.map(({ inr }) => inr)).toFixed(2)}. The dearest cost ₹${Math.max(...all.map(({ inr }) => inr)).toFixed(2)}, all of them ₹${all.reduce((sum, { inr }) => sum + inr, 0).toFixed(2)}.`);
await server.stop();
process.exit(0);
