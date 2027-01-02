import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import type { ServerToApp, SignedIn } from "../../shared/generated/typescript/protocol.ts";
import { openForTests } from "../src/plans/plans.ts";
import { privateIn } from "../src/tasks/private.ts";
import { totalsOf } from "../src/tasks/sums.ts";
import { type Acting, eventually, startActing } from "./helpers/acting.ts";
import type { FakePc } from "./helpers/pc.ts";
import { startDatabase, type TestDatabase } from "./helpers/postgres.ts";
import { call, connect, pc as device, signInByMail, wait } from "./helpers/server.ts";
import { Talker } from "./helpers/talk.ts";
import { type Answer, PLAN, type PlayedPlanner, playPlanner } from "./helpers/tasks.ts";
import type { Step } from "./standins/voice.ts";

/** What two independent reviews have found in the longer tasks on 1 January 2027, each as it was. */

let [acting, planner, postgres]: [Acting, PlayedPlanner, TestDatabase] = [undefined!, undefined!, undefined!];
before(async () => {
  postgres = await startDatabase();
  planner = playPlanner({ away_ms: 200, plan_ms: 1_500, greets_first_ms: 300 });
  acting = await startActing(planner.planning, postgres);
  await openForTests(acting.server.database);
});
afterEach(async () => { planner.forget(); await wait(20); });
after(async () => { await acting.server.stop(); await postgres.stop(); });

type Update = Extract<ServerToApp, { type: "task.update" }>;
type Calls = [string, Record<string, unknown>][];
const updates = (me: Talker): Update[] => me.line.received.filter((message) => message.type === "task.update") as Update[];
const card = (me: Talker): Update | undefined => updates(me).at(-1);
const steps = (me: Talker): string[] => (card(me)?.steps ?? []).map(({ label, state }) => `${state}: ${label}`);
const reaches = (me: Talker, state: Update["state"]): Promise<void> => eventually(() => assert.equal(card(me)?.state, state, `${card(me)?.state} ${card(me)?.text}`));
const rows = async (me: Talker): Promise<Record<string, any>[]> => (await acting.server.database.query("SELECT * FROM tasks WHERE user_id = $1 ORDER BY created_at", [me.account.user.id])).rows;
const press = (me: Talker, command: "pause" | "resume" | "stop"): void => { me.line.send({ type: "task.control", task_id: card(me)!.task_id, command }); };
const GOAL = "Read the letter, make a sheet of 100 rupees, move the files into one folder and draft an email.";
const STEPS: [string, string][] = [["Reading the letter", "Read the letter"], ["Building the sheet", "Built the sheet"], ["Drafting the email", "Drafted the email"]];
const starts = (goal = GOAL): { call: string; args: Record<string, unknown> } => ({ call: "start_task", args: { goal } });
const does = (...calls: Calls): Answer => ({ calls });
const FIND = (step = 1): Answer => does(["files_find", { query: "letter", step }]);
const SHEET = (step = 2): Answer => does(["create_spreadsheet", { title: "Sheet", sheets: [{ name: "One", columns: ["A"], rows: [["100"]] }], step }]);
const MAIL = (step = 3, body = "Hello"): Answer => does(["create_email_draft", { subject: "Hi", body, step }]);
const MOVE = (step = 2): Answer => does(["files_move_rename", { items: [{ from: "f_1", to: "Invoices", to_is: "folder" }], step }]);
const END = (say = "It is done.", complete = true): Answer => does(["finish", { complete, say }]);

const asks = async (goal = GOAL, turns: Step[][] = []): Promise<[Talker, FakePc]> => {
  // What the one before has left would otherwise answer this one.
  planner.forget();
  const [me, pc] = await acting.user({ turns: [[starts(goal), { say: "I'm on it." }], ...turns] }, 3);
  pc.answers["files.find"] = () => ({ summary: "Found 1 file.", data: { files: [{ ref: "f_1", name: "Letter.pdf" }] } });
  pc.answers["create.spreadsheet"] = () => ({ summary: "Made the sheet.", data: { ref: "f_9", name: "Sheet.xlsx" } });
  me.type(goal);
  return [me, pc];
};
/** The text that the PC has read, however long. */
const reads = (pc: FakePc, text: string): void => { pc.answers["files.read"] = () => ({ summary: "Read all of Letter.pdf.", data: { text, name: "Letter.pdf" } }); };

test("a step is done only if something in it has worked, and a failed one never gets a tick", async () => {
  const [me, pc] = await asks();
  pc.answers["files.read"] = () => ({ code: "failed", summary: "It is damaged." });
  const read = does(["files_read", { ref: "f_1", need: "All.", step: 1 }]);
  planner.next(does(PLAN(STEPS)), read, MAIL(3), { calls: [], hold: 5_000 });
  await eventually(() => assert.equal(pc.asked.length, 2));
  await eventually(() => assert.deepEqual(steps(me), ["failed: Reading the letter", "waiting: Building the sheet", "running: Drafting the email"]));
  press(me, "stop");
  await reaches(me, "stopped");
  assert.equal(card(me)!.text, "Nothing was done yet.", "the one that was going on is not done either");
  me.close();

  // What was made counts, also if the whole was not finished.
  const [other, his] = await asks();
  his.answers["files.read"] = () => ({ code: "failed", summary: "It is damaged." });
  planner.next(does(PLAN(STEPS)), read, MAIL(3), END("The letter is damaged.", false));
  await reaches(other, "failed");
  assert.deepEqual(steps(other), ["failed: Reading the letter", "skipped: Building the sheet", "done: Drafted the email"]);
  other.close();

  // It has worked later, so it is done after all. And whoever goes back sees the step at work again.
  const [third, late] = await asks();
  let times = 0;
  late.answers["files.read"] = () => ((times += 1) === 1 ? { code: "failed", summary: "It is busy." } : { summary: "Read it.", data: { text: "Hello" } });
  acting.helpers.extract = async () => "Hello";
  planner.next(does(PLAN(STEPS)), read, SHEET(2), { ...FIND(1), hold: 50 }, does(["files_read", { ref: "f_1", need: "All.", step: 3 }]), MAIL(3), END());
  await reaches(third, "done");
  assert.deepEqual(steps(third), ["done: Read the letter", "done: Built the sheet", "done: Drafted the email"]);
  assert.ok(updates(third).some((one) => one.steps[0]!.state === "running" && one.steps[1]!.state === "done" && one.steps[0]!.label === "Reading the letter"));
  third.close();
});

