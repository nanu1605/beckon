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
interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  [key: string]: unknown;
}

const { version, actions } = JSON.parse(readFileSync(new URL("../../../shared/actions/catalogue.json", import.meta.url), "utf8")) as { version: number; actions: Action[] };

/** An app with an older list than this cannot carry out anything. */
export const CATALOGUE_VERSION = version;

/** Longer tasks come in Phase 4, and the phone in Phase 8. */
const LATER = new Set(["start_task", "task.control", "web.research_report", "phone.send_screenshot", "phone.send_file"]);

/** Some hosts of the models do not allow a dot in the name of a tool. */
const toolName = (id: string): string => id.replaceAll(".", "_");

const known = new Map(actions.filter(({ id }) => !LATER.has(id)).map((action) => [toolName(action.id), action]));

/** The action that a tool of the model stands for. */
export const actionOf = (name: string): Action | undefined => known.get(name);

/** Those that only find something out, or those of their uses that do. */
const LOOKS: Record<string, true | string[]> = {
  "files.find": true, "files.read": true, "web.live_answer": true, "screen.explain": true, clipboard: ["read"], "pc.status": true, "pc.slow": true,
  reminders: ["list"], memory: ["recall", "list"], routines: ["list"],
};

/** All that the model may call. A hint at a tool that is not there yet would only mislead it. */
export const TOOLS: ToolDefinition[] = [...known].map(([name, { id, description, parameters }]) => ({
  name, description: description.replace(/ \(use (?:start_task|phone_\w+)\)/g, ""), parameters,
  ...(LOOKS[id] ? { looks: LOOKS[id] } : {}), ...(id === "files.find" ? { searches: true as const } : {}),
}));

/** Whether a call only finds something out. */
export const onlyLooks = ({ looks }: Pick<ToolDefinition, "looks">, parameters: Record<string, unknown>): boolean => looks === true || (looks?.includes(String(parameters["op"])) ?? false);

/** The same schema, but nothing may be there that it does not describe (17.5). */
const closed = (schema: Schema): Schema => ({
  ...schema,
  ...(schema.properties ? { properties: Object.fromEntries(Object.entries(schema.properties).map(([name, part]) => [name, closed(part)])), additionalProperties: false } : {}),
  ...(schema.items ? { items: closed(schema.items) } : {}),
});
const ajv = new Ajv({ allErrors: true, strict: true });
const checks = new Map<string, ValidateFunction>([...known].map(([, { id, parameters }]) => [id, ajv.compile(closed(parameters))]));

const inWords = ({ instancePath, keyword, params, message }: ErrorObject): string => {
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
