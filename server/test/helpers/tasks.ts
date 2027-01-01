import type { Planner, PlannerAsked, Reply } from "../../src/tasks/planner.ts";
import type { Research } from "../../src/tasks/research.ts";
import { STANDARD_TASKS, type TaskSettings } from "../../src/tasks/settings.ts";
import type { Planning } from "../../src/tasks/start.ts";
import { noUsage } from "../../src/voice/provider.ts";

/** One answer of the played planner: what it calls, or what it says, or a mistake. `hold`: it takes so long. `thinks`: it has listened when it was asked about a step. */
export type Answer = { calls?: [name: string, args: Record<string, unknown> | string][]; text?: string; cut?: boolean; fail?: Error; hold?: number; cost?: number; thinks?: true };
/** Gets what it was asked, so that an answer can depend on a result. */
export type Script = (Answer | ((asked: PlannerAsked) => Answer))[];

export interface PlayedPlanner {
  planning: Planning;
  asked: PlannerAsked[];
  /** What the planner says next, one answer after the other. Without any, it waits until it is stopped. */
  next(...script: Script): void;
  /** What is left of a test that has failed ends, so that it takes nothing away from the next one. */
  forget(): void;
  /** The results that the last request has shown it, the newest last. */
  results(): { ok: boolean; code: string; summary: string; data: Record<string, unknown> }[];
}

export const PLAN = (labels: [label: string, done: string][], more: Record<string, unknown> = {}): [string, Record<string, unknown>] => ["plan", {
  title: "December invoices", say: "I'll find the invoices, total them in Excel and move them. I'll ask before I move anything.", steps: labels.map(([label, done]) => ({ label, done })), documents: 0, sources: 0, written_pages: 0, ...more,
}];

/** A planner that does what the test says, and nothing of the web. */
export const playPlanner = (changes: Partial<TaskSettings> = {}, research: Research = async () => undefined): PlayedPlanner => {
  const [script, asked]: [Script, PlannerAsked[]] = [[], []];
  const waiting: (() => void)[] = [];
  /** The tasks of the tests before. Each of them tries again after a while, and would take an answer that is meant for another one. */
  const old = new Set<string>();
  let age = 0;
  const planner: Planner = async (question) => {
    asked.push(structuredClone({ ...question, signal: undefined, spent: undefined }) as unknown as PlannerAsked);
    const stopped = new Promise<never>((_, reject) => { question.signal.addEventListener("abort", () => reject(question.signal.reason as Error), { once: true }); });
    stopped.catch(() => undefined);
    // It was asked about the steps that it has left out, and stays with it.
    const last = question.messages.findLast(({ role }) => role === "assistant");
    if (question.messages.at(-1)!.text?.includes("Nothing was done yet for") && last?.role === "assistant" && !(typeof script[0] === "object" && script[0].thinks)) script.unshift({ calls: [[last.calls![0]!.name, last.calls![0]!.arguments]] });
    if (old.has(question.session)) await stopped;
    const born = age;
    while (script.length === 0 && born === age) await Promise.race([stopped, new Promise<void>((resolve) => waiting.push(resolve))]);
    if (born !== age) throw new Error("This belongs to another test");
    const one = script.shift()!;
    const { calls = [], text = "", cut = false, fail, hold = 0, cost = 0.001 } = typeof one === "function" ? one(asked.at(-1)!) : one;
    if (hold) await Promise.race([stopped, new Promise((resolve) => { setTimeout(resolve, hold); })]);
    const { model } = question.planners[0]!;
    question.spent("openrouter", { ...noUsage(model), reported_cost_usd: cost });
    if (fail) throw fail;
    return { text, calls: calls.map(([name, args], i) => ({ id: `c${i}`, name, arguments: typeof args === "string" ? args : JSON.stringify(args) })), cut, thinking: undefined, model } satisfies Reply;
  };
  return {
    planning: { planner, research, settings: { ...STANDARD_TASKS, ...changes } }, asked,
    forget() { age += 1; script.length = 0; for (const { session } of asked) old.add(session); for (const goOn of waiting.splice(0)) goOn(); },
    next(...answers) { script.push(...answers); for (const goOn of waiting.splice(0)) goOn(); },
    results: () => asked.at(-1)!.messages.flatMap((message) => (message.role === "tool" ? [JSON.parse(message.text) as ReturnType<PlayedPlanner["results"]>[number]] : [])),
  };
};