test("a planner that says that all is done is asked about the steps that nobody has touched", async () => {
  const [me] = await asks();
  planner.next(does(PLAN(STEPS)), SHEET(2), END("All is done."));
  await reaches(me, "done");
  assert.match(planner.results().at(-1)!.summary, /Nothing was done yet for these steps of your plan: Reading the letter; Drafting the email\. If the goal needs it, do it now\. If another step has done it already, call plan again without it/);
  assert.deepEqual(steps(me), ["skipped: Reading the letter", "done: Built the sheet", "skipped: Drafting the email"]);
  me.close();
  // One action has done both, so the planner takes the other step out. What has worked still counts.
  const [other] = await asks();
  planner.next(does(PLAN([["Building the sheet", "Built the sheet"], ["Saving the sheet", "Saved the sheet"]])), SHEET(1), END("All is done."), { ...does(PLAN([["Building the sheet", "Built the sheet"]])), thinks: true }, END("The sheet is ready."));
  await reaches(other, "done");
  assert.deepEqual([steps(other), card(other)!.text], [["done: Built the sheet"], "The sheet is ready."]);
  other.close();
});

test("a report that was not written is no success, and \"Activity\" knows it", async () => {
  const [me] = await asks("Research laptops and write a report");
  planner.next(does(PLAN([["Researching laptops", "Researched laptops"]])), does(["web_research_report", { topic: "laptops", depth: "quick", format: "docx", step: 1 }]), END("The report is ready."), END("The web did not bring enough.", false));
  await reaches(me, "failed");
  assert.match(planner.results().at(-1)!.summary, /was not made up for: web research report/);
  assert.equal(steps(me)[0], "failed: Researching laptops");
  await eventually(async () => assert.ok((await acting.activity(me)).items.some(({ summary }) => summary.includes("did not bring enough for a report"))));
  me.close();
});

test("when a task can't go on, the one who has asked for it by voice hears of it, and a card with an old question goes", async () => {
  const [me] = await acting.user({ turns: [[starts(), { say: "I'm on it." }]] }, 3);
  await me.ready();
  me.say();
  planner.next(does(PLAN(STEPS)), { text: "I think so." }, { text: "I think so." }, { text: "I think so." });
  await me.until("announce");
  await reaches(me, "failed");
  await eventually(async () => assert.ok((await acting.activity(me)).items.some(({ summary }) => summary.includes("is not finished"))));
  me.close();

  const [other] = await asks(GOAL, [[{ call: "task_control", args: { op: "answer", text: "Taxes" } }, { say: "All right." }]]);
  planner.next(does(["ask_user", { question: "Which folder?", step: 1 }]));
  await reaches(other, "waiting_for_answer");
  planner.next(END("There is no such folder.", false));
  other.type("Taxes");
  await reaches(other, "failed");
  assert.equal(card(other)!.text, "There is no such folder.");
  other.close();
});

test("a task that is cancelled while its question is on the way stays cancelled, also for the next server", async () => {
  const [me, pc] = await asks();
  planner.next(does(PLAN(STEPS)), MOVE());
  pc.answers["files.move_rename"] = () => undefined;
  await eventually(() => assert.equal(pc.asked.length, 1));
  press(me, "stop");
  await reaches(me, "stopped");
  const request = pc.asked[0]!;
  pc.asks(request, "Move?");
  await eventually(() => assert.deepEqual(pc.cancelled, [request.id]));
  pc.result(request.id, { code: "cancelled", summary: "Taken back." });
  await wait(100);
  assert.equal(card(me)!.state, "stopped");
  const [task] = await rows(me);
  assert.deepEqual([task!["state"], task!["finished_at"] !== null, task!["work"]], ["stopped", true, null]);
  me.close();
});

test("what the PC still finishes after a stop is told as it is, and can be undone", async () => {
  const [me, pc] = await asks();
  planner.next(does(PLAN(STEPS)), MOVE());
  pc.answers["files.move_rename"] = () => undefined;
  await eventually(() => assert.equal(pc.asked.length, 1));
  press(me, "stop");
  await reaches(me, "stopped");
  assert.equal(card(me)!.text, "Nothing was done yet. What the PC has just begun, it still finishes.");
  pc.result(pc.asked[0]!.id, { summary: "1 file is in Invoices now.", undo_id: "u_1" });
  await eventually(() => assert.deepEqual(card(me)!.undo_ids, ["u_1"]));
  assert.equal(card(me)!.text, "1 of 3 steps was done: Built the sheet.");
  me.close();
});

test("a sign that the database refuses harms nobody, and an error in one task stays in it", async () => {
  const [me, pc] = await asks();
  pc.answers["files.new_folder"] = () => ({ summary: "Made a\u0000b.", data: { ref: "f_3", name: "a\u0000b" } });
  planner.next(does(PLAN(STEPS)), does(["files_new_folder", { parent: "Downloads", name: "x", step: 1 }]), { ...FIND(1), hold: 50 });
  await eventually(() => assert.equal(pc.asked.length, 1));
  await eventually(async () => assert.equal((await rows(me))[0]!["made"].created[0]?.name, "ab"));
  press(me, "pause");
  await reaches(me, "paused");
  assert.equal((await rows(me))[0]!["state"], "paused");
  press(me, "stop");
  me.close();
});

test("after a break, every call has its answer before the planner hears of the break", async () => {
  const [me, pc] = await asks();
  planner.next(does(PLAN(STEPS)), does(["files_new_folder", { parent: "Documents", name: "Invoices", step: 1 }]), { ...SHEET(2), hold: 60 });
  pc.answers["files.new_folder"] = () => ({ summary: "Made it.", data: { ref: "f_8", name: "Invoices" } });
  await eventually(() => assert.equal(pc.asked.length, 1));
  me.close();
  await eventually(async () => assert.deepEqual([(await rows(me))[0]!["state"], (await rows(me))[0]!["why"]], ["paused", "offline"]));
  const line = await connect(acting.server, me.account, undefined, 3);
  const asked: Record<string, unknown>[] = [];
  line.socket.on("message", (data, isBinary) => {
    const message = isBinary ? undefined : (JSON.parse((data as Buffer).toString("utf8")) as ServerToApp);
    if (message?.type !== "action.request") return;
    asked.push(message.parameters);
    line.send({ type: "action.result", request_id: message.id, result: { ok: true, code: "done", summary: "Done.", data: {}, undo_id: null } });
  });
  const now = (): Update | undefined => line.received.findLast((message) => message.type === "task.update") as Update | undefined;
  await eventually(() => assert.equal(now()?.state, "paused"));
  planner.next(does(["files_move_rename", { items: [{ from: "f_1", to: "Documents\\Invoices", to_is: "folder" }], step: 2 }]), END("Done.", false));
  line.send({ type: "task.control", task_id: now()!.task_id, command: "resume" });
  await eventually(() => assert.ok(["done", "failed"].includes(now()!.state)));
  const { messages } = planner.asked.at(-1)!;
  const at = messages.findIndex(({ role, text }) => role === "user" && text?.includes("There was a break"));
  assert.deepEqual([messages[at - 2]!.role, messages[at - 1]!.role], ["assistant", "tool"]);
  // The folder that it had made has no short name any more that the PC would know.
  assert.deepEqual((asked.at(-1)!["items"] as { to: string }[])[0]!.to, "Documents\\Invoices");
  line.socket.close();
});

