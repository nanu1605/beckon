import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eventually } from "./helpers/acting.ts";
import { wait } from "./helpers/server.ts";
import { lastHeard, panels, startWhole, told, type Whole } from "./helpers/whole.ts";
import { answered, heard, toolCalls } from "./standins/openrouter.ts";

/** The whole server with its real voice chain: what the user hears in the end. */
let whole: Whole;
before(async () => { whole = await startWhole(); });
after(() => whole.stop());

const call = (id: string, name: string, args: object = {}): { id: string; name: string; args: object } => ({ id, name, args });
const calls = (...all: ReturnType<typeof call>[]) => answered([toolCalls(...all)]);
const CANCELLED = { code: "cancelled" as const, summary: "The user has cancelled this, so nothing was done." };

test("whoever stops something hears that it is stopped, and not that it did not work", async () => {
  // A countdown that needs no approval.
  for (const [no, reply] of [["No, cancel that.", "All right, it is cancelled."], ["No, don't.", "Cancelled, sir. The PC stays awake."], ["Nahi, cancel kar do.", "ठीक है, cancel कर दिया।"]] as const) {
    const { me, pc } = await whole.user({ hear: [heard("Put the PC to sleep."), heard(no)], think: [calls(call("a", "system_sleep")), answered(["The PC goes to sleep in five seconds."]), answered([reply]), answered([reply])] });
    pc.answers["system.sleep"] = () => ({ summary: "The PC goes to sleep in 5 seconds. The user can still stop it.", data: { countdown_seconds: 5 } });
    await me.ready();
    me.say(); await me.replied();
    me.say(); await me.replied();
    assert.equal(pc.cancelled.length, 1);
    assert.match(lastHeard(me) ?? "", /cancel/i, no);
    assert.doesNotMatch(lastHeard(me) ?? "", /afraid|maaf/i, no);
    me.close();
  }
  // A question on the card.
  const { me, pc } = await whole.user({ hear: [heard("Delete the old zip."), heard("No, don't delete it.")], think: [calls(call("a", "files_delete", { items: ["f_1"] })), answered(["Cancelled, sir."]), answered(["Cancelled, sir."])] });
  pc.answers["files.delete"] = (request) => { pc.asks(request, "Delete it?"); return undefined; };
  await me.ready();
  me.say(); await me.replied();
  me.say(); await me.replied();
  assert.match(lastHeard(me) ?? "", /Cancelled, sir\.$/);
  me.close();
  // Typed. What is typed later still has to be true.
  const other = await whole.user({ think: [calls(call("a", "system_sleep")), answered(["The PC goes to sleep in five seconds."]), answered(["Cancelled. The PC stays awake."]), answered(["Chrome is open now. I've opened it."]), answered(["I've opened Chrome."])] });
  other.pc.answers["system.sleep"] = () => ({ summary: "The PC goes to sleep in 5 seconds.", data: { countdown_seconds: 5 } });
  other.me.type("Put the PC to sleep");
  await eventually(() => assert.equal(panels(other.me).length, 1));
  other.me.type("no, cancel that");
  await eventually(() => assert.equal(panels(other.me).at(-1), "Cancelled. The PC stays awake."));
  other.me.type("Open Chrome");
  await eventually(() => assert.equal(panels(other.me).length, 3));
  assert.match(panels(other.me)[2]!, /afraid/, "nothing was opened");
  other.me.close();
});

test("whoever has stopped one thing can't be told that another one is done", async () => {
  for (const [no, answers] of [["Cancel.", 0], ["No, cancel that.", 1]] as const) {
    const claims = answered(["Chrome is open now."]);
    const { me, pc } = await whole.user({
      hear: [heard("Delete the old zip."), heard(no), heard("Open Chrome.")],
      think: [calls(call("a", "files_delete", { items: ["f_1"] })), ...(answers ? [answered(["All right, it is cancelled."])] : []), claims, claims, claims],
    });
    pc.answers["files.delete"] = (request) => { pc.asks(request, "Delete it?"); return undefined; };
    await me.ready();
    me.say(); await me.replied();
    me.say(); await (answers ? me.replied() : wait(60));
    // The card is closed, and the PC says so in this moment.
    pc.result(pc.asked[0]!.id, CANCELLED);
    me.say(); await me.replied();
    assert.match(lastHeard(me) ?? "", /afraid/, no);
    me.close();
  }
});

test("the model learns that a shutdown was stopped, also after an approval", async () => {
  const { me, pc, company } = await whole.user({ hear: [heard("Shut down the PC."), heard("No, cancel the shutdown.")], think: [calls(call("a", "system_power", { mode: "shutdown" })), answered(["The PC shuts down in ten seconds."]), answered(["Cancelled. The PC stays on."])] });
  let answer: ReturnType<typeof pc.asks> | undefined;
  pc.answers["system.power"] = (request) => { answer = pc.asks(request, "Shut down the PC?"); return undefined; };
  await me.ready();
  me.say(); await me.replied();
  answer!("once");
  pc.result(pc.asked[0]!.id, { summary: "The PC shuts down in 10 seconds, unless the user stops it.", data: { countdown_seconds: 10 } });
  const { announcement_id } = await me.until("announce");
  me.leave();
  me.start("announcement", announcement_id);
  await me.until("caption", (one) => one.turn === 0 && one.who === "assistant" && one.final);
  me.leave();
  await me.ready();
  me.say(); await me.replied();
  assert.equal(pc.cancelled.length, 1);
  assert.match(told(company), /The user has just cancelled it/);
  assert.doesNotMatch(told(company), /shuts down in 10 seconds, unless/);
  assert.match(lastHeard(me) ?? "", /Cancelled\. The PC stays on\.$/);
  me.close();
});

