/**
 * Reads the JSON Schemas of shared/protocol and shared/actions into a small model, from which the types of all three
 * languages are written. Only a small part of JSON Schema is allowed, so that every definition means the same in each of
 * them. Anything else stops the run with a message that names the place.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

export type Type =
  | { kind: "string" | "integer" | "number" | "boolean" | "anything" }
  | { kind: "const"; value: string }
  | { kind: "list"; of: Type }
  | { kind: "map"; of: Type }
  | { kind: "name"; name: string };

export interface Field {
  name: string;
  type: Type;
  required: boolean;
  nullable: boolean;
  doc: string;
}

export type Definition =
  | { kind: "record"; name: string; doc: string; fields: Field[] }
  | { kind: "choice"; name: string; doc: string; values: string[] }
  | { kind: "alias"; name: string; doc: string; type: Type }
  | { kind: "union"; name: string; doc: string; tag: string; members: { value: string; record: string }[] };

export interface Model {
  definitions: Definition[];
}

interface Schema {
  $ref?: string;
  type?: string | string[];
  title?: string;
  description?: string;
  const?: string;
  enum?: string[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  oneOf?: Schema[];
  definitions?: Record<string, Schema>;
}

/** Everything a definition may say. Limits such as maxLength are checked by the schema itself and do not change a type. */
const KNOWN = new Set(["$schema", "$id", "$ref", "type", "title", "description", "const", "enum", "properties", "required", "additionalProperties",
  "items", "oneOf", "definitions", "minLength", "maxLength", "pattern", "format", "minimum", "maximum", "maxItems", "minItems"]);

export const pascal = (name: string): string => name.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");

export const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

/** The definitions of one or more files that belong together. */
class Reader {
  readonly definitions = new Map<string, Definition>();

  add(definition: Definition): void {
    const before = this.definitions.get(definition.name);
    if (before && JSON.stringify(before) !== JSON.stringify(definition)) throw new Error(`${definition.name} is defined twice, and differently`);
    this.definitions.set(definition.name, definition);
  }

  /** The type of a schema. Records and choices that have no name of their own get one from where they stand. */
  type(schema: Schema, name: string, where: string): Type {
    for (const key of Object.keys(schema)) if (!KNOWN.has(key)) throw new Error(`${where}: "${key}" is not supported by the generator`);
    if (schema.$ref) {
      const target = schema.$ref.split("#/definitions/")[1];
      if (!target) throw new Error(`${where}: a $ref has to point to a definition, not to ${schema.$ref}`);
      return { kind: "name", name: pascal(target) };
    }
    if (schema.const !== undefined) return { kind: "const", value: schema.const };
    if (schema.enum) {
      this.add({ kind: "choice", name, doc: schema.description ?? "", values: schema.enum });
      return { kind: "name", name };
    }
    const type = Array.isArray(schema.type) ? schema.type.filter((t) => t !== "null") : [schema.type];
    if (type.length !== 1) throw new Error(`${where}: only one type, and perhaps "null", is supported`);
    switch (type[0]) {
      case "string": case "integer": case "number": case "boolean": return { kind: type[0] };
      case "array": {
        if (!schema.items) throw new Error(`${where}: a list needs "items"`);
        return { kind: "list", of: this.type(schema.items, name.replace(/s$/, ""), `${where}[]`) };
      }
      case "object": {
        if (schema.properties) {
          this.record(schema, name, where);
          return { kind: "name", name };
        }
        const more = schema.additionalProperties;
        if (typeof more === "object") return { kind: "map", of: this.type(more, `${name}Value`, `${where}{}`) };
        if (more === true) return { kind: "map", of: { kind: "anything" } };
        throw new Error(`${where}: an object needs "properties", or "additionalProperties" for a free one`);
      }
      default: throw new Error(`${where}: the type ${String(schema.type)} is not supported`);
    }
  }

  record(schema: Schema, name: string, where: string): void {
    const fields = Object.entries(schema.properties ?? {}).map(([key, property]): Field => ({
      name: key, type: this.type(property, name.replace(/Message$/, "") + pascal(key), `${where}.${key}`), required: schema.required?.includes(key) ?? false,
      nullable: Array.isArray(property.type) && property.type.includes("null"), doc: property.description ?? "",
    }));
    for (const key of schema.required ?? []) if (!fields.some((f) => f.name === key)) throw new Error(`${where}: "${key}" is required but not described`);
    this.add({ kind: "record", name, doc: schema.description ?? "", fields });
  }

  file(path: string): void {
    const schema = readJson(path) as Schema;
    const file = basename(path);
    const unions: [name: string, doc: string, members: Schema[]][] = [];
    for (const [key, definition] of Object.entries(schema.definitions ?? {})) {
      const name = pascal(key);
      const where = `${file}#${key}`;
      if (definition.properties) this.record(definition, name, where);
      else if (definition.oneOf) unions.push([name, definition.description ?? "", definition.oneOf]);
      else if (definition.enum) this.add({ kind: "choice", name, doc: definition.description ?? "", values: definition.enum });
      else this.add({ kind: "alias", name, doc: definition.description ?? "", type: this.type(definition, name, where) });
    }
    if (schema.oneOf) unions.push([pascal(file.replace(/\.json$/, "")), schema.title ?? "", schema.oneOf]);
    for (const [name, doc, list] of unions) {
      const members = list.map((m) => {
        const type = this.type(m, "", file);
        if (type.kind !== "name") throw new Error(`${file}: "oneOf" may only list definitions`);
        return { value: this.tagOf(type.name), record: type.name };
      });
      this.add({ kind: "union", name, doc, tag: "type", members });
    }
  }

  tagOf(record: string): string {
    const definition = this.definitions.get(record);
    const tag = definition?.kind === "record" ? definition.fields.find((f) => f.name === "type")?.type : undefined;
    if (tag?.kind !== "const") throw new Error(`${record} needs a fixed "type"`);
    return tag.value;
  }

  /** Every name that is used has to be defined somewhere. */
  check(): Model {
    const used = (type: Type): string[] => (type.kind === "name" ? [type.name] : type.kind === "list" || type.kind === "map" ? used(type.of) : []);
    for (const d of this.definitions.values()) {
      const names = d.kind === "record" ? d.fields.flatMap((f) => used(f.type)) : d.kind === "alias" ? used(d.type) : [];
      for (const name of names) if (!this.definitions.has(name)) throw new Error(`${d.name} uses ${name}, which is not defined`);
    }
    return { definitions: [...this.definitions.values()] };
  }
}

export const readProtocol = (folder: string): Model => {
  const reader = new Reader();
  for (const file of ["common.json", "app-to-server.json", "server-to-app.json", "http.json"]) reader.file(join(folder, file));
  return reader.check();
};

export interface Action {
  id: string;
  kind: "action" | "helper";
  tier: string;
  runs_on: string;
  summary: string;
  parameters: Schema;
}

/** The parameters of every action, as one record each. */
export const readActions = (path: string): { actions: Action[]; version: number; model: Model } => {
  const { version, actions } = readJson(path) as { version: number; actions: Action[] };
  const reader = new Reader();
  for (const action of actions) reader.record({ ...action.parameters, properties: action.parameters.properties ?? {}, description: action.summary }, `${pascal(action.id)}Parameters`, action.id);
  return { actions, version, model: reader.check() };
};