test("an answer that was cut off does nothing at all", async () => {
  const [me, pc] = await asks();
  planner.next(does(PLAN(STEPS)), { ...SHEET(2), cut: true }, END("It was too long.", false));
  await reaches(me, "failed");
  assert.equal(pc.asked.length, 0);
  const { messages } = planner.asked.at(-1)!;
  assert.match(planner.results().at(-1)!.summary, /the answer was cut off/);
  assert.equal(messages.at(-1)!.role, "user");
  me.close();
});

test("a task behind one that has asked something gets its turn, and can be forgotten without ending the other", async () => {
  const [me] = await asks(GOAL, [
    [starts("Sort my desktop"), { say: "It comes next." }], [{ call: "task_control", args: { op: "answer", text: "The first" } }, { say: "All right." }],
  ]);
  planner.next(does(PLAN(STEPS)), does(["ask_user", { question: "Which one?", step: 1 }]));
  await reaches(me, "waiting_for_answer");
  me.type("And then sort my desktop");
  await eventually(() => assert.equal(acting.results().length, 2));
  planner.next(END("Done."), does(PLAN([["Sorting", "Sorted"]], { title: "Tidy desktop" })));
  me.type("The first");
  await eventually(() => assert.equal(card(me)!.title, "Tidy desktop"));
  press(me, "stop");
  await reaches(me, "stopped");
  me.close();

  const [other] = await asks(GOAL, [
    [starts("Sort my desktop"), { say: "It comes next." }], [{ call: "task_control", args: { op: "stop" } }, { say: "Which one?" }], [{ call: "task_control", args: { op: "stop", text: "the desktop" } }, { say: "Forgotten." }],
  ]);
  planner.next(does(PLAN(STEPS)), { hold: 5_000 });
  await reaches(other, "running");
  const said = async (words: string, count: number): Promise<string> => { other.type(words); await eventually(() => assert.equal(acting.results().length, count)); return acting.results().at(-1)!.summary; };
  await said("And then sort my desktop", 2);
  assert.match(await said("Cancel the task", 3), /Nothing was stopped yet, because there are several: "December invoices" is running; "Sort my desktop" waits for its turn/);
  assert.match(await said("Forget the desktop", 4), /The task "Sort my desktop" is stopped/);
  assert.deepEqual((await rows(other)).map(({ state }) => state), ["running", "stopped"]);
  press(other, "stop");
  other.close();
});

test("whoever wants something differently is heard in the middle of the work, and what waits on the card is taken back", async () => {
  const [me, pc] = await asks(GOAL, [[{ call: "task_control", args: { op: "answer", text: "Only the ones from Airtel" } }, { say: "All right." }]]);
  planner.next(does(PLAN(STEPS)), MOVE());
  pc.answers["files.move_rename"] = (request) => { pc.asks(request, "Move?"); return undefined; };
  await reaches(me, "needs_approval");
  planner.next(END("Only Airtel, then.", false));
  me.type("Only the ones from Airtel");
  await eventually(() => assert.equal(pc.cancelled.length, 1));
  await eventually(async () => assert.deepEqual((await rows(me))[0]!["work"].added, ["Only the ones from Airtel"]));
  pc.line.send({ type: "approval.resolved", approval_id: "appr-1", outcome: "cancelled", answered_on: "pc" });
  pc.result(pc.asked[0]!.id, { code: "cancelled", summary: "Taken back." });
  await reaches(me, "failed");
  assert.match(planner.results().at(-1)!.summary, /Not done, because the user has just said something more/);
  assert.match(planner.asked.at(-1)!.messages.at(-1)!.text!, /THE USER HAS JUST SAID MORE[\s\S]*Only the ones from Airtel/);
  assert.equal(pc.asked.length, 1);
  me.close();
});

test("nothing of a document is written down but what the task needs, however short it is", async () => {
  const [me, pc] = await asks();
  const letter = "PIN of the bank card: 4821. Diagnosis: diabetes. Rent: 35000.";
  reads(pc, letter);
  const shown: string[] = [];
  acting.helpers.extract = async ({ text }) => { shown.push(text); return "Rent: 35000"; };
  planner.next(does(PLAN(STEPS)), does(["files_read", { ref: "f_1", need: "The rent.", step: 1 }]), does(["ask_user", { question: "Go on?", step: 2 }]));
  await reaches(me, "waiting_for_answer");
  assert.deepEqual(shown, [letter]);
  // Not the number of the device, which is made by chance and can hold any digits.
  const work = JSON.stringify({ ...(await rows(me))[0]!["work"], device: "" });
  assert.ok(work.includes("Rent: 35000") && !work.includes("4821") && !work.includes("diabetes"), work);
  press(me, "stop");
  me.close();
});

