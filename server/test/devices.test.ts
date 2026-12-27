import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Devices, SignedIn, SignInResult } from "../../shared/generated/typescript/protocol.ts";
import { type Answer, call, connect, Line, pc, phone, signedIn, signInByMail, startServer, type TestServer } from "./helpers/server.ts";

let server: TestServer;
before(async () => { server = await startServer(); });
after(() => server.stop());

const taken = (answer: Answer<SignInResult>) => { assert.ok(answer.body.type === "device_taken", JSON.stringify(answer.body)); return answer.body; };
const move = (ticket: string) => call<SignInResult & { error?: { code: string } }>(server, "POST", "/v1/devices", { ticket });
const token = (account: SignedIn): string => account.tokens.access_token;
const newDeviceMails = (email: string) => server.mails.filter((mail) => mail.to === email && mail.subject.includes("new"));

test("an account has one PC and one phone", async () => {
  const email = "pair@example.com";
  const first = await signedIn(server, email, pc("OFFICE-PC"));
  await signedIn(server, email, phone("Pixel"));
  const { body } = await call<Devices>(server, "GET", "/v1/devices", undefined, token(first));
  assert.deepEqual(body.devices.map((d) => [d.kind, d.name, d.this_device]), [["pc", "OFFICE-PC", true], ["phone", "Pixel", false]]);
});

test("a second PC is asked about, and moving signs the first one out at once", async () => {
  const email = "mover@example.com";
  const office = await signedIn(server, email, pc("OFFICE-PC"));
  const line = await connect(server, office);

  const asked = taken(await signInByMail(server, email, pc("HOME-PC")));
  assert.deepEqual([asked.other_device, asked.moves_left], ["OFFICE-PC", 3]);
  assert.equal((await call(server, "GET", "/v1/me", undefined, token(office))).status, 200, "nothing happens before the answer");

  const { status, body: home } = await move(asked.ticket);
  assert.equal(status, 200);
  assert.ok(home.type === "signed_in");
  assert.equal(await line.closed, 4401);
  assert.equal((await call(server, "GET", "/v1/me", undefined, token(office))).status, 401);
  assert.equal((await call(server, "POST", "/v1/auth/refresh", { refresh_token: office.tokens.refresh_token })).status, 401);
  assert.equal((await call(server, "GET", "/v1/me", undefined, home.tokens.access_token)).status, 200);

  assert.equal((await move(asked.ticket)).status, 401, "the ticket works once");
});

test("the user hears of a new device by email, but not of the first one or of the same one again", async () => {
  const email = "told@example.com";
  const office = pc("OFFICE-PC");
  await signedIn(server, email, office);
  await signedIn(server, email, office);
  assert.equal(newDeviceMails(email).length, 0);
  await signedIn(server, email, phone("Pixel 9"));
  assert.equal(newDeviceMails(email).length, 1);
  assert.match(newDeviceMails(email)[0]!.text, /new phone: Pixel 9, on \d+ \w+ \d{4}/);
});

