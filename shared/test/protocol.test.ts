import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { ACTION_IDS } from "../generated/typescript/actions.ts";
import { APP_TO_SERVER_SAMPLES, SERVER_TO_APP_SAMPLES } from "../generated/typescript/samples.ts";
import { generated } from "../tools/generate.ts";

const SHARED = join(import.meta.dirname, "..");
const read = (path: string): unknown => JSON.parse(readFileSync(join(SHARED, path), "utf8"));
const samples = (folder: string): [string, unknown][] =>
  readdirSync(join(SHARED, "protocol/samples", folder)).map((file) => [file.replace(".json", ""), read(`protocol/samples/${folder}/${file}`)]);

const ajv = new Ajv({ strict: true, allowUnionTypes: true, allErrors: false });
addFormats.default(ajv);
ajv.addSchema(read("protocol/common.json") as object);
const fromApps = ajv.compile(read("protocol/app-to-server.json") as object);
const fromServer = ajv.compile(read("protocol/server-to-app.json") as object);

/** The messages that a schema describes. */
const types = (file: string): string[] =>
  (read(`protocol/${file}`) as { oneOf: { $ref: string }[] }).oneOf.map(({ $ref }) => {
    const [from, name] = $ref.split("#/definitions/") as [string, string];
    const { definitions } = read(`protocol/${from || file}`) as { definitions: Record<string, { properties: { type: { const: string } } }> };
    return definitions[name]!.properties.type.const;
  });

for (const [folder, file, validate] of [["app-to-server", "app-to-server.json", fromApps], ["server-to-app", "server-to-app.json", fromServer]] as [string, string, ValidateFunction][]) {
  test(`${folder}: every message has a sample, and every sample is a message`, () => {
    assert.deepEqual(samples(folder).map(([name]) => name).sort(), types(file).sort());
    for (const [name, message] of samples(folder)) assert.ok(validate(message), `${name}: ${ajv.errorsText(validate.errors)}`);
  });
}

test("the server refuses what is not a message", () => {
  for (const [name, message] of samples("refused")) assert.equal(fromApps(message), false, name);
});

test("the typed samples are the samples", () => {
  assert.deepEqual(APP_TO_SERVER_SAMPLES, samples("app-to-server").sort(([a], [b]) => (a < b ? -1 : 1)).map(([, m]) => m));
  assert.deepEqual(SERVER_TO_APP_SAMPLES, samples("server-to-app").sort(([a], [b]) => (a < b ? -1 : 1)).map(([, m]) => m));
});

test("the generated files are up to date", () => {
  for (const [path, text] of generated()) assert.equal(readFileSync(join(SHARED, path), "utf8"), text, `${path}: run "npm run generate"`);
});

test("every action has an id of its own", () => assert.equal(new Set(ACTION_IDS).size, 40));