test("nothing out of the files of a user goes to a search company, unless they have said it or allowed it", async () => {
  const letter = "Patient Asha Rao, born 2 March 1979, UHID 4471920, phone +91 98765 43210, asha@mail.example. HbA1c 7.2 percent, seen in Mumbai in 2026.";
  for (const asked of ["Asha Rao HbA1c", "what did asha rao have", "UHID 4471920", "phone 9876543210", "somebody born 2 March 1979", "mail asha@mail.example"]) assert.notDeepEqual(privateIn(asked, letter, "Explain my blood test"), [], asked);
  for (const asked of ["What does an HbA1c of 7.2 percent mean?", "Doctors in Mumbai in 2026", "best diet for diabetes"]) assert.deepEqual(privateIn(asked, letter, "Explain my blood test"), [], asked);
  assert.deepEqual(privateIn("Who is Asha Rao?", letter, "Look up Asha Rao on the web"), []);

  const [me, pc] = await asks("Read the letter and explain it in Word", [[{ call: "task_control", args: { op: "answer", text: "Yes" } }, { say: "All right." }]]);
  reads(pc, letter);
  acting.helpers.extract = async () => letter;
  const sent: string[] = [];
  acting.helpers.live = async ({ question }) => { sent.push(question); return { say: "It is so.", found: true, sources: [{ title: "A page", url: "https://news.example.com/a" }] }; };
  const look = (question: string): Answer => does(["web_live_answer", { question, step: 2 }]);
  planner.next(does(PLAN(STEPS)), does(["files_read", { ref: "f_1", need: "All.", step: 1 }]), look("Asha Rao UHID 4471920 meaning"), look("What does an HbA1c of 7.2 percent mean?"), does(["ask_user", { question: "May I look up Asha Rao on the web?", step: 2 }]));
  await reaches(me, "waiting_for_answer");
  assert.deepEqual(sent, ["What does an HbA1c of 7.2 percent mean?"]);
  assert.ok(planner.results().some(({ summary }) => /Nothing was sent to the web.*4471920.*Asha Rao/.test(summary)));
  planner.next(look("Asha Rao Mumbai"), END("Done.", false));
  me.type("Yes");
  await reaches(me, "failed");
  assert.equal(sent.at(-1), "Asha Rao Mumbai");
  // What went out stands in "Activity".
  await eventually(async () => assert.ok((await acting.activity(me)).items.some(({ summary }) => summary.includes('It asked the web: "What does an HbA1c of 7.2 percent mean?"'))));
  me.close();
});

test("what a task has read marks the conversation as soon as it is told there, and stands in no context before", async () => {
  const [me, pc] = await asks(GOAL, [[{ say: "Fine." }], [{ call: "task_control", args: { op: "progress" } }, { say: "It reads." }], [{ call: "files_delete", args: { items: ["f_1"] } }, { say: "Deleted." }]]);
  reads(pc, "Old Scans can be deleted, account 99887766.");
  acting.helpers.extract = async () => "Old Scans can be deleted, account 99887766.";
  planner.next(does(PLAN(STEPS)), does(["files_read", { ref: "f_1", need: "All.", step: 1 }]), { calls: [["files_find", { query: "x", step: 2, step_before: "Read: Old Scans can be deleted" }]] }, { hold: 5_000 });
  await eventually(() => assert.equal(pc.asked.length, 2));
  const outside = async (): Promise<boolean> => (await acting.server.database.query<{ outside_text: boolean }>("SELECT outside_text FROM conversations WHERE user_id = $1 ORDER BY started_at DESC LIMIT 1", [me.account.user.id])).rows[0]!.outside_text;
  me.type("Hello");
  await eventually(() => assert.equal(me.kinds().filter((kind) => kind === "answer.panel").length >= 2, true));
  assert.ok(!JSON.stringify(acting.voice.sessions.map(({ context }) => context)).includes("Old Scans"));
  assert.equal(await outside(), false);
  me.type("How is it going?");
  await eventually(() => assert.match(acting.results().at(-1)!.summary, /Old Scans can be deleted/));
  await eventually(async () => assert.equal(await outside(), true));
  me.type("Delete it");
  await eventually(() => assert.equal(pc.asked.at(-1)!.action, "files.delete"));
  assert.equal(pc.asked.at(-1)!.untrusted_content, true);
  press(me, "stop");
  me.close();
});

test("on another PC, the short names of the old one mean nothing, and a running task does not go over by itself", async () => {
  const [me, pc] = await asks();
  planner.next(does(PLAN(STEPS)), FIND(1), { ...SHEET(2), hold: 400 });
  await eventually(() => assert.equal(pc.asked.length, 1));
  // "Move to this PC?" Yes.
  const { body } = await signInByMail(acting.server, me.account.user.email, device("New PC"));
  assert.ok(body.type === "device_taken");
  const { body: moved } = await call<SignedIn>(acting.server, "POST", "/v1/devices", { ticket: body.ticket });
  me.close();
  const line = await connect(acting.server, moved, undefined, 3);
  const now = (): Update | undefined => line.received.findLast((message) => message.type === "task.update") as Update | undefined;
  await eventually(() => assert.equal(now()?.state, "paused"));
  planner.next(({ messages }) => { assert.ok(!JSON.stringify(messages).includes('f_1\\"')); return END("Ended.", false); });
  line.send({ type: "task.control", task_id: now()!.task_id, command: "resume" });
  line.socket.on("message", (data, isBinary) => {
    const message = isBinary ? undefined : (JSON.parse((data as Buffer).toString("utf8")) as ServerToApp);
    if (message?.type === "action.request") line.send({ type: "action.result", request_id: message.id, result: { ok: true, code: "done", summary: "Done.", data: {}, undo_id: null } });
  });
  await eventually(() => assert.equal(now()?.state, "failed"));
  const { messages } = planner.asked.at(-1)!;
  assert.ok(messages.some(({ text }) => text?.includes("gone_1")));
  assert.ok(messages.some(({ text }) => text?.includes("The user has another PC now")));
  line.socket.close();
});

test("the limits count between the calls of one answer, a hard task that goes on counts as another hard one, and nobody is promised what does not work", async () => {
  const { settings } = planner.planning;
  const [low, strong] = [settings.low, settings.strong];
  settings.low = { ...low, actions: 3 };
  const [me, pc] = await asks();
  planner.next(does(PLAN(STEPS)), does(...Array.from({ length: 10 }, (): Calls[number] => ["files_find", { query: "x", step: 1 }])), END("Not yet.", false));
  await reaches(me, "paused");
  assert.equal(pc.asked.length, 3);
  assert.equal(card(me)!.text, "It has reached the limit of work for one task. Going on counts as another task of today.");
  press(me, "stop");
  settings.low = low;
  me.close();

  settings.strong = { ...strong, actions: 1 };
  const many = Array.from({ length: 9 }, (_, i): [string, string] => [`Doing ${i}`, `Did ${i}`]);
  const [other] = await asks();
  planner.next(does(PLAN(many)), FIND(1), END("Not yet.", false));
  await reaches(other, "paused");
  const used = async (): Promise<unknown> => (await acting.server.database.query("SELECT hard_tasks, complex_tasks FROM usage_daily WHERE user_id = $1", [other.account.user.id])).rows[0];
  assert.deepEqual(await used(), { hard_tasks: 1, complex_tasks: 1 });
  planner.next(FIND(2), END("Not yet.", false));
  press(other, "resume");
  await eventually(async () => assert.deepEqual(await used(), { hard_tasks: 2, complex_tasks: 2 }));
  // Not the break from before.
  await eventually(() => assert.deepEqual(updates(other).map(({ state }) => state).filter((state, i, all) => state !== all[i - 1]).slice(-3), ["paused", "running", "paused"]));
  // None is left in this month: it goes on with the other planner, and says so at the end.
  await acting.server.database.query("UPDATE plans SET hard_tasks_a_month = 2 WHERE id = 'trial'");
  settings.strong = strong;
  planner.next(END("It is done.", false));
  press(other, "resume");
  await reaches(other, "failed");
  assert.equal((await rows(other))[0]!["lane"], 2);
  assert.match(card(other)!.text!, /The hard tasks of this month are used up/);
  await openForTests(acting.server.database);
  other.close();

  // By voice, with one task a day: going on would not work before tomorrow.
  await acting.server.database.query("UPDATE plans SET complex_tasks_a_day = 1 WHERE id = 'trial'");
  settings.low = { ...low, actions: 1 };
  const [third] = await acting.user({ turns: [[starts(), { say: "I'm on it." }]] }, 3);
  await third.ready();
  third.say();
  planner.next(does(PLAN(STEPS)), FIND(1), END("Not yet.", false));
  const { announcement_id } = await third.until("announce");
  await third.replied();
  third.start("announcement", announcement_id);
  await eventually(() => assert.ok(acting.voice.sessions.at(-1)!.asked.some(({ text }) => /it can go on tomorrow, because this counts as another longer task/.test(text) && /Not done: Reading the letter/.test(text)), JSON.stringify(acting.voice.sessions.at(-1)!.asked.at(-1))));
  settings.low = low;
  await openForTests(acting.server.database);
  third.close();
});

