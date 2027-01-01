import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import { TOOLS as REAL } from "../../src/actions/catalogue.ts";
import type { VoiceSession } from "../../src/voice/provider.ts";
import { answered, heard, type Script, toolCalls } from "../standins/openrouter.ts";
import { DONE, FAILED, open, PLAIN, sayAndCommit, talk, WHOLE } from "./helpers/chain.ts";

/** What becomes of the results of actions: what counts as done, what the user hears of them, and what is never carried out. */

const done = (summary: string, data: Record<string, unknown> = {}): ActionResult => ({ ...DONE, summary, data });
const WAITS: ActionResult = { ok: false, code: "waiting_for_user", summary: "The user has to approve it.", data: { approval: true }, undo_id: null };
const call = (id: string, name: string, args: object = {}): { id: string; name: string; args: object } => ({ id, name, args });
const say = (id: string, text: string): { id: string; name: string; args: object } => call(id, "say_when_done", { text });

/** Answers every call by its name, as the desk would. */
const answering = (voice: VoiceSession, results: Record<string, [ActionResult, say?: string]>): string[] => {
  const called: string[] = [];
  voice.on("tool-call", ({ callId, name }) => {
    called.push(name);
    const [result, words] = results[name] ?? [FAILED];
    setImmediate(() => voice.sendToolResult(callId, result, words));
  });
  return called;
};
const FIRST_WORDS = { ...PLAIN.first_words, english: { ...PLAIN.first_words.english, approval: WHOLE.first_words.english.approval } };
const start = async (t: Parameters<typeof open>[0], script: Script) => open(t, script, { settings: { say_when_done: WHOLE.say_when_done, looks_up: WHOLE.looks_up, first_words: FIRST_WORDS }, options: { tools: REAL } });
const FOUND = done("Found 3 files in Downloads.", { files: [{ ref: "f_1", name: "old 1.zip" }, { ref: "f_2", name: "old 2.zip" }, { ref: "f_3", name: "old 3.zip" }] });

