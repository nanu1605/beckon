import assert from "node:assert/strict";
import { test } from "node:test";

import type { Wish } from "../src/actions/desk.ts";
import { done, not } from "../src/actions/results.ts";
import { NoPlanner } from "../src/tasks/planner.ts";
import { STANDARD_TASKS } from "../src/tasks/settings.ts";
import { isActive, isOver, type Task } from "../src/tasks/store.ts";
import { type TaskParts, Tasks } from "../src/tasks/tasks.ts";

/**
 * Somebody starts tasks, pauses them, answers, says more, stops them and lets the PC go away, all at random moments, while a planner calls
 * whatever comes to its mind. Whatever happens: the messages are in an order that the hosts take, one task works at a time, none works while
 * it is paused, and in the end none is left behind. Each number is another story, and the same one every time as far as the clock allows it.
 */
type ActionResult = ReturnType<typeof done>;
const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const story = async (seed: number): Promise<string[]> => {
  let last = seed;
  const random = (): number => { last = (last * 1_664_525 + 1_013_904_223) >>> 0; return last / 2 ** 32; };
  const pick = <T>(all: T[]): T => all[Math.floor(random() * all.length)]!;
  const wrong = new Set<string>();
  const [all, written, working] = [[] as Task[], new Map<string, Task>(), new Map<string, number>()];
  /** Paused by the user, and not carried on. */
  const rests = new Set<string>();
  let here = true;
  let carriedOn = 0;

  const begins = (id: string, what: string): void => {
    if ((working.get(id) ?? 0) > 0) wrong.add(`two things at the same time in one task: ${what}`);
    if (rests.has(id)) wrong.add(`it works although it is paused: ${what}`);
    if (all.filter(isActive).length > 1) wrong.add("two tasks work at the same time");
    working.set(id, (working.get(id) ?? 0) + 1);
  };
  const ends = (id: string): void => { working.set(id, working.get(id)! - 1); };

  const planner: TaskParts["planner"] = async ({ session, messages, signal }) => {
    begins(session, "the planner");
    try {
      const own = messages.slice(2);
      for (let i = 0; i < own.length; i += 1) {
        const one = own[i]!;
        if (one.role === "tool") { wrong.add("a result without its call"); break; }
        if (one.role !== "assistant" || !one.calls?.length) continue;
        const answers = own.slice(i + 1, i + 1 + one.calls.length).map((next) => (next.role === "tool" ? next.callId : ""));
        if (answers.toSorted().join() !== one.calls.map(({ id }) => id).toSorted().join()) { wrong.add("a call without its answer"); break; }
        i += one.calls.length;
      }
      await new Promise<void>((resolve, reject) => {
        const stop = (): void => reject(signal.reason as Error);
        if (signal.aborted) return stop();
        setTimeout(resolve, random() * 6);
        signal.addEventListener("abort", stop, { once: true });
      });
      if (random() < 0.02) throw new NoPlanner("Nobody answers");
      const step = 1 + Math.floor(random() * 4);
      const plan = (): [string, unknown] => ["plan", { title: "T", say: "I'll do it.", steps: Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => ({ label: `Doing ${i}`, done: `Did ${i}` })), documents: 0, sources: 0, written_pages: 0 }];
      const any = (): [string, unknown] => pick<() => [string, unknown]>([
        () => ["files_find", { query: "x", step }], () => ["files_find", { query: "x", step }], () => ["create_note", { title: "N", text: "hi", step }],
        () => ["files_move_rename", { items: [{ from: "f_1", to: "X", to_is: "folder" }], step }], () => ["files_move_rename", { items: [{ from: "f_2", to: "X", to_is: "folder" }], step }],
        () => ["ask_user", { question: "Which?", step }], () => ["calculate", { sums: [{ what: "a", expression: "1+1" }], step }], plan, () => ["files_read", "{broken"], () => ["nothing", {}],
        () => ["finish", { complete: random() < 0.5, say: "Over." }],
      ])();
      const hasPlan = own.some((message) => message.role === "assistant" && message.calls?.some(({ name }) => name === "plan"));
      const calls = !hasPlan && random() < 0.9 ? [plan()] : random() < 0.07 ? [] : Array.from({ length: pick([1, 1, 1, 2, 3, 4]) }, any);
      return { text: calls.length ? "" : "Hm.", calls: calls.map(([name, args], i) => ({ id: `c${i}`, name, arguments: typeof args === "string" ? args : JSON.stringify(args) })), cut: random() < 0.06, thinking: undefined, model: "played" };
    } finally { ends(session); }
  };
  let made = 0;
  const run: TaskParts["desk"]["run"] = async ({ taskId, tool }) => {
    begins(taskId!, tool);
    await wait(random() * 5);
    const over = (result: ActionResult): { result: ActionResult } => { ends(taskId!); return { result }; };
    if (!here) return over(not("offline", "The PC is away."));
    if (tool !== "files_move_rename") return over(random() < 0.15 ? not("failed", "It did not work.") : done("Done.", { ref: `f_${(made += 1)}`, name: "x" }));
    const later = Promise.withResolvers<{ result: ActionResult }>();
    // Nobody has pressed anything after a break or too long a wait, so the question is still open then.
    let [isOpen, isAnswered] = [true, false];
    const answer = (result: ActionResult): void => { if (isAnswered) return; isAnswered = true; isOpen = result.code === "timeout" || result.code === "cancelled"; later.resolve(over(result)); };
    const timer = setTimeout(() => answer(pick([done("Moved."), done("Moved."), not("denied", "No."), not("timeout", "Nobody has answered.")])), random() * 15);
    return { result: not("waiting_for_user", "It waits.", { approval: true }), later: later.promise, waits: () => isOpen, question: "Move?", cancel: () => { clearTimeout(timer); setTimeout(() => answer(not("cancelled", "Taken back.")), 1); } };
  };
  const tasks = new Tasks({
    log: { info() {}, warn() {}, error({ err }: { err?: Error }) { wrong.add(`an error: ${err?.message}`); } } as unknown as TaskParts["log"],
    settings: { ...STANDARD_TASKS, away_ms: 30, plan_ms: 20, low: { ...STANDARD_TASKS.low, actions: 6 } },
    store: { async open() { return []; }, async save(task: Task) { await wait(random() * 2); written.set(task.id, structuredClone(task)); }, async add(task: Task) { all.push(task); await wait(1); }, async did() { await wait(random()); }, async waitedFor() { return []; } } as unknown as TaskParts["store"],
    planner, research: async () => undefined, desk: { run },
    about: async () => { await wait(random()); return { settings: { time_zone: "Asia/Kolkata", hindi_script: "roman", address: "", name: "", city: "" }, facts: [] } as unknown as Awaited<ReturnType<TaskParts["about"]>>; },
    limits: async () => ({ hard_tasks_a_month: 1 }) as Awaited<ReturnType<TaskParts["limits"]>>,
    usage: { async tasksLeft() { return 5; }, async takeTask() { await wait(1); return true; }, async returnTask() {}, async takeHard() { await wait(1); return random() < 0.5; }, async capReached() { await wait(random()); return random() < 0.02; }, async pay() { return 0; } },
    pcOf: () => (here ? "pc" : undefined), send() {}, announce() {}, happened() {}, wrote() {},
  });
  const wish = { userId: "u", source: "voice", words: "Do it", before: "", outside: false, links: new Set() } as unknown as Wish;
  const pauses = async (one: Task | undefined, how: () => Promise<unknown>): Promise<void> => {
    const before = carriedOn;
    await how();
    if (one?.state === "paused" && before === carriedOn) rests.add(one.id);
  };
  const goesOn = (): void => { carriedOn += 1; rests.clear(); };
  const wants = async (): Promise<unknown> => {
    const one = all.find(isActive);
    const resting = all.find(({ state }) => state === "paused");
    switch (pick(["start", "pause", "go on", "answer", "answer", "stop", "press pause", "press go on", "press stop", "away", "nothing", "nothing"])) {
      case "start": return tasks.start(wish, "Do it");
      case "pause": return pauses(one, () => tasks.control("u", "pause"));
      case "go on": goesOn(); return tasks.control("u", "resume");
      case "answer": goesOn(); return tasks.control("u", "answer", "The first");
      case "stop": return tasks.control("u", "stop");
      case "press pause": return one && pauses(one, () => tasks.press("u", one.id, "pause"));
      case "press go on": goesOn(); return resting && tasks.press("u", resting.id, "resume");
      case "press stop": return one && random() < 0.5 && tasks.press("u", one.id, "stop");
      case "away": here = false; await wait(random() * 50); here = true; return undefined;
      default: return undefined;
    }
  };
  await tasks.start(wish, "Do it");
  // Now and then two things at once: a word and a press on the card.
  for (let i = 0; i < 14; i += 1) { await wait(random() * 12); await (random() < 0.2 ? Promise.all([wants(), wants()]) : wants()); }
  // Everything comes to rest: it is over, or waits for the user.
  const isBusy = (): boolean => [...working.values()].some((many) => many > 0) || all.some(({ state }) => state === "running" || state === "waiting_approval");
  for (let calm = 0, i = 0; calm < 10 && i < 1_500; i += 1) { await wait(5); calm = isBusy() ? 0 : calm + 1; }
  if (isBusy()) wrong.add("it never comes to rest");
  if (all.some(({ state }) => state === "planned") && !all.some(isActive)) wrong.add("one waits for its turn, and nothing works");
  for (const task of all) if (isOver(task) && task.plan.some(({ state }) => state === "running" || state === "needs_approval")) wrong.add(`it is ${task.state}, and a step of it still runs`);
  for (const task of all) if (written.get(task.id)?.state !== task.state && written.has(task.id)) wrong.add(`it is ${task.state}, and written down as ${written.get(task.id)!.state}`);
  await tasks.stop();
  return [...wrong].map((what) => `story ${seed}: ${what}`);
};

test("whatever the user, the PC and the planner do at the same moment, one task works at a time and none is left behind", async () => {
  const [from, many] = [Number(process.env["STORIES_FROM"] ?? 1), Number(process.env["STORIES"] ?? 120)];
  const wrong: string[] = [];
  for (let at = from; at < from + many; at += 20) wrong.push(...(await Promise.all(Array.from({ length: Math.min(20, from + many - at) }, (_, i) => story(at + i)))).flat());
  assert.deepEqual(wrong, []);
});