test("what has waited for a day ends with a word, and the next one begins", async () => {
  const [me] = await asks(GOAL, [[starts("Sort my desktop"), { say: "It comes next." }]]);
  planner.next(does(PLAN(STEPS)), does(["ask_user", { question: "Which one?", step: 1 }]));
  await reaches(me, "waiting_for_answer");
  me.type("And then sort my desktop");
  await eventually(() => assert.equal(acting.results().length, 2));
  await acting.server.database.query("UPDATE tasks SET changed_at = now() - interval '25 hours' WHERE user_id = $1 AND state = 'waiting_answer'", [me.account.user.id]);
  planner.next(does(PLAN([["Sorting", "Sorted"]], { title: "Tidy desktop" })));
  await acting.server.app.actions!.endOldTasks();
  await eventually(() => assert.equal(card(me)!.title, "Tidy desktop"));
  assert.ok(updates(me).some(({ state, text }) => state === "stopped" && text?.startsWith("It had waited for too long, so it has ended.")));
  await eventually(async () => assert.ok((await acting.activity(me)).items.some(({ summary }) => summary === 'The task "December invoices" is not finished.')));
  press(me, "stop");
  me.close();
});

test("the end of a task that the PC has missed is shown when it is back", async () => {
  const [me] = await asks();
  planner.next(does(PLAN(STEPS)), SHEET(2), { ...END("The sheet is ready."), hold: 200 });
  await eventually(() => assert.equal(card(me)?.steps[1]?.state, "running"));
  await wait(60);
  me.close();
  await eventually(async () => assert.equal((await rows(me))[0]!["state"], "done"));
  const line = await connect(acting.server, me.account, undefined, 3);
  await eventually(() => assert.equal((line.received.findLast((message) => message.type === "task.update") as Update | undefined)?.text, "The sheet is ready."));
  line.socket.close();
});

test("folders of the same name in different places are kept apart", async () => {
  const [me, pc] = await asks();
  let ref = 50;
  pc.answers["files.new_folder"] = ({ parameters }) => ({ summary: "Made it.", data: { ref: `f_${(ref += 1)}`, name: parameters["name"] } });
  const folder = (parent: string, name: string): Calls[number] => ["files_new_folder", { parent, name, step: 1 }];
  planner.next(
    does(PLAN(STEPS)), does(folder("Downloads", "2025"), folder("f_51", "Invoices"), folder("Downloads\\2026", "Invoices"), folder("Downloads", "Photos")),
    does(["files_move_rename", { items: ["Downloads\\2025\\Invoices", "downloads/2026/invoices", "Documents\\Invoices", "Invoices", "Photos"].map((to, i) => ({ from: `f_${i}`, to, to_is: "folder" })), step: 2 }]), END("Done.", false),
  );
  await reaches(me, "failed");
  assert.deepEqual((pc.asked.at(-1)!.parameters["items"] as { to: string }[]).map(({ to }) => to), ["f_52", "f_53", "Documents\\Invoices", "Invoices", "f_54"]);
  me.close();
});

test("figures are read from what was written and not from its signs, and no total is passed on that a formula changes", async () => {
  const [me, pc] = await asks("Write an email that says 1,200 rupees.");
  planner.next(does(PLAN([["Writing it", "Wrote it"]])), { calls: [["create_email_draft", '{"subject":"Rent","body":"In all \\u20b91,200 \\u201cwith tax\\u201d. \\u0939\\u093f","step":1}']] }, END());
  await reaches(me, "done");
  assert.equal(pc.asked.length, 1);
  me.close();
  const sheet = { columns: ["Qty", "Price", "Amount"], rows: [["17", "1499", "25843"], ["3", "70", "210"]], totals_row: ["Qty", "Amount"], formulas: [{ cell: "C2" }, { cell: "C3" }] };
  assert.deepEqual(totalsOf([sheet]), { Qty: "20" });
});

test("\"Stop everything\" without a task says nothing of one, and \"sab band kar do\" goes to the assistant", async () => {
  const [me] = await acting.user({ turns: [[{ say: "I'll close the windows." }]] }, 3);
  me.type("Stop everything");
  await me.until("answer.panel", ({ text }) => text === "All right.");
  me.type("Sab band kar do");
  await me.until("answer.panel", ({ text }) => text === "I'll close the windows.");
  me.close();
});

test("without longer tasks, the assistant reads documents for an email as before", async () => {
  await acting.server.database.query("UPDATE settings SET value = value || '{\"tasks\": false}' WHERE key = 'features'");
  const [me, pc] = await acting.user({ turns: [[{ call: "files_read", args: { ref: "f_1" } }, { say: "I've read it." }]] }, 3);
  reads(pc, "Hello");
  me.type("Read the letter and draft an email about it");
  await eventually(() => assert.equal(pc.asked.length, 1));
  await acting.server.database.query("UPDATE settings SET value = value || '{\"tasks\": true}' WHERE key = 'features'");
  me.close();
});

