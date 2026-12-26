import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { SignJWT } from "jose";
import type { SignedIn, Tokens } from "../../shared/generated/typescript/protocol.ts";
import { call, connect, pc, signedIn, startServer, type TestServer, TOKEN_KEY } from "./helpers/server.ts";

let server: TestServer;
before(async () => { server = await startServer(); });
after(() => server.stop());

const refresh = (refresh_token: string) => call<Tokens & { error?: { code: string } }>(server, "POST", "/v1/auth/refresh", { refresh_token });
const me = async (access: string): Promise<number> => (await call(server, "GET", "/v1/me", undefined, access)).status;
const hash = (token: string): Buffer => createHash("sha256").update(token).digest();
let number = 0;
const account = (): Promise<SignedIn> => signedIn(server, `session-${(number += 1)}@example.com`, pc());

test("a refresh gives a new pair, and the old refresh token is spent", async () => {
  const { tokens } = await account();
  assert.equal(tokens.expires_in_seconds, 900);
  const next = await refresh(tokens.refresh_token);
  assert.equal(next.status, 200);
  assert.notEqual(next.body.refresh_token, tokens.refresh_token);
  assert.equal(await me(next.body.access_token), 200);
  assert.equal((await refresh(next.body.refresh_token)).status, 200);
});

test("if the answer got lost, the old token works once more for ten minutes", async () => {
  const { tokens } = await account();
  const lost = await refresh(tokens.refresh_token);
  const again = await refresh(tokens.refresh_token);
  assert.equal(again.status, 200);
  assert.equal((await refresh(again.body.refresh_token)).status, 200);
  assert.equal(lost.status, 200);
});

test("two refreshes at the same moment both get an answer", async () => {
  const { tokens } = await account();
  const both = await Promise.all([refresh(tokens.refresh_token), refresh(tokens.refresh_token)]);
  assert.deepEqual(both.map((answer) => answer.status), [200, 200]);
});

test("a stolen token gives itself away, and the device is signed out", async () => {
  const thief = await account();
  const line = await connect(server, thief);
  const second = await refresh(thief.tokens.refresh_token);
  const third = await refresh(second.body.refresh_token);
  assert.equal(await me(third.body.access_token), 200);

  const stolen = await refresh(thief.tokens.refresh_token);
  assert.deepEqual([stolen.status, stolen.body.error?.code], [401, "sign_in_again"]);
  assert.equal(await line.closed, 4401);
  assert.equal(await me(third.body.access_token), 401);
  assert.equal((await refresh(third.body.refresh_token)).status, 401);
  const { rows } = await server.database.query("SELECT event FROM audit_log WHERE device_id = $1 ORDER BY id", [thief.device_id]);
  assert.deepEqual(rows.map((row: { event: string }) => row.event), ["new_device", "token_reused"]);
});

test("the token that took the place of a lost one cannot come back later", async () => {
  const { tokens } = await account();
  const lost = await refresh(tokens.refresh_token);
  await refresh(tokens.refresh_token);
  assert.equal((await refresh(lost.body.refresh_token)).status, 401);
});

test("after ten minutes, showing a spent token is a theft", async () => {
  // The app waits up to half a minute between two tries, and the network can be gone for longer than that.
  const lucky = await account();
  await refresh(lucky.tokens.refresh_token);
  await server.database.query("UPDATE refresh_tokens SET used_at = used_at - interval '9 minutes' WHERE hash = $1", [hash(lucky.tokens.refresh_token)]);
  assert.equal((await refresh(lucky.tokens.refresh_token)).status, 200);

  const { tokens } = await account();
  await refresh(tokens.refresh_token);
  await server.database.query("UPDATE refresh_tokens SET used_at = used_at - interval '11 minutes' WHERE hash = $1", [hash(tokens.refresh_token)]);
  assert.equal((await refresh(tokens.refresh_token)).status, 401);
});

test("signing in again ends the session before, and an old token does no harm to the new one", async () => {
  const device = pc();
  const first = await signedIn(server, "twice@example.com", device);
  const second = await signedIn(server, "twice@example.com", device);
  assert.equal(await me(first.tokens.access_token), 401);
  assert.equal((await refresh(first.tokens.refresh_token)).status, 401);
  assert.equal(await me(second.tokens.access_token), 200);
});

test("a refresh token is good for 60 days, and unknown ones are refused", async () => {
  const { tokens } = await account();
  const { rows } = await server.database.query<{ days: number }>("SELECT extract(epoch FROM expires_at - now()) / 86400 AS days FROM refresh_tokens WHERE hash = $1", [hash(tokens.refresh_token)]);
  assert.ok(Math.abs(Number(rows[0]!.days) - 60) < 0.01);
  await server.database.query("UPDATE refresh_tokens SET expires_at = now() WHERE hash = $1", [hash(tokens.refresh_token)]);
  assert.equal((await refresh(tokens.refresh_token)).status, 401);
  assert.equal((await refresh(randomBytes(32).toString("base64url"))).status, 401);
});

test("tokens lie in the database only as hashes", async () => {
  const { tokens } = await account();
  const { rows } = await server.database.query("SELECT * FROM refresh_tokens");
  assert.ok(!JSON.stringify(rows).includes(tokens.refresh_token));
});

test("a forged or old access token opens nothing", async () => {
  const { tokens, user, device_id } = await account();
  const key = createHmac("sha256", TOKEN_KEY).update("access tokens").digest();
  const { sid } = JSON.parse(Buffer.from(tokens.access_token.split(".")[1]!, "base64url").toString()) as { sid: string };
  const make = (change: { key?: Buffer; alg?: string; typ?: string; age?: number; sid?: string; did?: string; sub?: string } = {}) => {
    const now = Math.floor(Date.now() / 1000) - (change.age ?? 0);
    return new SignJWT({ did: change.did ?? device_id, sid: change.sid ?? sid }).setProtectedHeader({ alg: change.alg ?? "HS256", typ: change.typ ?? "at+jwt" }).setIssuer("beckon").setSubject(change.sub ?? user.id).setIssuedAt(now).setExpirationTime(now + 900).sign(change.key ?? key);
  };
  assert.equal(await me(await make()), 200, "the forgery kit itself works");
  assert.equal(await me(await make({ key: randomBytes(32) })), 401);
  assert.equal(await me(await make({ alg: "HS512" })), 401);
  assert.equal(await me(await make({ typ: "JWT" })), 401);
  assert.equal(await me(await make({ age: 1000 })), 401);
  assert.equal(await me(await make({ sub: (await account()).user.id })), 401);
  assert.equal(await me(await make({ sid: (await account()).device_id })), 401);
  const [, payload] = tokens.access_token.split(".");
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "at+jwt" })).toString("base64url");
  assert.equal(await me(`${none}.${payload}.`), 401);
  assert.equal(await me(`${none}.${payload}.x`), 401);
  assert.equal(await me(""), 401);
});

test("a deleted account is out at once", async () => {
  const { tokens, user } = await account();
  await server.database.query("UPDATE users SET deleted_at = now() WHERE id = $1", [user.id]);
  assert.equal(await me(tokens.access_token), 401);
});
