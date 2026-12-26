import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

test("the installer has the names of shared/app-identity.json (spec 5.4)", () => {
  const identity = json("../../shared/app-identity.json");
  const { productName, identifier, bundle } = json("../src-tauri/tauri.conf.json");
  assert.deepEqual(
    { productName, identifier, publisher: bundle.publisher, description: bundle.shortDescription },
    { productName: identity.short_name, identifier: identity.app_id, publisher: identity.company_name, description: identity.product_name },
  );
});

test("each window may only ask for what its page uses (17.5)", () => {
  const bridge = readFileSync(new URL("../src/bridge.ts", import.meta.url), "utf8");
  const commands = new Map([...bridge.matchAll(/export const (\w+) = .*?invoke\("(\w+)"/g)].map((match) => [match[1]!, match[2]!]));
  for (const window of ["orb", "nudge", "quick-bar", "main"]) {
    const page = readFileSync(new URL(`../src/windows/${window}.tsx`, import.meta.url), "utf8");
    const used = [...commands].filter(([name]) => new RegExp(`\\b${name}\\(`).test(page) || new RegExp(`\\(${name}\\)`).test(page)).map(([, command]) => `allow-${command.replaceAll("_", "-")}`);
    const allowed = (json(`../src-tauri/capabilities/${window}.json`).permissions as string[]).filter((permission) => !permission.startsWith("core:"));
    assert.deepEqual(allowed.toSorted(), ["allow-watch", ...used].toSorted(), window);
  }
});