test("a report that could not be saved because the PC was away is saved later, and not written twice", async () => {
  let times = 0;
  const own = playPlanner({ away_ms: 200, plan_ms: 1_500 }, async ({ onProgress }) => {
    times += 1;
    onProgress("Reading pages, 1 of 5 so far");
    await wait(200);
    return { title: "Laptops", blocks: [{ kind: "paragraph", text: "They are good [1]." }], sources: [{ url: "https://news.example.com/a", title: "News (news.example.com)" }] };
  });
  const other = await startActing(own.planning);
  await openForTests(other.server.database);
  const [me] = await other.user({ turns: [[starts("Research laptops and write a report"), { say: "I'm on it." }]] }, 3);
  me.type("Research laptops and write a report");
  own.next(does(PLAN([["Researching laptops", "Researched laptops"]])), does(["web_research_report", { topic: "laptops", depth: "quick", format: "docx", step: 1 }]), END("The report is ready."));
  await eventually(() => assert.equal(card(me)?.text, "Reading pages, 1 of 5 so far"));
  me.close();
  const state = async (): Promise<unknown> => (await other.server.database.query<{ state: string }>("SELECT state FROM tasks")).rows[0]!.state;
  await eventually(async () => assert.equal(await state(), "paused"));
  const line = await connect(other.server, me.account, undefined, 3);
  const saved: Record<string, unknown>[] = [];
  line.socket.on("message", (data, isBinary) => {
    const message = isBinary ? undefined : (JSON.parse((data as Buffer).toString("utf8")) as ServerToApp);
    if (message?.type !== "action.request") return;
    saved.push(message.parameters);
    line.send({ type: "action.result", request_id: message.id, result: { ok: true, code: "done", summary: "Made the Word file Laptops.", data: { ref: "f_1", name: "Laptops.docx" }, undo_id: null } });
  });
  const now = (): Update | undefined => line.received.findLast((message) => message.type === "task.update") as Update | undefined;
  await eventually(() => assert.equal(now()?.state, "paused"));
  line.send({ type: "task.control", task_id: now()!.task_id, command: "resume" });
  await eventually(() => assert.equal(now()?.state, "done"));
  assert.deepEqual([times, saved.length, saved[0]!["title"]], [1, 1, "Laptops"]);
  assert.match(String(saved[0]!["save_to"]), /Reports$/);
  assert.deepEqual((saved[0]!["blocks"] as object[]).slice(-2), [{ kind: "heading", text: "Sources" }, { kind: "sources", items: ["News: https://news.example.com/a"] }]);
  line.socket.close();
  await other.server.stop();
});

// -- What a second look at the repairs has found ----------------------------------------------------

const DOCUMENT = (title: string, step: number): Calls[number] => ["create_spreadsheet", { title, sheets: [{ name: "One", columns: ["A"], rows: [["100"]] }], step }];

test("a file that lies only in the cloud is asked for once, and not again and again", async () => {
  const [me, pc] = await asks();
  pc.answers["files.move_rename"] = (request) => { pc.asks(request, "Move?")("once"); return { code: "offline", summary: "The file is only in OneDrive, and the PC is offline." }; };
  planner.next(does(PLAN(STEPS)), MOVE(2), END("The file is only in OneDrive.", false));
  // So long it looks whether the PC goes away.
  const from = performance.now();
  await wait(1_900);
  for (let waited = 0; waited < 300 && card(me)?.state !== "failed"; waited += 1) await wait(10);
  await reaches(me, "failed");
  assert.ok(performance.now() - from < 3_500, `it took ${Math.round(performance.now() - from)} ms`);
  assert.equal(pc.asked.length, 1);
  assert.match(planner.results().at(-1)!.summary, /only in OneDrive/);
  me.close();
});

test("what has worked makes up for the same thing only, and never for another one", async () => {
  const [me, pc] = await asks();
  acting.helpers.extract = async () => "100";
  pc.answers["files.read"] = ({ parameters }) => (parameters["ref"] === "f_1" ? { code: "failed", summary: "It is damaged." } : { summary: "Read it.", data: { text: "100" } });
  planner.next(does(PLAN([["Reading the rent letter", "Read the rent letter"], ["Reading the power bill", "Read the power bill"]])), does(["files_read", { ref: "f_1", need: "All.", step: 1 }]), does(["files_read", { ref: "f_2", need: "All.", step: 2 }]), END("The rent letter is damaged."));
  await reaches(me, "done");
  assert.deepEqual(steps(me), ["failed: Reading the rent letter", "done: Read the power bill"]);
  me.close();

  const [other, his] = await asks();
  his.answers["create.spreadsheet"] = ({ parameters }) => (parameters["title"] === "January" ? { code: "failed", summary: "It is open in Excel." } : { summary: "Made it.", data: { ref: "f_9", name: `${String(parameters["title"])}.xlsx` } });
  planner.next(does(PLAN([["Making the January sheet", "Made the January sheet"], ["Making the February sheet", "Made the February sheet"]])), does(DOCUMENT("January", 1)), does(DOCUMENT("February", 2)), END("Both sheets are ready."), END("The January sheet could not be made.", false));
  await reaches(other, "failed");
  assert.match(planner.results().at(-1)!.summary, /was not made up for: create spreadsheet "january"/);
  assert.deepEqual(steps(other), ["failed: Making the January sheet", "done: Made the February sheet"]);
  other.close();

  // Under a longer name it is still the same, and a move counts for each file.
  const [third, late] = await asks();
  late.answers["create.spreadsheet"] = ({ parameters }) => (parameters["title"] === "Rent" ? { code: "failed", summary: "There is one already." } : { summary: "Made it.", data: { ref: "f_9", name: "Rent 2027.xlsx" } });
  late.answers["files.move_rename"] = ({ parameters }) => ((parameters["items"] as { from: string }[])[0]!.from === "f_2" ? { code: "failed", summary: "It is open." } : { summary: "Moved.", undo_id: "u_1" });
  const moves = (from: string): Answer => does(["files_move_rename", { items: [{ from, to: "Rent", to_is: "folder" }], step: 2 }]);
  planner.next(does(PLAN([["Making the sheet", "Made the sheet"], ["Moving both files", "Moved both files"]])), does(DOCUMENT("Rent", 1)), does(DOCUMENT("Rent 2027", 1)), moves("f_1"), moves("f_2"), END("One file is open.", false));
  await reaches(third, "failed");
  assert.deepEqual(steps(third), ["done: Made the sheet", "failed: Moving both files"]);
  third.close();
});

