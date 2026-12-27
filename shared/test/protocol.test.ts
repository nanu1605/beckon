import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Ajv, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { ACTION_IDS } from "../generated/typescript/actions.ts";
import { APP_TO_SERVER_SAMPLES, SERVER_TO_APP_SAMPLES } from "../generated/typescript/samples.ts";
import { packSound, readSound, type SoundFrame } from "../generated/typescript/sound.ts";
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

test("a server that has been set back to an older version can still be understood", () => {
  for (const [name, message] of samples("older-server")) assert.ok(fromServer(message), `${name}: ${ajv.errorsText(fromServer.errors)}`);
});

test("the server refuses what is not a message", () => {
  for (const [name, message] of samples("refused")) assert.equal(fromApps(message), false, name);
});

test("the typed samples are the samples", () => {
  assert.deepEqual(APP_TO_SERVER_SAMPLES, samples("app-to-server").sort(([a], [b]) => (a < b ? -1 : 1)).map(([, m]) => m));
  assert.deepEqual(SERVER_TO_APP_SAMPLES, samples("server-to-app").sort(([a], [b]) => (a < b ? -1 : 1)).map(([, m]) => m));
});

test("a piece of sound survives the way there and back, and says where it belongs", () => {
  for (const [name, sample] of samples("sound") as [string, SoundFrame & { bytes: string; sound: string }][]) {
    const { bytes: hex, sound, quiet, first_words, ...rest } = sample as unknown as { bytes: string; sound: string; quiet: boolean; first_words: boolean } & Omit<SoundFrame, "sound">;
    const bytes = new Uint8Array(Buffer.from(hex.replaceAll(" ", ""), "hex"));
    const frame: SoundFrame = { ...rest, ...(quiet ? { quiet } : {}), ...(first_words ? { first_words } : {}), sound: new Uint8Array(Buffer.from(sound, "hex")) };
    assert.deepEqual(packSound(frame), bytes, name);
    const read = readSound(bytes)!;
    assert.deepEqual({ ...read, sound: new Uint8Array(read.sound) }, frame, name);
    // Part of a larger piece of memory, as a WebSocket hands it over.
    assert.equal(readSound(new Uint8Array([9, ...bytes, 9]).subarray(1, bytes.length + 1))?.number, frame.number);
    assert.equal(readSound(bytes.subarray(0, 28)), undefined, "a head without any sound");
    assert.equal(readSound(new Uint8Array([2, ...bytes.subarray(1)])), undefined, "a newer layout");
    assert.equal(readSound(new Uint8Array([1, 9, ...bytes.subarray(2)])), undefined, "an unknown codec");
  }
  assert.throws(() => packSound({ session_id: "conv-0001", turn: 1, number: 0, codec: "pcm16", sound: new Uint8Array(2) }), /UUID/);
});

test("the generated files are up to date", () => {
  for (const [path, text] of generated()) assert.equal(readFileSync(join(SHARED, path), "utf8"), text, `${path}: run "npm run generate"`);
});

test("every action has an id of its own", () => assert.equal(new Set(ACTION_IDS).size, 40));
