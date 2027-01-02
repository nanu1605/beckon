import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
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
  /** The text of a page and of everything that it is made of. What only draws or counts asks for nothing. */
  const textOf = (file: URL, known = new Set<string>()): string => {
    if (known.has(file.href)) return "";
    known.add(file.href);
    const text = readFileSync(file, "utf8");
    return [text, ...[...text.matchAll(/from "(\.[^"]+\.tsx?)"/g)].map(([, name]) => new URL(name!, file)).filter(({ pathname }) => !pathname.endsWith("/bridge.ts") && pathname.includes("/desktop/src/")).map((one) => textOf(one, known))].join("\n");
  };
  for (const window of ["orb", "nudge", "card", "chip", "quick-bar", "main"]) {
    const page = textOf(new URL(`../src/windows/${window}.tsx`, import.meta.url));
    const used = [...commands].filter(([name]) => new RegExp(`\\b${name}\\(`).test(page) || new RegExp(`[(,] ?${name}[,)]`).test(page)).map(([, command]) => `allow-${command.replaceAll("_", "-")}`);
    const allowed = (json(`../src-tauri/capabilities/${window}.json`).permissions as string[]).filter((permission) => !permission.startsWith("core:"));
    assert.deepEqual(allowed.toSorted(), ["allow-watch", ...used].toSorted(), window);
  }
});

test("no text spells out the name of the product, so that it can be changed in one place (5.4)", () => {
  const { short_name } = json("../../shared/app-identity.json");
  const root = new URL("../../", import.meta.url);
  const files = globSync(["desktop/{core,src-tauri}/src/**/*.rs", "desktop/src/**/*.{ts,tsx}", "desktop/scripts/*.ts", "server/src/**/*.ts"], { cwd: root });
  assert.ok(files.length > 40);
  const spelled = files.flatMap((file) => readFileSync(new URL(file, root), "utf8").split("\n").flatMap((line, i) => {
    // Comments may name it.
    const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, "").replace(/\s\/\/ .*$/, "").replace(/\/\*\*? .*? \*\//, "");
    return new RegExp(`\\b${short_name}\\b`).test(code) ? [`${file}:${i + 1}`] : [];
  }));
  assert.deepEqual(spelled, []);
});