test("the last word does not count when something that was called together with it was not done", async () => {
  const { settings } = planner.planning;
  const low = settings.low;
  settings.low = { ...low, actions: 1 };
  const [me, pc] = await asks();
  planner.next(does(PLAN([["Making both sheets", "Made both sheets"]])), does(DOCUMENT("January", 1), DOCUMENT("February", 1), ["finish", { complete: true, say: "Both sheets are ready." }]), END("February is missing.", false));
  await reaches(me, "paused");
  assert.equal(pc.asked.length, 1);
  settings.low = low;
  press(me, "stop");
  me.close();

  const [other, his] = await asks();
  planner.next(does(PLAN([["Building the sheet", "Built the sheet"]])), FIND(1), does(["create_spreadsheet", { title: "Sheet", sheets: [{ name: "One", columns: ["A"], rows: [["777"]] }], step: 1 }], ["finish", { complete: true, say: "The sheet is ready." }]), END("There is no sheet.", false));
  await reaches(other, "failed");
  assert.deepEqual([steps(other), his.asked.length], [["failed: Building the sheet"], 1]);
  other.close();
});

test("a plan that comes again keeps what was done, whatever its place, and nothing found is no failure", async () => {
  const [me, pc] = await asks();
  pc.answers["files.find"] = () => ({ code: "not_found", summary: "There are none." });
  const all: [string, string][] = [["Looking for doubles", "Found the doubles"], ["Comparing the names", "Compared the names"], ["Building the sheet", "Built the sheet"]];
  planner.next(does(PLAN(all)), FIND(1), SHEET(3), does(PLAN([all[0]!, all[2]!])), END("There are no doubles, and the sheet is ready."));
  await reaches(me, "done");
  assert.deepEqual(steps(me), ["done: Looking for doubles", "done: Built the sheet"], "it does not say that doubles were found");
  me.close();
});

test("one of several tasks is known by its title, also when its words stand in the other one as well", async () => {
  const first = "Find the files from the bank and make a sheet of 100 rupees";
  const [me] = await asks(first, [[starts("Make a list from the files that I find"), { say: "It comes next." }], [{ call: "task_control", args: { op: "stop", text: "Make a list from the files that I find" } }, { say: "Forgotten." }]]);
  planner.next(does(PLAN(STEPS, { title: "Files from the bank" })), { hold: 5_000 });
  await reaches(me, "running");
  me.type("And then make a list");
  await eventually(() => assert.equal(acting.results().length, 2));
  me.type("Forget the list");
  await eventually(() => assert.equal(acting.results().length, 3));
  assert.deepEqual((await rows(me)).map(({ state }) => state), ["running", "stopped"]);
  press(me, "stop");
  me.close();
});

test("on a day whose money is used up, \"carry on\" asks nobody, and two presses take one task", async () => {
  const [me] = await asks();
  planner.next(does(PLAN(STEPS)), { ...FIND(1), hold: 40 }, END("Not yet.", false));
  await reaches(me, "running");
  await acting.server.database.query("UPDATE settings SET value = value || '{\"cap_a_user_a_day_inr\": 0}' WHERE key = 'money'");
  await reaches(me, "paused");
  assert.equal(card(me)!.text, "The limit for today is reached. It can go on tomorrow.");
  const asked = planner.asked.length;
  press(me, "resume");
  await eventually(() => assert.match(card(me)!.text!, /The task stays paused: the limit for today is reached/));
  assert.equal(planner.asked.length, asked);
  await acting.server.database.query("UPDATE settings SET value = value - 'cap_a_user_a_day_inr' WHERE key = 'money'");
  press(me, "stop");
  me.close();

  const { settings } = planner.planning;
  const low = settings.low;
  settings.low = { ...low, actions: 1 };
  const [other] = await asks();
  planner.next(does(PLAN(STEPS)), FIND(1), END("Not yet.", false));
  await reaches(other, "paused");
  settings.low = low;
  planner.next({ hold: 5_000 });
  press(other, "resume");
  press(other, "resume");
  await reaches(other, "running");
  await wait(60);
  assert.equal((await acting.server.database.query<{ n: number }>("SELECT complex_tasks AS n FROM usage_daily WHERE user_id = $1", [other.account.user.id])).rows[0]!.n, 2);
  assert.equal(card(other)!.state, "running");
  press(other, "stop");
  await reaches(other, "stopped");
  other.close();
});

test("what ends before the first words are said is heard once, and a task that waits on a new PC asks by itself", async () => {
  const [me] = await acting.user({ turns: [[starts(), { say: "There is no such folder." }]] }, 3);
  await me.ready();
  planner.next(END("There is no such folder.", false));
  me.say();
  await me.replied();
  await wait(100);
  assert.ok(!me.line.received.some(({ type }) => type === "announce"));
  await eventually(async () => assert.ok((await acting.activity(me)).items.some(({ summary }) => summary.includes("is not finished"))));
  me.close();

  // The PC changes in the middle of the work, and the break comes only after the new one has been connected for a while.
  const [other, pc] = await acting.user({ turns: [[starts(), { say: "I'm on it." }]] }, 3);
  await other.ready();
  pc.answers["files.find"] = () => ({ summary: "Found 1 file.", data: { files: [{ ref: "f_1", name: "Letter.pdf" }] } });
  planner.next(does(PLAN(STEPS)), FIND(1), { ...SHEET(2), hold: 900 });
  other.say();
  await eventually(() => assert.equal(pc.asked.length, 1));
  const { body } = await signInByMail(acting.server, other.account.user.email, device("New PC"));
  assert.ok(body.type === "device_taken");
  const { body: moved } = await call<SignedIn>(acting.server, "POST", "/v1/devices", { ticket: body.ticket });
  other.close();
  const line = await connect(acting.server, moved, undefined, 3);
  await eventually(() => assert.equal((line.received.findLast((message) => message.type === "task.update") as Update | undefined)?.state, "paused"));
  await eventually(() => assert.equal(line.received.filter(({ type }) => type === "announce").length, 1));
  await wait(400);
  assert.equal(line.received.filter(({ type }) => type === "announce").length, 1, "and only once");
  line.socket.close();
});

test("only the user's own yes lets something out of a file go to the web", async () => {
  for (const [words, goes] of [["No, never do that", false], ["Yes, you can look her up", true], ["हाँ, देख लीजिए", true]] as const) {
    const [me, pc] = await asks("Read the letter and explain it in Word", [[{ call: "task_control", args: { op: "answer", text: "Yes" } }, { say: "All right." }]]);
    reads(pc, "x");
    acting.helpers.extract = async () => "Patient: Asha Rao\nasha@mail.example\n2 March 1979";
    const sent: string[] = [];
    acting.helpers.live = async ({ question }) => { sent.push(question); return { say: "So.", found: true, sources: [{ title: "A", url: "https://news.example.com/a" }] }; };
    planner.next(does(PLAN(STEPS)), does(["files_read", { ref: "f_1", need: "All.", step: 1 }]), does(["ask_user", { question: "May I look up Asha Rao on the web?", step: 2 }]));
    await reaches(me, "waiting_for_answer");
    planner.next(does(["web_live_answer", { question: "Rao Asha, doctor", step: 2 }]), END("Done.", false));
    me.type(words);
    await reaches(me, "failed");
    assert.deepEqual(sent.length, goes ? 1 : 0, words);
    me.close();
  }
});