test("another wish closes no card, and a stop does not say that a running move was not done", async () => {
  for (const [words, tool, args, line] of [
    ["Stop the music.", "system_media", { command: "stop" }, "The music has stopped."], ["Turn the volume down.", "system_volume", { change: -10 }, "It is quieter now."],
  ] as const) {
    const { me, pc } = await whole.user({ hear: [heard("Move my invoices into Bills."), heard(words)], think: [
      calls(call("a", "files_move_rename", { items: [{ from: "f_1", to: "Bills", to_is: "folder" }] })), calls(call("b", tool, args), call("c", "say_when_done", { text: line })), answered([line]),
    ] });
    pc.answers["files.move_rename"] = (request) => { pc.asks(request, "Move it?"); return undefined; };
    await me.ready();
    me.say(); await me.replied();
    me.say(); await me.replied();
    assert.deepEqual([pc.cancelled.length, pc.asked.length], [0, 2], words);
    me.close();
  }
  const { me, pc, company } = await whole.user({ hear: [heard("Move the film to D."), heard("Stop."), heard("Is the film moved?")], think: [
    calls(call("a", "files_move_rename", { items: [{ from: "f_1", to: "D:", to_is: "folder" }] })), answered(["It is still going on."]), answered(["It is still going on."]),
  ] });
  let answer: ReturnType<typeof pc.asks> | undefined;
  pc.answers["files.move_rename"] = (request) => { answer = pc.asks(request, "Move it?"); return undefined; };
  await me.ready();
  me.say(); await me.replied();
  answer!("once");
  await wait(30);
  me.say(); await wait(150);
  me.say(); await me.replied();
  assert.doesNotMatch(told(company), /cancelled it/);
  me.close();
});

test("a typed cancel is answered once", async () => {
  const { me, pc } = await whole.user({ think: [calls(call("a", "files_delete", { items: ["f_1"] })), answered(["x"])] });
  pc.answers["files.delete"] = (request) => { pc.asks(request, "Delete it?"); return undefined; };
  me.type("Delete the old zip");
  await eventually(() => assert.equal(panels(me).length, 1));
  me.type("cancel");
  await eventually(() => assert.equal(pc.cancelled.length, 1));
  pc.result(pc.cancelled[0]!, CANCELLED);
  await wait(150);
  assert.deepEqual(panels(me).slice(1), ["All right, I've left it."]);
  assert.ok(!me.kinds().includes("announce"));
  me.close();
});

test("what stands on the screen is told, also when something has happened there", async () => {
  for (const [question, seen, hears] of [
    ["स्क्रीन पर क्या है?", "Download पूरा हो गया है, और file Downloads में है।", /^Download poora ho gaya hai/],
    ["Screen par kya hai?", "आपका payment हो गया है।", /payment ho gaya hai/],
    ["What is on my screen?", "Windows Update has stopped with an error. Restarting the PC should fix it.", /stopped with an error\. Restarting the PC should fix it\.$/],
    // The other model can only look. If it says that it has done something, this sentence is left out.
    ["What is on my screen?", "There is an update error. I've restarted the PC for you. The code is 0x800.", /^There is an update error\. The code is 0x800\.$/],
  ] as const) {
    const { me, pc, company } = await whole.user({ hear: [heard(question)], think: [calls(call("a", "screen_explain", { area: "screen", question }))] });
    whole.helpers = { eyes: async () => seen };
    pc.answers["screen.explain"] = async (request) => {
      await fetch(`${whole.server.url}/v1/actions/${request.id}/content`, { method: "POST", headers: { authorization: `Bearer ${me.account.tokens.access_token}`, "content-type": "image/jpeg" }, body: new Uint8Array([0xff, 0xd8, 0xff]) });
      return undefined;
    };
    await me.ready();
    me.say(); await me.replied();
    assert.match((lastHeard(me) ?? "").replace(/^(?:One moment|Just a moment|Ek (?:pal|minute|second))[^.]*\. (?:[^.]*(?:checking|look|dekh)[^.]*\. )?/i, ""), hears, question);
    assert.equal(company.of("think").length, 1, "nobody had to be asked again");
    me.close();
  }
});

test("a routine that only takes long asks for no approval", async () => {
  const { me, pc } = await whole.user({ hear: [heard("Run my backup.")], think: [calls(call("a", "routines", { op: "run", name: "backup" })), answered(["It is still running. I'll tell you when it is done."])] });
  await whole.server.database.query("INSERT INTO routines (user_id, name, steps) VALUES ($1, 'Backup', $2)", [me.account.user.id, JSON.stringify([{ action: "app.open", parameters: { name: "Photoshop" } }])]);
  pc.answers["app.open"] = () => undefined;
  await me.ready();
  me.say();
  await eventually(() => assert.equal(pc.asked.length, 1));
  const id = pc.asked[0]!.id;
  const going = setInterval(() => me.line.send({ type: "action.progress", request_id: id, done: 0, total: 1 }), 80);
  await me.replied();
  clearInterval(going);
  assert.doesNotMatch(lastHeard(me) ?? "", /approval/);
  pc.result(id, { summary: "Opened Photoshop." });
  me.close();
});

test("the PC is only locked when it was locked", async () => {
  const both = "Bluetooth is off, and the PC is locked.";
  const { me, pc } = await whole.user({ hear: [heard("Switch Bluetooth off and lock the PC.")], think: [calls(call("a", "system_bluetooth", { state: "off" }), call("b", "say_when_done", { text: both })), calls(call("c", "system_lock"), call("d", "say_when_done", { text: both })), answered([both])] });
  await me.ready();
  me.say(); await me.replied();
  assert.deepEqual([pc.wishes.map(([action]) => action), /the PC is locked\.$/.test(lastHeard(me) ?? "")], [["system.bluetooth", "system.lock"], true]);
  me.close();
});
