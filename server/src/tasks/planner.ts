import type { Log } from "../lib/log.ts";
import type { Access } from "../voice/connection.ts";
import { createPlannerAsk } from "../voice/openrouter.ts";
import { type ProviderUsage, type ToolDefinition, VoiceFailure } from "../voice/provider.ts";
import type { AskPlanner, Call, Message } from "../voice/services.ts";
import { createTogetherPlannerAsk } from "../voice/together.ts";
import type { PlannerModel } from "./settings.ts";

/** What a planner has answered, and which model it was. Only the same one can read its `thinking` again. */
export interface Reply { text: string; calls: Call[]; cut: boolean; thinking: unknown; model: string }

export interface PlannerAsked {
  planners: PlannerModel[];
  session: string;
  /** `by` is the model that has written it. */
  messages: (Message & { by?: string })[];
  tools: ToolDefinition[];
  most: number;
  signal: AbortSignal;
  spent: (company: string, usage: ProviderUsage) => void;
}
export type Planner = (asked: PlannerAsked) => Promise<Reply>;

export interface PlannerParts {
  keys: { openrouter?: string | undefined; together?: string | undefined };
  /** Nothing has come for so long, so this one is given up. */
  silentMs: number;
  log: Log;
  /** Other addresses than those of the companies. Only the tests have some. */
  addresses?: { openrouter?: string; together?: string };
  /** Another way to a company. Only the trial with the real models has one. */
  access?: { openrouter?: Access };
}

/** Nobody can be asked now. What the task has done so far stays. */
export class NoPlanner extends Error {}

/** Asks one planner after the other until one has answered. Without a key for the main company there is none. */
export const createPlanner = ({ keys, silentMs, log, addresses = {}, access = {} }: PlannerParts): Planner | undefined => {
  const { openrouter, together } = keys;
  if (!openrouter) return undefined;
  const at = (key: string, url: string | undefined): { key: string; url?: string } => ({ key, ...(url ? { url } : {}) });
  const companies: Partial<Record<PlannerModel["company"], AskPlanner>> = {
    openrouter: createPlannerAsk(access.openrouter ?? at(openrouter, addresses.openrouter)),
    ...(together ? { together: createTogetherPlannerAsk(at(together, addresses.together)) } : {}),
  };
  const ask = async ({ company, model, hosts, effort }: PlannerModel, { session, messages, tools, most, signal, spent }: PlannerAsked): Promise<Reply> => {
    const silent = new AbortController();
    const wait = (): NodeJS.Timeout => setTimeout(() => silent.abort(new VoiceFailure("timeout", "silent")), silentMs);
    let timer = wait();
    // The thoughts of another model are of no use to this one, and some companies refuse them.
    const own = messages.map((message): Message => (message.role === "assistant" && message.by !== model ? { ...message, thinking: undefined } : message));
    const job = companies[company]!({ model, hosts, effort, session, messages: own, tools, most }, AbortSignal.any([signal, silent.signal]));
    try {
      let text = "";
      let reply: Reply | undefined;
      // To its very end, because what it has cost comes last.
      for await (const part of job) {
        clearTimeout(timer);
        timer = wait();
        if (part.type === "text") text += part.text;
        if (part.type === "end") reply = { text, calls: part.calls, cut: part.cut ?? false, thinking: part.thinking, model };
      }
      if (reply) return reply;
      throw new VoiceFailure("protocol", "no_end");
    } finally {
      clearTimeout(timer);
      const used = job.usage();
      if (used) spent(company, used);
    }
  };
  return async (asked) => {
    for (const one of asked.planners) {
      if (!companies[one.company]) continue;
      try {
        return await ask(one, asked);
      } catch (error) {
        if (asked.signal.aborted) throw error;
        log.warn({ code: error instanceof VoiceFailure ? `${error.kind}.${error.code}`.replace(/[^\w.-]/g, "_").slice(0, 60) : "other" }, "tasks.planner_failed");
      }
    }
    throw new NoPlanner("No planner has answered");
  };
};
