import { type Action, type Definition, type Field, type Model, type Type, pascal } from "./model.ts";

const type = (t: Type): string => {
  switch (t.kind) {
    case "string": return "string";
    case "integer": case "number": return "number";
    case "boolean": return "boolean";
    case "anything": return "unknown";
    case "const": return JSON.stringify(t.value);
    case "list": return t.of.kind === "name" || t.of.kind === "string" ? `${type(t.of)}[]` : `Array<${type(t.of)}>`;
    case "map": return `Record<string, ${type(t.of)}>`;
    case "name": return t.name;
  }
};

const doc = (text: string, indent = ""): string => (text ? `${indent}/** ${text.replaceAll("*/", "* /")} */\n` : "");
const key = (name: string): string => (/^[a-z_][a-z0-9_]*$/i.test(name) ? name : JSON.stringify(name));
const field = (f: Field): string => `${doc(f.doc, "  ")}  ${key(f.name)}${f.required ? "" : "?"}: ${type(f.type)}${f.nullable ? " | null" : ""};\n`;

const definition = (d: Definition): string => {
  switch (d.kind) {
    case "alias": return `${doc(d.doc)}export type ${d.name} = ${type(d.type)};\n`;
    case "choice": return `${doc(d.doc)}export type ${d.name} = ${d.values.map((v) => JSON.stringify(v)).join(" | ")};\n`;
    case "record": return `${doc(d.doc)}export interface ${d.name} {\n${d.fields.map(field).join("")}}\n`;
    case "union": return `${doc(d.doc)}export type ${d.name} =\n${d.members.map((m) => `  | ${m.record}`).join("\n")};\n`;
  }
};

export const typescript = (intro: string, model: Model): string => `// ${intro}\n\n${model.definitions.map(definition).join("\n")}`;

export const typescriptActions = (intro: string, model: Model, actions: Action[], version: number): string =>
  `${typescript(intro, model)}
/** Version of the action list, which the app names in its first message. */
export const CATALOGUE_VERSION = ${version};

/** The parameters of every action, by its id. */
export interface ActionParameters {
${actions.map((a) => `  ${JSON.stringify(a.id)}: ${pascal(a.id)}Parameters;`).join("\n")}
}

export type ActionId = keyof ActionParameters;

export const ACTION_IDS = [
${actions.map((a) => `  ${JSON.stringify(a.id)},`).join("\n")}
] as const satisfies readonly ActionId[];
`;