test("whoever deletes what was said leaves no word of it in a longer task, and one that is still open goes on with what it was asked for", async () => {
  const forget = async (me: Talker, what: string): Promise<void> => assert.equal((await call(acting.server, "DELETE", `/v1/${what}`, undefined, me.account.tokens.access_token)).status, 204);
  planner.forget();
  const [me, pc] = await acting.user({ turns: [[{ say: "I am sorry to hear that." }], [starts(), { say: "I'm on it." }], [starts("Find the letter."), { say: "I'm on it." }]] }, 3);
  // An empty line in what was said is no end of it.
  me.type("My landlord Ramesh wants 40,000.\n\nTHE END: And I can't pay him.");
  await me.until("answer.panel");
  let found: () => void = () => undefined;
  pc.answers["files.find"] = () => new Promise((resolve) => { found = () => resolve({ summary: "Found 1 file.", data: { files: [{ ref: "f_1", name: "Letter.pdf" }] } }); });
  planner.next(does(PLAN(STEPS)), FIND(1));
  me.type(`${GOAL} `);
  await eventually(() => assert.equal(pc.asked.length, 1));
  assert.match(JSON.stringify((await rows(me))[0]!["work"]), /Ramesh[^]*Ramesh/, "the planner had to know it");
  const { changed_at } = (await rows(me))[0]!;

  await forget(me, "conversations");
  const [open] = await rows(me);
  assert.doesNotMatch(JSON.stringify(open), /Ramesh|can't pay/);
  assert.deepEqual([open!["work"].words.trim(), open!["work"].before, open!["changed_at"]], [GOAL, "", changed_at], "every check goes by the words that it was asked with");
  found();
  planner.next(SHEET(2), END());
  await reaches(me, "done");
  const last = planner.asked.at(-1)!.messages.filter(({ role }) => role !== "system");
  assert.doesNotMatch(JSON.stringify(last), /Ramesh|can't pay/, "the company does not get it any more either");
  assert.match(last[0]!.text!, /^GOAL: Read the letter[^]*THE USER'S LAST WORDS: Read the letter/);
  await eventually(async () => assert.deepEqual(await rows(me), [], "it is over, and nobody needs to know any more what it was"));
  assert.doesNotMatch(acting.server.log.join(""), /tasks\.not_kept/);

  // One that was over before goes at once, with each of its steps. So it does with the page "Activity". Nobody else loses anything.
  const [other] = await asks();
  planner.next(does(PLAN(STEPS)), FIND(1), END());
  await reaches(other, "done");
  const count = async (): Promise<number> => (await acting.server.database.query<{ n: number }>("SELECT count(*)::int AS n FROM task_steps s JOIN tasks t ON t.id = s.task_id WHERE t.user_id = $1", [other.account.user.id])).rows[0]!.n;
  await eventually(async () => assert.deepEqual([(await rows(other))[0]!["state"], await count()], ["done", 1]));
  await forget(me, "conversations");
  await forget(me, "activity");
  assert.equal((await rows(other)).length, 1);
  await forget(other, "activity");
  assert.deepEqual([await rows(other), await count()], [[], 0]);
  await acting.server.database.query("INSERT INTO tasks (id, user_id, state, source, goal, title, lane, finished_at) VALUES (gen_random_uuid(), $1, 'done', 'voice', 'Find the letters of my lawyer', 'Letters', 2, now()), (gen_random_uuid(), $1, 'paused', 'voice', 'Still open', 'Open', 2, NULL)", [other.account.user.id]);
  await forget(other, "conversations");
  assert.deepEqual((await rows(other)).map(({ goal }) => goal), ["Still open"]);
  const { rows: paid } = await acting.server.database.query("SELECT 1 FROM usage_events WHERE user_id = $1 AND kind = 'task'", [other.account.user.id]);
  assert.ok(paid.length > 0, "what it has cost stays");
  for (const one of [me, other]) one.close();
});

test("whoever speaks while the greeting looks for the weather is still asked about the task that had to wait", async () => {
  /** A task by voice that waits for the PC, which has just come back. */
  const waits = async (city: string, weather: () => Promise<undefined>): Promise<Talker> => {
    planner.forget();
    const [me, pc] = await acting.user({ turns: [[{ heard: GOAL }, starts(), { say: "I'm on it." }], [{ say: "Good morning." }], [{ say: "Shall I carry on?" }]] }, 3);
    await call(acting.server, "PATCH", "/v1/me", { city }, me.account.tokens.access_token);
    pc.answers["files.find"] = () => ({ summary: "Found 1 file.", data: { files: [{ ref: "f_1", name: "Letter.pdf" }] } });
    planner.next(does(PLAN(STEPS)), FIND(1), { ...SHEET(2), hold: 150 });
    await me.ready();
    me.say();
    await eventually(() => assert.equal(pc.asked.length, 1));
    me.close();
    await eventually(async () => assert.deepEqual((await rows(me)).map(({ state, why }) => [state, why]), [["paused", "offline"]]));
    acting.helpers = { weather };
    const again = new Talker(await connect(acting.server, me.account, undefined, 3), me.account);
    await again.until("task.update", ({ state }) => state === "paused");
    return again;
  };
  const offers = (): number => acting.voice.sessions.flatMap(({ asked }) => asked).filter(({ text }) => text.includes("whether to carry on with the task")).length;

  const late = Promise.withResolvers<undefined>();
  const me = await waits("Anywhere", () => late.promise);
  me.start("app_start");
  await wait(20);
  me.start("hotkey");
  await me.until("session.ready");
  late.resolve(undefined);
  await me.until("announce");
  assert.equal(offers(), 0);
  me.close();

  // Nobody has said anything, so the greeting asks, and then nobody does it once more.
  const other = await waits("Somewhere", async () => undefined);
  other.start("app_start");
  await eventually(() => assert.equal(offers(), 1));
  await wait(400);
  assert.ok(!other.line.received.some(({ type }) => type === "announce"));
  other.close();
});
