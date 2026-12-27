import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const linesOf = (name: string): string[] => readFileSync(new URL(`../${name}`, import.meta.url), "utf8").split("\n");

test("everything that the image copies is let into its build", () => {
  const allowed = linesOf("Dockerfile.dockerignore").flatMap((line) => (line.startsWith("!") ? line.slice(1) : []));
  const copied = linesOf("Dockerfile").filter((line) => line.startsWith("COPY ") && !line.includes("--from=")).flatMap((line) => line.split(" ").slice(1, -1));
  assert.ok(copied.length > 5);
  assert.deepEqual(copied.filter((path) => !allowed.some((one) => path === one || path.startsWith(`${one}/`))), []);
});
