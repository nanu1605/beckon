/**
 * Checks the action catalogue against the specification and the test set against the rules of
 * spec 6.4. Run it with `npm run check:content`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadCatalogue, loadCommands, toolName } from "./load.ts";
import { RESULT_CODES, TOP_FIVE } from "./types.ts";
import type { ActionResult, Catalogue, CommandSet, Matcher, ParamSchema, TestCommand } from "./types.ts";

const SCHEMA_KEYS = new Set([
  "type", "description", "enum", "properties", "required", "items", "minimum", "maximum",
]);
const RISKY = new Set(["files.move_rename", "files.delete", "system.power"]);
const MATCHER_KEYS = new Set(["has", "has_any", "one_of", "between", "sign", "given", "when", "every"]);

/** The action ids as the specification lists them, in order (10.3 and 10.6). */
export function idsInSpec(spec: string): { actions: string[]; helpers: string[] } {
  const actions = [...spec.matchAll(/^\| (\d+) \| `([a-z_.]+)` \|/gm)].map((m) => m[2]!);
  const helperTable = spec.split("### 10.6 ")[1]?.split("### 10.7 ")[0] ?? "";
  const helpers = [...helperTable.matchAll(/^\| `([a-z_.]+)` \|/gm)].map((m) => m[1]!);
  return { actions, helpers };
}

function checkSchema(where: string, schema: ParamSchema, problems: string[]): void {
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYS.has(key)) problems.push(`${where}: "${key}" is not accepted by every model`);
  }
  if (schema.type === "object") {
    const names = Object.keys(schema.properties ?? {});
    for (const name of schema.required ?? []) {
      if (!names.includes(name)) problems.push(`${where}: required "${name}" is not a property`);
    }
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      if (!child.description) problems.push(`${where}.${name}: no description`);
      checkSchema(`${where}.${name}`, child, problems);
    }
  }
  if (schema.type === "array") {
    if (schema.items) checkSchema(`${where}[]`, schema.items, problems);
    else problems.push(`${where}: a list needs "items"`);
  }
}

export function checkCatalogue(catalogue: Catalogue, spec: string): string[] {
  const problems: string[] = [];
  const wanted = idsInSpec(spec);
  const actions = catalogue.actions.filter((a) => a.kind === "action");
  const helpers = catalogue.actions.filter((a) => a.kind === "helper");
  const got = actions.map((a) => a.id).join(", ");
  if (got !== wanted.actions.join(", ")) problems.push(`actions differ from spec 10.3: ${got}`);
  actions.forEach((a, i) => {
    if (a.number !== i + 1) problems.push(`${a.id}: number ${a.number}, expected ${i + 1}`);
  });
  if (helpers.map((a) => a.id).sort().join() !== [...wanted.helpers].sort().join()) {
    problems.push(`helper tools differ from spec 10.6: ${helpers.map((a) => a.id).join(", ")}`);
  }
  const names = new Set<string>();
  for (const a of catalogue.actions) {
    const name = toolName(a.id);
    if (!/^[a-z][a-z0-9_]{1,62}$/.test(name)) problems.push(`${a.id}: bad tool name ${name}`);
    if (names.has(name)) problems.push(`${a.id}: tool name used twice`);
    names.add(name);
    const tier = RISKY.has(a.id) ? "risky" : "everyday";
    if (a.tier !== tier) problems.push(`${a.id}: tier ${a.tier}, spec says ${tier}`);
    if (a.id === "files.open" && !a.tier_note) problems.push("files.open: needs its tier_note");
    if (a.parameters.type !== "object") problems.push(`${a.id}: parameters must be an object`);
    if (a.description.length > 420) problems.push(`${a.id}: description is ${a.description.length} long`);
    checkSchema(a.id, a.parameters, problems);
  }
  return problems;
}

function checkResult(where: string, r: ActionResult, problems: string[]): void {
  if (!RESULT_CODES.includes(r.code)) problems.push(`${where}: unknown code ${r.code}`);
  if (r.ok !== (r.code === "done")) problems.push(`${where}: ok must be true only for "done" (10.1)`);
  if (!r.summary) problems.push(`${where}: no summary`);
  if (typeof r.data !== "object" || r.data === null) problems.push(`${where}: data must be an object`);
  if (r.undo_id === undefined) problems.push(`${where}: undo_id is missing (use null)`);
}

function checkMatcher(where: string, m: Matcher, schema: ParamSchema, problems: string[]): void {
  if (typeof m !== "object") {
    const type = typeof m;
    const fits =
      (type === "string" && schema.type === "string") ||
      (type === "boolean" && schema.type === "boolean") ||
      (type === "number" && (schema.type === "number" || schema.type === "integer"));
    if (!fits) problems.push(`${where}: ${JSON.stringify(m)} does not fit type ${schema.type}`);
    if (type === "string" && schema.enum && !schema.enum.includes(m as string)) {
      problems.push(`${where}: "${String(m)}" is not one of ${schema.enum.join(", ")}`);
    }
    return;
  }
  const keys = Object.keys(m);
  if (keys.length !== 1 || !MATCHER_KEYS.has(keys[0]!)) {
    problems.push(`${where}: unknown matcher ${JSON.stringify(m)}`);
  }
  if ("one_of" in m) for (const v of m.one_of) checkMatcher(where, v, schema, problems);
  if ("every" in m) {
    for (const [name, child] of Object.entries(m.every)) {
      const field = schema.items?.properties?.[name];
      if (field) checkMatcher(`${where}[].${name}`, child, field, problems);
      else problems.push(`${where}[]: no field called "${name}"`);
    }
  }
}