test("after a mere search, nothing was done yet", async (t) => {
  for (const [claim, order] of [
    ["I've deleted the three old zip files.", "Delete the old zip files."], ["I've moved them to the Recycle Bin.", "Delete the old zip files."], ["Your reminder is set for four.", "Set a reminder for four."],
    ["I've closed Chrome and opened the file for you.", "Close Chrome and open the zip."], ["I found three and deleted them.", "Delete the old zip files."], ["तीनों files delete कर दी हैं।", "Purani zip files delete kar do."],
  ] as const) await t.test(claim, async (t) => {
    const { server, voice, events } = await start(t, { hear: [heard(order)], think: [answered([toolCalls(call("a", "files_find", { query: ".zip" }))]), answered([claim]), answered(["There are three of them."])] });
    answering(voice, { files_find: [FOUND] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.ok(!events.finals().join(" ").includes(claim), events.finals().join(" "));
    assert.match(String(talk(server.of("think")[2]!).at(-1)![1]), /it is not true/);
  });
});

test("but what a search has found may be said at once, and so may what was looked at", async (t) => {
  for (const [order, action, result, line] of [
    ["Find the old zip files.", "files_find", FOUND, "I found three of them, all in Downloads."], ["Find the old zip files.", "files_find", FOUND, "I've checked, sir, and there are three."],
    ["Purani zip files dhoondho.", "files_find", FOUND, "मिल गई हैं, तीन files Downloads में हैं।"], ["Which folder is the first one in?", "files_find", FOUND, "The first one is in Downloads."],
    ["Is Bluetooth on?", "pc_status", done("Bluetooth is on.", { bluetooth: true }), "Bluetooth is on."], ["Which reminders do I have?", "reminders", done("There is 1 reminder."), "Your reminder is set for four."],
  ] as const) await t.test(line, async (t) => {
    const { server, voice, events } = await start(t, { hear: [heard(order)], think: [answered([toolCalls(call("a", action, action === "reminders" ? { op: "list" } : {}))]), answered([line])] });
    answering(voice, { [action]: [result] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.deepEqual([events.finals().at(-1)!.endsWith(line), server.of("think").length], [true, 2], events.finals().join(" "));
  });
});

test("a file that is back may be said to be back, but not if the user has only just asked for it", async (t) => {
  const [english, hindi] = ["Both files are back in Downloads.", "जी, दोनों files Downloads में वापस आ गई हैं।"];
  const undone = "You have just clicked Undo in the window Activity. old 1.zip and old 2.zip are back in Downloads.";
  for (const [order, line, isTrue, looks = true, happened] of [
    ["Check the Downloads folder again.", english, true], ["Maine files restore kar di hain. Downloads check karo.", hindi, true],
    ["Bring both files back.", english, false], ["Dono files wapas le aao.", hindi, false], ["Put my files back.", "Both files were put back.", false], ["Meri files wapas chahiye.", "दोनों files restore हो गई हैं।", false],
    // Without a look, nobody knows, unless the user has brought them back by hand.
    ["Setup file wapas aa gayi kya?", hindi, false, false], ["Setup file wapas aa gayi kya?", hindi, true, false, undone], ["Bring them back.", english, true, false, undone],
  ] as [string, string, boolean, boolean?, string?][]) await t.test(`${order} ${line} ${happened ? "after a click" : ""}`, async (t) => {
    const deleted = { who: "assistant" as const, text: "2 files are in the Recycle Bin." };
    const { voice, events } = await open(t, { hear: [heard(order)], think: [...(looks ? [answered([toolCalls(call("a", "files_find", { where: "downloads" }))])] : []), answered([line]), answered(["I can't do that."]), answered(["I can't do that."])] },
      { settings: { say_when_done: WHOLE.say_when_done, looks_up: WHOLE.looks_up, first_words: FIRST_WORDS }, options: { tools: REAL, history: [{ who: "user", text: "Delete them." }, deleted] } });
    if (happened) voice.happened(happened);
    answering(voice, { files_find: [FOUND] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.equal(events.finals().at(-1)!.endsWith(line), isTrue, events.finals().join(" "));
  });
});

test("a result that says more than that it has worked is told, and not the sentence that was ready", async (t) => {
  const { voice, events } = await start(t, {
    hear: [heard("Email the report to Meera.")],
    think: [answered([toolCalls(call("a", "create_email_draft", { to: "Meera", subject: "Report", body: "Hello" }), say("b", "The email to Meera is ready, with the report attached."))]), answered(["The draft is open in Gmail. Please attach the report yourself."])],
  });
  answering(voice, { create_email_draft: [done("Opened the draft in Gmail in the browser. The file has to be attached by hand.", { tell: true })] });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.match(events.finals().at(-1)!, /Please attach the report yourself\.$/);
  assert.doesNotMatch(events.finals().join(" "), /with the report attached/);
});

test("the same holds for an answer in finished words, of which a part is missing", async (t) => {
  const { voice, events } = await start(t, { hear: [heard("What does the contract say about pets?")], think: [answered([toolCalls(call("a", "files_read", { ref: "f_1" }))]), answered(["In its first fifty pages, nothing about pets. I could not read the rest."])] });
  answering(voice, { files_read: [done("Read the beginning of Rent contract.pdf. It is too long to be read as a whole.", { tell: true }), "The contract says nothing about pets."] });
  sayAndCommit(voice);
  await events.until("turn-end");
  assert.match(events.finals().at(-1)!, /I could not read the rest\.$/);
  assert.doesNotMatch(events.finals().join(" "), /The contract says/);
});

test("of two wishes, the user hears about both, also if one of them needs an approval", async (t) => {
  await t.test("the other one was not found", async (t) => {
    const { server, voice, events } = await start(t, { hear: [heard("Open Spotify and delete the old zip.")], think: [answered([toolCalls(call("a", "app_open", { name: "Spotify" }), call("b", "files_delete", { items: ["f_1"] }), say("c", "Spotify is open."))]), answered(["There is no Spotify on this PC. Deleting the file needs your approval."])] });
    answering(voice, { app_open: [FAILED], files_delete: [WAITS] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.match(events.finals().at(-1)!, /There is no Spotify on this PC\. Deleting the file needs your approval\.$/);
    assert.equal(server.of("think").length, 2);
  });
  await t.test("the other one has brought an answer", async (t) => {
    const { voice, events } = await start(t, { hear: [heard("What's the weather, and delete the old zip.")], think: [answered([toolCalls(call("a", "web_live_answer", { question: "weather" }), call("b", "files_delete", { items: ["f_1"] }))]), answered(["It is thirty degrees. The file waits for your approval."])] });
    answering(voice, { web_live_answer: [done("Found an answer.", { outside_text: "30 degrees" }), "It is thirty degrees."], files_delete: [WAITS] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.match(events.finals().at(-1)!, /It is thirty degrees\. The file waits for your approval\.$/);
  });
  await t.test("the other one has simply worked, so there is nothing to think about", async (t) => {
    const { server, voice, events } = await start(t, { hear: [heard("Open Excel and delete the old zip.")], think: [answered([toolCalls(call("a", "app_open", { name: "Excel" }), call("b", "files_delete", { items: ["f_1"] }))])] });
    answering(voice, { app_open: [DONE], files_delete: [WAITS] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.equal(server.of("think").length, 1);
    assert.match(events.finals().at(-1)!, /approv/i);
  });
  await t.test("an answer from an earlier step is not lost when a later one brings finished words", async (t) => {
    const { voice, events } = await start(t, { hear: [heard("What's the weather, and what does the contract say about pets?")], think: [
      answered([toolCalls(call("a", "web_live_answer", { question: "weather" }), call("b", "files_find", { query: "contract" }))]), answered([toolCalls(call("c", "files_read", { ref: "f_1" }))]), answered(["It is thirty degrees, and pets are not allowed."]),
    ] });
    answering(voice, { web_live_answer: [done("Found an answer.", { outside_text: "30 degrees" }), "It is thirty degrees."], files_find: [FOUND], files_read: [done("Read it."), "Pets are not allowed."] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.match(events.finals().at(-1)!, /It is thirty degrees, and pets are not allowed\.$/);
  });
  await t.test("a search that has worked at the second try holds up nothing", async (t) => {
    const { server, voice, events } = await start(t, { hear: [heard("What does the contract say about pets?")], think: [
      answered([toolCalls(call("a", "files_find", { query: "contract pets" }))]), answered([toolCalls(call("b", "files_find", { query: "contract" }))]), answered([toolCalls(call("c", "files_read", { ref: "f_1" }))]),
    ] });
    let tries = 0;
    voice.on("tool-call", ({ callId, name }) => setImmediate(() => voice.sendToolResult(callId, name === "files_read" ? done("Read it.") : (tries += 1) === 1 ? FAILED : FOUND, name === "files_read" ? "Pets are not allowed." : undefined)));
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.match(events.finals().at(-1)!, /Pets are not allowed\.$/);
    assert.equal(server.of("think").length, 3, "the finished words are heard at once");
  });
});

test("a call that comes although nothing may be called is never carried out", async (t) => {
  const { server, voice, events } = await start(t, { think: [answered([toolCalls(call("a", "files_delete", { items: ["f_1"] }), say("b", "They are gone."))]), answered([toolCalls(call("c", "web_open", { url: "https://example.com" }))]), answered(["Tea time, sir."])] });
  const called = answering(voice, { files_delete: [DONE], web_open: [DONE] });
  voice.prompt("Remind the user of tea.", true);
  await events.until("turn-end");
  assert.deepEqual([called, server.of("think")[0]!.body.tool_choice], [[], "none"]);
  assert.match(JSON.stringify(server.of("think")[1]!.body.messages.at(-1)), /nothing may be called now|not said/i);
  // It has asked for nothing, so it does not hear either that something could not be done.
  assert.deepEqual([events.finals().join(""), events.of("error")], ["", []]);
  voice.prompt("Remind the user of tea.", true);
  await events.until("turn-end", 2);
  assert.equal(events.finals().at(-1), "Tea time, sir.");
});

test("what does not fit into one reply is no fault of the company, and is done in parts", async (t) => {
  const page = "The monsoon comes from the south-west. ".repeat(20);
  await t.test("the model does it in smaller parts", async (t) => {
    const { server, voice, events } = await start(t, { hear: [heard("Move all my screenshots.")], think: [
      answered([toolCalls(call("a", "files_new_folder", { parent: "pictures", name: "Screenshots" }), call("b", "files_move_rename", { items: [{ from: "f_1", to: "Screenshots", to_is: "folder" }] }))], { reason: "length" }),
      answered([toolCalls(call("c", "files_move_rename", { items: [{ from: "f_1", to: "Screenshots", to_is: "folder" }] }))]),
    ] });
    const called = answering(voice, { files_new_folder: [DONE], files_move_rename: [WAITS] });
    sayAndCommit(voice);
    await events.until("turn-end");
    // The last call of a reply that broke off is never safe to run.
    assert.deepEqual(called, ["files_new_folder", "files_move_rename"]);
    assert.match(String(talk(server.of("think")[1]!).at(-1)![1]), /too long and broke off/);
    assert.deepEqual(events.of("error"), []);
  });
  await t.test("if it can't, the user hears that it was not done", async (t) => {
    const long = answered([toolCalls(call("a", "create_document", { format: "docx", title: "Monsoon", blocks: [{ kind: "paragraph", text: page }] }))], { reason: "length" });
    const { server, voice, events } = await start(t, { hear: [heard("Write forty pages about the monsoon.")], think: [long, long] });
    const called = answering(voice, { create_document: [DONE] });
    sayAndCommit(voice);
    await events.until("turn-end");
    assert.deepEqual([called, server.of("think").length, events.of("error")], [[], 2, []]);
    assert.notEqual(events.finals().at(-1), "");
  });
});