test("only three moves in 30 days", async () => {
  const email = "sharer@example.com";
  await signedIn(server, email, pc("PC-0"));
  for (const left of [3, 2, 1]) {
    const asked = taken(await signInByMail(server, email, pc(`PC-${4 - left}`)));
    assert.equal(asked.moves_left, left);
    assert.equal((await move(asked.ticket)).status, 200);
  }
  const fourth = taken(await signInByMail(server, email, pc("PC-4")));
  assert.equal(fourth.moves_left, 0);
  const refused = await move(fourth.ticket);
  assert.deepEqual([refused.status, refused.body.error?.code], [403, "no_moves_left"]);

  // Signing out first is no way around it.
  await server.database.query("UPDATE devices SET removed_at = now(), removed_because = 'signed_out' WHERE removed_at IS NULL AND user_id = (SELECT id FROM users WHERE email = $1)", [email]);
  const around = await signInByMail(server, email, pc("PC-5")) as unknown as Answer<{ error: { code: string } }>;
  assert.deepEqual([around.status, around.body.error.code], [403, "no_moves_left"]);

  await server.database.query("UPDATE devices SET created_at = created_at - interval '31 days' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [email]);
  assert.equal((await signInByMail(server, email, pc("PC-6"))).body.type, "signed_in");
});

test("the same PC is known again after signing out, and that is not a move", async () => {
  const email = "again@example.com";
  const office = pc("OFFICE-PC");
  const first = await signedIn(server, email, office);
  assert.equal((await call(server, "POST", "/v1/auth/signout", undefined, token(first))).status, 204);
  assert.equal((await call(server, "GET", "/v1/me", undefined, token(first))).status, 401);
  const second = await signedIn(server, email, { ...office, name: "RENAMED-PC" });
  assert.equal(second.device_id, first.device_id);
  const { body } = await call<Devices>(server, "GET", "/v1/devices", undefined, token(second));
  assert.deepEqual(body.devices.map((d) => d.name), ["RENAMED-PC"]);
});

test("another person on the same PC takes it over, and the first account is signed out there", async () => {
  const shared = pc("FAMILY-PC");
  const mother = await signedIn(server, "mother@example.com", shared);
  const son = await signedIn(server, "son@example.com", shared);
  assert.notEqual(son.device_id, mother.device_id);
  assert.equal((await call(server, "GET", "/v1/me", undefined, token(mother))).status, 401);
  assert.equal((await call(server, "GET", "/v1/me", undefined, token(son))).status, 200);
});

test("the first account is cut off there at once, also while the second one is still asked whether to move", async () => {
  const shared = pc("FAMILY-PC");
  const mother = await signedIn(server, "mother-2@example.com", shared);
  const line = await connect(server, mother);
  await signedIn(server, "son-2@example.com", pc("SON-PC"));
  taken(await signInByMail(server, "son-2@example.com", shared));
  assert.equal(await line.closed, 4401);
});

test("two moves at the same moment do not lock the account", async () => {
  const email = "twice@example.com";
  await signedIn(server, email, pc("OLD-PC"));
  const asked = [taken(await signInByMail(server, email, pc("ONE"))), taken(await signInByMail(server, email, pc("TWO")))];
  for (const { ticket } of asked) assert.equal((await move(ticket)).status, 200);
  // The database dates a device by the start of its request, so the one in use can be the older one.
  await server.database.query("UPDATE devices d SET created_at = d.created_at - interval '1 hour' FROM users u WHERE d.user_id = u.id AND u.email = $1 AND d.removed_at IS NULL", [email]);
  assert.equal(taken(await signInByMail(server, email, pc("THREE"))).other_device, "TWO");
});

test("a device can be removed from the other one, but never one of somebody else", async () => {
  const email = "owner@example.com";
  const office = await signedIn(server, email, pc());
  const mobile = await signedIn(server, email, phone());
  const stranger = await signedIn(server, "stranger@example.com", pc());
  const line = await connect(server, office);

  assert.equal((await call(server, "DELETE", `/v1/devices/${office.device_id}`, undefined, token(stranger))).status, 404);
  assert.equal((await call(server, "GET", "/v1/me", undefined, token(office))).status, 200);
  assert.equal((await call(server, "DELETE", `/v1/devices/${office.device_id}`, undefined, token(mobile))).status, 204);
  assert.equal(await line.closed, 4401);
  assert.equal((await call(server, "GET", "/v1/me", undefined, token(office))).status, 401);
  assert.equal((await call(server, "DELETE", `/v1/devices/${office.device_id}`, undefined, token(mobile))).status, 404);
  assert.equal((await call(server, "DELETE", "/v1/devices/not-an-id", undefined, token(mobile))).status, 400);
  await assert.rejects(new Line(server, token(office)).opened(), /refused with 401/);
});

test("two PCs that sign in at the same moment do not both get in", async () => {
  const email = "racer@example.com";
  const mobile = await signedIn(server, email, phone());
  const tickets = await Promise.all(["A", "B"].map(async (name) => {
    await server.database.query("INSERT INTO pending_moves (hash, user_id, device, expires_at) VALUES (sha256($1::text::bytea), $2, $3, now() + interval '1 minute')", [`ticket-for-${name}-0000`, mobile.user.id, JSON.stringify(pc(name))]);
    return `ticket-for-${name}-0000`;
  }));
  const answers = await Promise.all(tickets.map(move));
  assert.deepEqual(answers.map((a) => a.status), [200, 200], "the later one moves Beckon again");
  const { rows } = await server.database.query("SELECT 1 FROM devices WHERE kind = 'pc' AND removed_at IS NULL AND user_id = $1", [mobile.user.id]);
  assert.equal(rows.length, 1);
});

test("a Windows PC is a PC, and a phone is a phone", async () => {
  assert.equal((await signInByMail(server, "odd@example.com", { ...pc(), kind: "phone" })).status, 400);
  assert.equal((await signInByMail(server, "odd@example.com", { ...phone(), kind: "pc" })).status, 400);
});

test("settings can be changed one by one, and only to what makes sense", async () => {
  const account = await signedIn(server, "settings@example.com", pc());
  const patch = (body: object) => call<{ user: { address: string; character: string }; settings: Record<string, string> }>(server, "PATCH", "/v1/me", body, token(account));
  const { status, body } = await patch({ character: "vesper", address: "ma'am", city: " Indore " });
  assert.equal(status, 200);
  assert.deepEqual([body.user.character, body.user.address, body.settings["city"], body.settings["humour"]], ["vesper", "ma'am", "Indore", "light"]);
  assert.equal((await patch({ time_zone: "Europe/London" })).body.settings["time_zone"], "Europe/London");
  for (const zone of ["Asia/Kathmandu", "Europe/Kyiv", "UTC"]) assert.equal((await patch({ time_zone: zone })).body.settings["time_zone"], zone, "also names that Node writes in another way");
  // What Windows calls the zone of India. The database of the test server does not know that name.
  assert.equal((await patch({ time_zone: "Asia/Calcutta" })).body.settings["time_zone"], "Asia/Kolkata");
  for (const bad of [{ time_zone: "Mars/Olympus" }, { time_zone: "+05:30" }, { time_zone: "" }, { character: "jarvis" }, { plan: "premium" }, { address: "x".repeat(41) }]) assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await patch({ city: "" })).body.settings["city"], undefined);
});