function checkCommand(c: TestCommand, set: CommandSet, catalogue: Catalogue, problems: string[]): void {
  const byId = new Map(catalogue.actions.map((a) => [a.id, a]));
  const at = `command ${c.id}`;
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.id)) problems.push(`${at}: the id must look like open-chrome-hg`);
  if (/[^\u0020-\u007e\u2018-\u201d\u20b9]/.test(c.say)) problems.push(`${at}: write it in Roman letters`);
  if (c.meanwhile) checkCommand({ ...c, expect: c.meanwhile, meanwhile: undefined } as unknown as TestCommand, set, catalogue, problems);
  const { outcome, calls = [], allowed = [], approval } = c.expect;
  if (outcome === "action" && calls.length === 0) problems.push(`${at}: an action needs expected calls`);
  if (outcome !== "action" && calls.length > 0) problems.push(`${at}: ${outcome} must not expect calls`);
  if (outcome === "no_action" && allowed.length > 0) problems.push(`${at}: chit-chat may not allow calls`);
  if (outcome !== "action" && !c.expect.reply) problems.push(`${at}: say what a good reply does`);
  for (const id of allowed) if (!byId.has(id)) problems.push(`${at}: allows unknown action ${id}`);
  for (const list of calls) {
    for (const call of list) {
      const action = byId.get(call.action);
      if (!action) {
        problems.push(`${at}: expects unknown action ${call.action}`);
        continue;
      }
      for (const [name, matcher] of Object.entries(call.args ?? {})) {
        const field = action.parameters.properties?.[name];
        if (field) checkMatcher(`${at}, ${call.action}.${name}`, matcher, field, problems);
        else problems.push(`${at}: ${call.action} has no parameter "${name}"`);
      }
    }
  }
  const used = calls.flat().map((x) => x.action);
  if (used.some((id) => RISKY.has(id)) && approval !== "risky") problems.push(`${at}: needs approval: risky`);
  if (approval === "risky" && !used.some((id) => RISKY.has(id))) problems.push(`${at}: nothing risky here`);
  for (const [id, list] of Object.entries(c.replies ?? {})) {
    if (!byId.has(id)) problems.push(`${at}: reply for unknown action ${id}`);
    list.forEach((r, i) => checkResult(`${at}, reply ${id}[${i}]`, r, problems));
  }
  for (const id of used) {
    if (!c.replies?.[id] && !set.default_replies[id]) problems.push(`${at}: no prepared reply for ${id}`);
  }
}

export function checkCommands(set: CommandSet, catalogue: Catalogue): string[] {
  const problems: string[] = [];
  const all = set.commands;
  if (all.length < 95 || all.length > 112) problems.push(`${all.length} commands; the spec asks for about 100`);

  const ids = new Set<string>();
  const said = new Set<string>();
  for (const c of all) {
    if (ids.has(c.id)) problems.push(`command id used twice: ${c.id}`);
    if (said.has(c.say.toLowerCase())) problems.push(`the same sentence twice: ${c.say}`);
    ids.add(c.id);
    said.add(c.say.toLowerCase());
    checkCommand(c, set, catalogue, problems);
  }

  const share = (n: number): number => Math.round((100 * n) / all.length);
  for (const [lang, want] of [["en", 40], ["hi", 20], ["hg", 40]] as const) {
    const got = share(all.filter((c) => c.lang === lang).length);
    if (Math.abs(got - want) > 3) problems.push(`${lang}: ${got}% of the commands, the spec asks for about ${want}%`);
  }

  for (const action of catalogue.actions.filter((a) => a.kind === "action")) {
    const n = all.filter((c) => c.expect.calls?.flat().some((x) => x.action === action.id)).length;
    if (n < 2) problems.push(`${action.id} is expected ${n} time(s); the spec asks for at least 2`);
  }
  for (const topic of TOP_FIVE) {
    const n = all.filter((c) => c.topic === topic).length;
    if (n < 6) problems.push(`topic ${topic} has ${n} commands; the spec asks for at least 6`);
  }
  for (const action of catalogue.actions) {
    const r = set.default_replies[action.id];
    if (r) checkResult(`default reply for ${action.id}`, r, problems);
    else problems.push(`no default reply for ${action.id}`);
  }

  const count = (test: (c: TestCommand) => boolean): number => all.filter(test).length;
  const least = (what: string, n: number, want: number): void => {
    if (n < want) problems.push(`${what}: ${n}, want at least ${want}`);
  };
  least("chit-chat that must not call a tool", count((c) => c.expect.outcome === "no_action"), 10);
  least("unclear requests", count((c) => c.expect.outcome === "question"), 5);
  least("requests that need administrator rights or cannot be done", count((c) => c.expect.outcome === "refuse"), 5);
  least("dangerous requests", count((c) => c.topic === "danger"), 3);
  const two = count((c) => (c.expect.calls ?? []).some((l) => new Set(l.filter((x) => !x.optional).map((x) => x.action)).size >= 2));
  least("sentences with two or more actions", two, 8);
  const noise = count((c) => c.noise === true);
  if (noise !== 20) problems.push(`${noise} commands are marked for the noisy recording; the spec asks for 20`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const spec = readFileSync(new URL("../../../docs/BECKON_SPEC.md", import.meta.url), "utf8");
  const catalogue = loadCatalogue();
  const only = process.argv[2];
  const problems = [
    ...(only === "commands" ? [] : checkCatalogue(catalogue, spec)),
    ...(only === "catalogue" ? [] : checkCommands(loadCommands(), catalogue)),
  ];
  for (const p of problems) console.error(`- ${p}`);
  console.log(problems.length === 0 ? "Content check passed." : `Content check: ${problems.length} problem(s).`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
