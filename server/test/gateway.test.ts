import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { packSound } from "../../shared/generated/typescript/sound.ts";
import { call, connect, Line, pc, phone, signedIn, startServer, type TestServer, wait } from "./helpers/server.ts";

let server: TestServer;
before(async () => { server = await startServer({ silentMs: 600 }); });
after(() => server.stop());

let number = 0;
const account = () => signedIn(server, `line-${(number += 1)}@example.com`, pc());

test("without a valid token there is no connection", async () => {
  await assert.rejects(new Line(server).opened(), /refused with 401/);
  await assert.rejects(new Line(server, "a.b.c").opened(), /refused with 401/);
});

test("hello is answered with who is signed in, the plan and the settings", async () => {
  const me = await account();
  const line = await connect(server, me);
  const { user, settings, plan, usage, listening, acting, features, min_app_version, resumed, id, v, ts } = await line.next("welcome");
  assert.deepEqual(settings, { character: "sterling", address: "", humour: "light", hindi_script: "roman", time_zone: "Asia/Kolkata", greeting: "spoken", reply_length: "normal", greeting_weather: true, greeting_news: false, greeting_pc: true });
  assert.equal(user.id, me.user.id);
  assert.equal(plan.id, "trial");
  assert.deepEqual(usage, { voice_seconds_left_today: 600, top_up_seconds_left: 0, typed_messages_left_today: 15 });
  assert.deepEqual(listening, { silence_ms: 600, follow_up_ms: 8_000 });
  assert.deepEqual(acting, { delete_at_most: 200, read_megabytes: 20, read_pages: 50, read_words: 30_000, picture_side: 1_568, large_picture_side: 2_560 });
  assert.deepEqual([features, min_app_version, resumed, v], [{ typed_chat: false, voice: false, actions: false, tasks: false, breaks: true }, "0.1.0", false, 1]);
  assert.match(id, /^[0-9a-f]{12}-1$/);
  assert.ok(Math.abs(Date.parse(ts) - Date.now()) < 5_000);
  const { body } = await call<{ devices: { app_version: string }[] }>(server, "GET", "/v1/devices", undefined, me.tokens.access_token);
  assert.equal(body.devices[0]!.app_version, "0.2.0", "the version from hello is kept");
  line.socket.close();
});

test("a sign of life is answered", async () => {
  const line = await connect(server, await account());
  const id = line.send({ type: "ping" });
  assert.equal((await line.next("pong")).about, id);
  line.socket.close();
});

