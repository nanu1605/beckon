import { readFileSync } from "node:fs";
import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import type { AppToServer } from "../../../shared/generated/typescript/protocol.ts";

const read = (file: string): { $id: string } => JSON.parse(readFileSync(new URL(`../../../shared/protocol/${file}`, import.meta.url), "utf8")) as { $id: string };

export const schemas = ["common.json", "app-to-server.json", "server-to-app.json", "http.json"].map(read);

const create = (coerceTypes: boolean): Ajv => {
  const ajv = new Ajv({ strict: true, allowUnionTypes: true, removeAdditional: false, useDefaults: false, coerceTypes });
  addFormats.default(ajv);
  for (const schema of schemas) ajv.addSchema(schema);
  return ajv;
};

/** For bodies and messages: what is not described is refused, and nothing is changed to make it fit. */
export const strict = create(false);
/** For addresses, where every value arrives as text. */
export const lenient = create(true);

export const isAppMessage = strict.getSchema("app-to-server.json") as ValidateFunction<AppToServer>;

/** The schema of a body in shared/protocol/http.json. */
export const body = (name: string): { $ref: string } => ({ $ref: `http.json#/definitions/${name}` });
