/**
 * Writes the types of the messages and actions for TypeScript, Rust and Dart into shared/generated.
 *
 *   node tools/generate.ts           writes the files
 *   node tools/generate.ts --check   changes nothing, and fails if a file is not up to date
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dart } from "./dart.ts";
import { readActions, readJson, readProtocol } from "./model.ts";
import { rust, rustActions } from "./rust.ts";
import { typescript, typescriptActions } from "./typescript.ts";

const SHARED = join(dirname(fileURLToPath(import.meta.url)), "..");
const FROM_PROTOCOL = "Generated from shared/protocol by \"npm run generate\" in shared/. Do not edit.";
const FROM_ACTIONS = "Generated from shared/actions by \"npm run generate\" in shared/. Do not edit.";

/** The sample messages as TypeScript, so that the type checker reads them too. */
const typedSamples = (): string => {
  const list = (folder: string, type: string): string => {
    const files = readdirSync(join(SHARED, "protocol", "samples", folder)).sort();
    return files.map((f) => `  ${JSON.stringify(readJson(join(SHARED, "protocol", "samples", folder, f)))} satisfies ${type},\n`).join("");
  };
  return `// Generated from shared/protocol/samples by "npm run generate" in shared/. Do not edit.

import type { AppToServer, ServerToApp } from "./protocol.ts";

export const APP_TO_SERVER_SAMPLES: AppToServer[] = [\n${list("app-to-server", "AppToServer")}];

export const SERVER_TO_APP_SAMPLES: ServerToApp[] = [\n${list("server-to-app", "ServerToApp")}];
`;
};

export const generated = (): Map<string, string> => {
  const model = readProtocol(join(SHARED, "protocol"));
  const { actions, version, model: actionModel } = readActions(join(SHARED, "actions", "catalogue.json"));
  const { version: protocol } = readJson(join(SHARED, "protocol", "version.json")) as { version: number };
  const versionDoc = "Version of the protocol. It goes up when an older app would misunderstand a message.";
  return new Map([
    ["generated/typescript/protocol.ts", `${typescript(FROM_PROTOCOL, model)}\n/** ${versionDoc} */\nexport const PROTOCOL_VERSION = ${protocol};\n`],
    ["generated/typescript/samples.ts", typedSamples()],
    ["generated/typescript/actions.ts", typescriptActions(FROM_ACTIONS, actionModel, actions, version)],
    ["generated/rust/src/protocol.rs", `${rust(FROM_PROTOCOL, model)}\n/// ${versionDoc}\npub const PROTOCOL_VERSION: i64 = ${protocol};\n`],
    ["generated/rust/src/actions.rs", rustActions(FROM_ACTIONS, actionModel, actions, version)],
    ["generated/dart/lib/beckon_protocol.dart", `${dart(FROM_PROTOCOL, model, actions, version)}\n/// ${versionDoc}\nconst int protocolVersion = ${protocol};\n`],
  ]);
};

const main = (): void => {
  const check = process.argv.includes("--check");
  let old = 0;
  for (const [path, text] of generated()) {
    const file = join(SHARED, path);
    if (check) {
      let now = "";
      try { now = readFileSync(file, "utf8"); } catch { /* The file is missing, so it is not up to date. */ }
      if (now !== text) { old += 1; console.error(`Not up to date: ${relative(process.cwd(), file)}`); }
    } else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }
  if (old) { console.error("Run \"npm run generate\" in shared/ and commit the result."); process.exitCode = 1; }
  else console.log(check ? "The generated files are up to date." : "Written.");
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