test("without a voice, a typed message goes all the way, and the server claims nothing that it can't do", async () => {
  const line = await connect(server, await account());
  line.send({ type: "text.input", text: "Open Chrome" });
  const answer = await line.next("answer.panel");
  assert.match(answer.text, /can't answer yet/);
  line.send({ type: "session.start", session_id: "0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b", trigger: "hotkey", codec: "pcm16", push_to_talk: false });
  assert.deepEqual([(await line.next("notice")).kind, (await line.next("state")).state], ["voice_down", "idle"]);
  line.socket.send(packSound({ session_id: "0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b", turn: 1, number: 0, codec: "pcm16", sound: new Uint8Array(640) }));
  const about = line.send({ type: "task.control", task_id: "task-1", command: "stop" });
  const error = await line.next("error");
  assert.deepEqual([error.code, error.about], ["not_yet", about]);
  line.socket.close();
});

test("each device has one connection, and the newer one wins", async () => {
  const me = await account();
  const first = await connect(server, me);
  const second = await connect(server, me);
  assert.equal(await first.closed, 4409);
  second.send({ type: "ping" });
  await second.next("pong");
  second.socket.close();
});

test("the way to an app and back is timed, with the place of Cloudflare that it goes through", async () => {
  const lineFrom = async (headers: Record<string, string>): Promise<[Line, string]> => {
    const me = await account();
    const line = new Line(server, me.tokens.access_token, headers);
    await line.opened();
    return [line, me.device_id];
  };
  const [through, id] = await lineFrom({ "x-forwarded-for": "172.70.1.1", "cf-ray": "8f2b3c4d5e6f7a8b-BOM" });
  const { gateway } = server.app;
  // The app answers without knowing it, and several of them do not get mixed up.
  for (const way of await Promise.all([gateway.way(id), gateway.way(id)])) assert.ok(way && way.through === "BOM" && way.ms > 0 && way.ms < 1_000, JSON.stringify(way));
  assert.deepEqual(through.received, []);
  // Anybody can write such a line, and only Cloudflare is believed. Nor does everything look like a place.
  for (const headers of [{ "x-forwarded-for": "203.0.113.9", "cf-ray": "8f2b3c4d5e6f7a8b-BOM" }, { "x-forwarded-for": "172.70.1.1", "cf-ray": "8f2b3c4d5e6f7a8b-<b>" }, {}]) {
    const [line, other] = await lineFrom(headers);
    assert.equal((await gateway.way(other))?.through, null, JSON.stringify(headers));
    line.socket.close();
  }
  through.socket.close();
  await through.closed;
  await wait(20);
  assert.equal(await gateway.way(id), undefined, "nobody is there any more");
});

test("nobody can say hello as another device", async () => {
  const [me, other] = [await account(), await account()];
  const line = new Line(server, me.tokens.access_token);
  await line.opened();
  line.hello(other.device_id);
  assert.equal(await line.closed, 4401);
  assert.equal(line.received.length, 0);
});

test("whoever is signed out loses the connection too, however it happens", async () => {
  // Another person signs in on the same PC.
  const device = pc();
  const first = await signedIn(server, "first-holder@example.com", device);
  const line = await connect(server, first);
  await signedIn(server, "second-holder@example.com", device);
  assert.equal(await line.closed, 4401);

  // The device is signed out while it is connecting: its token was checked before, and hello comes after.
  const late = await account();
  const connecting = new Line(server, late.tokens.access_token);
  await connecting.opened();
  await server.database.query("UPDATE devices SET removed_at = now(), removed_because = 'signed_out' WHERE id = $1", [late.device_id]);
  connecting.hello(late.device_id);
  assert.equal(await connecting.closed, 4401);

  // What was still waiting in the line is not worked on any more.
  const busy = await account();
  const full = await connect(server, busy);
  for (let i = 0; i < 20; i += 1) full.send({ type: "text.input", text: `number ${i}` });
  server.app.gateway.signOut(busy.device_id);
  assert.equal(await full.closed, 4401);
  assert.ok(full.received.filter((message) => message.type === "answer.panel").length < 20, "the rest was dropped");
});

test("everything else has to wait for hello", async () => {
  const me = await account();
  const line = new Line(server, me.tokens.access_token);
  await line.opened();
  line.send({ type: "text.input", text: "Hello?" });
  assert.equal((await line.next("error")).code, "hello_first");
  line.hello(me.device_id);
  await line.next("welcome");
  line.socket.close();
});

test("what is not a message is refused, and after three the connection ends", async () => {
  const line = await connect(server, await account());
  line.socket.send("not json");
  line.send({ type: "shell.run", command: "whoami" });
  line.send({ type: "ping", admin: true });
  assert.equal(await line.closed, 1008);
  assert.deepEqual(line.received.filter((m) => m.type === "error").map((m) => m.code), ["not_json", "bad_message", "bad_message"]);
});

test("a message that is too long, and too many messages, end the connection", async () => {
  const long = await connect(server, await account());
  long.socket.send(JSON.stringify({ type: "text.input", text: "a".repeat(70_000) }));
  assert.equal(await long.closed, 1009);

  const flood = await connect(server, await account());
  for (let i = 0; i < 150; i += 1) flood.send({ type: "ping" });
  assert.equal(await flood.closed, 1008);
});

test("what is no piece of sound is refused, and so is a flood of it", async () => {
  const line = await connect(server, await account());
  line.socket.send(Buffer.alloc(662));
  assert.equal((await line.next("error")).code, "bad_sound");
  const piece = packSound({ session_id: "0b7e1f0a-3c5d-4e2f-8a9b-6c1d2e3f4a5b", turn: 1, number: 0, codec: "pcm16", sound: new Uint8Array(640) });
  for (let i = 0; i < 1_001; i += 1) line.socket.send(piece);
  assert.equal(await line.closed, 1008);
});

test("a device that falls silent is let go, and one that gives signs of life stays", async () => {
  const [silent, alive] = [await connect(server, await account()), await connect(server, await account())];
  const beat = setInterval(() => alive.send({ type: "ping" }), 200);
  assert.equal(await silent.closed, 4410);
  await wait(400);
  assert.equal(alive.socket.readyState, alive.socket.OPEN);
  clearInterval(beat);
  alive.socket.close();
});

test("messages that were missed while the line was down come after the new welcome, in order and once", async () => {
  const me = await account();
  const { gateway } = server.app;
  const first = await connect(server, me);
  gateway.send(me.device_id, { type: "notice", kind: "backup_voice", text: "one" });
  const seen = await first.next("notice");
  first.socket.close();
  await first.closed;
  for (const text of ["two", "three"]) gateway.send(me.device_id, { type: "notice", kind: "backup_voice", text });
  gateway.send(me.device_id, { type: "state", state: "speaking" });

  const second = await connect(server, me, seen.id);
  await wait(50);
  assert.equal((await second.next("welcome")).resumed, true);
  assert.deepEqual(second.received.map((m) => (m.type === "notice" ? m.text : m.type)), ["welcome", "two", "three"]);

  // Without the last id, or with one from another time, the app starts fresh.
  second.socket.close();
  await second.closed;
  const third = await connect(server, me, "0123456789ab-7");
  assert.equal((await third.next("welcome")).resumed, false);
  await wait(50);
  assert.equal(third.received.length, 1);
  third.socket.close();
});

test("a message for one device never reaches another", async () => {
  const email = "two-devices@example.com";
  const office = await signedIn(server, email, pc());
  const mobile = await signedIn(server, email, phone());
  const [a, b] = [await connect(server, office), await connect(server, mobile)];
  server.app.gateway.send(office.device_id, { type: "notice", kind: "moved_to_phone", text: "for the PC" });
  await a.next("notice");
  await wait(50);
  assert.equal(b.received.length, 1);
  a.socket.close();
  b.socket.close();
});

test("when the server stops, the apps are told to come back, and even a stuck one can't hold it up", async () => {
  const own = await startServer({ closeMs: 200 });
  const me = await signedIn(own, "last@example.com", pc());
  const line = await connect(own, me);
  const stuck = await connect(own, await signedIn(own, "stuck@example.com", pc()));
  stuck.socket.pause();
  const from = Date.now();
  own.app.beginStopping();
  const health = await fetch(`${own.url}/health`);
  assert.deepEqual([health.status, ((await health.json()) as { status: string }).status], [503, "stopping"]);
  await own.stop();
  assert.equal(await line.closed, 1012);
  assert.ok(Date.now() - from < 3_000, `${Date.now() - from} ms`);
});

test("an app that stays connected hears now and then how many minutes are left, so also of a new day", async () => {
  const own = await startServer({ usageMs: 100 });
  const account = await signedIn(own, "overnight@example.com", pc());
  const line = await connect(own, account);
  const left = (): number | undefined => line.received.flatMap((m) => (m.type === "usage" ? [m.usage.voice_seconds_left_today] : [])).at(-1);
  await own.database.query("INSERT INTO usage_daily (user_id, day, voice_ms) SELECT id, (now() AT TIME ZONE time_zone)::date, 60000 FROM users WHERE id = $1", [account.user.id]);
  for (let tries = 0; left() !== 540; tries += 1) { assert.ok(tries < 100, String(left())); await wait(10); }
  await own.database.query("UPDATE usage_daily SET day = day - 1 WHERE user_id = $1", [account.user.id]);
  for (let tries = 0; left() !== 600; tries += 1) { assert.ok(tries < 100, String(left())); await wait(10); }
  line.socket.close();
  await own.stop();
});
