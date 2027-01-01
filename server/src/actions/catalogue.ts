import { readFileSync } from "node:fs";
import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import type { ToolDefinition } from "../voice/provider.ts";

/** One thing that the assistant can do, as shared/actions describes it (spec 10.3, Appendix B). */
export interface Action {
  /** Such as "app.open". */
  id: string;
  runs_on: "pc" | "server";
  tier: "everyday" | "risky" | "dangerous";
  /** For the model: when to use it, and when not. */
  description: string;
  parameters: Schema;
}
export interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  [key: string]: unknown;
}

const { version, actions } = JSON.parse(readFileSync(new URL("../../../shared/actions/catalogue.json", import.meta.url), "utf8")) as { version: number; actions: Action[] };

/** An app with an older list than this cannot carry out anything. */
export const OLDEST_CATALOGUE = 2;
/** From this one on, an app knows what a task is: it shows the card with Pause and Stop. */
export const WITH_TASKS = version;

/** A report is only written in a task, and the phone comes in Phase 8. */
const NOT_CALLED = new Set(["web.research_report", "phone.send_screenshot", "phone.send_file"]);
const IN_TASKS = new Set(["start_task", "task.control"]);

/** Some hosts of the models do not allow a dot in the name of a tool. */
const toolName = (id: string): string => id.replaceAll(".", "_");

const known = new Map(actions.filter(({ id }) => !NOT_CALLED.has(id)).map((action) => [toolName(action.id), action]));

/** The action that a tool of the model stands for. */
export const actionOf = (name: string): Action | undefined => known.get(name);

/** Any action of the list, also one that only a task can use. */
export const actionById = (id: string): Action | undefined => actions.find((action) => action.id === id);

/** Those that only find something out, or those of their uses that do. */
const LOOKS: Record<string, true | string[]> = {
  "files.find": true, "files.read": true, "web.live_answer": true, "screen.explain": true, clipboard: ["read"], "pc.status": true, "pc.slow": true,
  "task.control": ["progress"], reminders: ["list"], memory: ["recall", "list"], routines: ["list"],
};

/** "..., and not for data that must first be gathered from files (use start_task)": the whole of it, because without tasks the model does it itself as before. */
const TO_TASKS = /(, and not| or|, nor| Not) [^.,(]*\(use start_task\)\./g;
/** All that the model may call. A hint at a tool that is not there would only mislead it, and without tasks there are fewer of them. */
const toolsWith = (tasks: boolean): ToolDefinition[] => [...known].filter(([, { id }]) => tasks || !IN_TASKS.has(id)).map(([name, { id, description, parameters }]) => ({
  name, description: (tasks ? description : description.replace(TO_TASKS, (_, begins: string) => (begins === " Not" ? "" : "."))).replace(/ \(use phone_\w+\)/g, ""), parameters,
  ...(LOOKS[id] ? { looks: LOOKS[id] } : {}), ...(id === "files.find" ? { searches: true as const } : {}),
}));
export const TOOLS = toolsWith(true);
export const TOOLS_WITHOUT_TASKS = toolsWith(false);

/** Whether a call only finds something out. */
export const onlyLooks = ({ looks }: Pick<ToolDefinition, "looks">, parameters: Record<string, unknown>): boolean => looks === true || (looks?.includes(String(parameters["op"])) ?? false);

/** The same schema, but nothing may be there that it does not describe (17.5). */
export const closed = (schema: Schema): Schema => ({
  ...schema,
  ...(schema.properties ? { properties: Object.fromEntries(Object.entries(schema.properties).map(([name, part]) => [name, closed(part)])), additionalProperties: false } : {}),
  ...(schema.items ? { items: closed(schema.items) } : {}),
});
const ajv = new Ajv({ allErrors: true, strict: true });
const checks = new Map<string, ValidateFunction>(actions.map(({ id, parameters }) => [id, ajv.compile(closed(parameters))]));

export const inWords = ({ instancePath, keyword, params, message }: ErrorObject): string => {
  const at = instancePath.slice(1).replaceAll("/", ".");
  if (keyword === "additionalProperties") return `${at ? `${at} has` : "there is"} no parameter "${String(params["additionalProperty"])}"`;
  if (keyword === "required") return `"${String(params["missingProperty"])}" is missing${at ? ` in ${at}` : ""}`;
  if (keyword === "enum") return `${at} can only be ${(params["allowedValues"] as string[]).map((value) => `"${value}"`).join(", ")}`;
  return `${at} ${message ?? "is wrong"}`;
};

/** What is wrong with the parameters, in words that the model can use, or nothing. */
export const wrongWith = ({ id }: Action, parameters: Record<string, unknown>): string | undefined => {
  const check = checks.get(id)!;
  return check(parameters) ? undefined : (check.errors ?? []).slice(0, 4).map(inWords).join("; ");
};
