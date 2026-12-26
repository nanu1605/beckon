import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer, text } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { lock, namesFor, open, signPut, store } from "../src/backup/backup.ts";

interface Put { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer }
const puts: Put[] = [];
let answer: { status: number; body: string } = { status: 200, body: "" };
const server = createServer((request, response) => {
  void buffer(request).then((body) => {
    puts.push({ method: request.method!, url: request.url!, headers: request.headers, body });
    response.statusCode = answer.status;
    response.end(answer.body);
  });
});
let endpoint: URL;
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});
after(() => server.close());

const storage = () => ({ endpoint, bucket: "copies", keyId: "the-key", secret: "the-secret" });
const run = async (args: string[], input: Uint8Array, env: Record<string, string> = {}): Promise<{ status: number | null; out: Buffer; err: string }> => {
  const child = spawn(process.execPath, ["src/backup/main.ts", ...args], { cwd: new URL("..", import.meta.url), env: { PATH: process.env["PATH"], ...env } });
  child.stdin.end(input);
  const [out, err, status] = await Promise.all([buffer(child.stdout), text(child.stderr), new Promise<number | null>((resolve) => child.on("close", resolve))]);
  return { status, out, err };
};

test("a locked copy can be opened with the secret key only, also with the usual program", async () => {
  const copy = Buffer.from("the whole database ".repeat(10_000));
  const [secret, other] = [await generateX25519Identity(), await generateX25519Identity()];
  const locked = await lock(copy, await identityToRecipient(secret));
  assert.ok(!Buffer.from(locked).includes("database"));
  assert.deepEqual(Buffer.from(await open(locked, secret)), copy);
  await assert.rejects(open(locked, other));
  const damaged = locked.slice();
  damaged[damaged.length - 5]! ^= 1;
  await assert.rejects(open(damaged, secret), "a copy that was changed is not opened");

  // The program that the owner could use without Beckon. Not every machine has it.
  const age = spawnSync("age", ["--decrypt", "--identity", "/dev/stdin"], { input: "" });
  if (age.error) return;
  const { stdout, status } = spawnSync("bash", ["-c", 'age --decrypt --identity <(printf "%s" "$KEY")'], { input: locked, env: { ...process.env, KEY: secret }, maxBuffer: 1 << 24 });
  assert.equal(status, 0);
  assert.deepEqual(stdout, copy);
});

test("the signature is the one that curl makes", async () => {
  const data = Buffer.from("a copy");
  for (const host of ["s3.eu-central-003.backblazeb2.com", "account.r2.cloudflarestorage.com"]) {
    const region = host.startsWith("s3.") ? "eu-central-003" : "auto";
    const given = { ...storage(), endpoint: new URL(`https://${host}`) };
    const md5 = createHash("md5").update(data).digest("base64");
    const curl = spawn("curl", [
      "--silent", "--request", "PUT", "--data-binary", "@-", "--user", `${given.keyId}:${given.secret}`, "--aws-sigv4", `aws:amz:${region}:s3`,
      "--header", `x-amz-content-sha256: ${createHash("sha256").update(data).digest("hex")}`, "--header", `content-md5: ${md5}`, "--header", "content-type:", "--header", `host: ${host}`,
      `${endpoint.origin}/copies/daily/a.age`,
    ], { stdio: ["pipe", "ignore", "inherit"] });
    curl.stdin.end(data);
    assert.equal(await new Promise((resolve) => curl.on("close", resolve)), 0);
    const { headers } = puts.at(-1)!;
    const at = String(headers["x-amz-date"]).replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z");
    const mine = signPut(given, "daily/a.age", data, new Date(at)).headers["authorization"]!;
    const part = (text: string, name: string) => new RegExp(`${name}=([^,]+)`).exec(text)![1];
    for (const name of ["Credential", "SignedHeaders", "Signature"]) assert.equal(part(mine, name), part(String(headers["authorization"]), name), `${host} ${name}`);
  }
});

test("a copy is kept every day, and on Sundays once more for longer", () => {
  assert.deepEqual(namesFor(new Date("2026-12-26T21:00:07Z")), ["daily/beckon-2026-12-26T2100Z.dump.age"]);
  assert.deepEqual(namesFor(new Date("2026-12-27T21:00:07Z")), ["daily/beckon-2026-12-27T2100Z.dump.age", "weekly/beckon-2026-12-27T2100Z.dump.age"]);
});

test("a refusal of the storage is an error with its reason, and nothing else from the answer", async () => {
  answer = { status: 403, body: "<Error><Code>AccessDenied</Code><Message>key the-key</Message></Error>" };
  await assert.rejects(store(storage(), "daily/a.age", Buffer.from("x")), { message: "the storage refused the copy: 403 AccessDenied" });
  answer = { status: 200, body: "" };
});

test("from the copy to the storage and back, as at night", async () => {
  const keys = await run(["new-key"], Buffer.alloc(0));
  const [publicKey, secretKey] = keys.out.toString().trim().split("\n") as [string, string];
  assert.match(publicKey, /^age1[a-z0-9]{58}$/);
  assert.match(secretKey, /^AGE-SECRET-KEY-1[A-Z0-9]{58}$/);
  const settings = { BACKUP_ENDPOINT: endpoint.origin, BACKUP_BUCKET: "copies", BACKUP_KEY_ID: "the-key", BACKUP_SECRET: "the-secret", BACKUP_PUBLIC_KEY: publicKey, BACKUP_PING_URL: `${endpoint.origin}/ping` };

  puts.length = 0;
  const saved = await run(["save"], Buffer.from("tonight's copy"), settings);
  assert.deepEqual([saved.status, saved.err], [0, ""]);
  const [first, ping] = [puts[0]!, puts.at(-1)!];
  assert.match(first.url, /^\/copies\/daily\/beckon-[\dT-]+Z\.dump\.age$/);
  assert.equal(first.headers["content-md5"], createHash("md5").update(first.body).digest("base64"));
  assert.deepEqual([ping.method, ping.url], ["POST", "/ping"], "the watcher hears of it last");
  const opened = await run(["open"], first.body, { BACKUP_SECRET_KEY: secretKey });
  assert.equal(opened.out.toString(), "tonight's copy");

  // Whatever goes wrong, the watcher hears nothing, and so the owner gets an email.
  puts.length = 0;
  const empty = await run(["save"], Buffer.alloc(0), settings);
  assert.deepEqual([empty.status, puts.length], [1, 0]);
  answer = { status: 500, body: "" };
  const refused = await run(["save"], Buffer.from("x"), settings);
  assert.equal(refused.status, 1);
  assert.ok(!puts.some((put) => put.url === "/ping"));
  assert.ok(!refused.err.includes("the-secret"));
  answer = { status: 200, body: "" };
  const { BACKUP_BUCKET: _, ...incomplete } = settings;
  assert.match((await run(["save"], Buffer.from("x"), incomplete)).err, /BACKUP_BUCKET is missing/);
});
