import type { ActionResult, Settings as UserSettings } from "../../../shared/generated/typescript/protocol.ts";
import type { Desk, Outcome } from "../actions/desk.ts";
import { onlyLooks, TOOLS } from "../actions/catalogue.ts";
import { plainAddress } from "../actions/address.ts";
import { tongue } from "../actions/helpers.ts";
import { cut, done, needsApproval, not } from "../actions/results.ts";
import type { Log } from "../lib/log.ts";
import { isHindi } from "../voice/language.ts";
import type { ProviderUsage } from "../voice/provider.ts";
import type { Call } from "../voice/services.ts";
import { fill, NAMES_OF_THINGS, taskInstructions } from "./words.ts";
import { NoPlanner, type Planner } from "./planner.ts";
import type { Research } from "./research.ts";
import { isHard } from "./router.ts";
import type { Lane, TaskSettings } from "./settings.ts";
import { isActive, isOver, type Step, type Task, type Why } from "./store.ts";
import { notToAdd, plainly, totalsOf, unknownFigures, workOut } from "./sums.ts";
import { OWN, toolsFor } from "./tools.ts";

/** What the rest of the server does for a task. */
export interface RunParts {
  desk: Pick<Desk, "run">;
  planner: Planner;
  research: Research;
  settings: TaskSettings;
  log: Log;
  /** What the planner has to know about the user. */
  about(userId: string): Promise<{ settings: UserSettings; facts: string[] }>;
  /** Writes down where the task is. */
  save(task: Task): Promise<void>;
  did(task: Task, action: string, summary: string, state: string): Promise<void>;
  /** The state has changed, so the card does. `text` is what there is to read beside the steps. */
  show(task: Task, text?: string): void;
  /** Takes one of the tasks for the stronger planner, if the plan of the user has one left. */
  takeHard(userId: string): Promise<boolean>;
  capReached(userId: string): Promise<boolean>;
  /** Writes down what was paid, and says how much that is. */
  pay(task: Task, company: string, usage: ProviderUsage): Promise<number>;
  isHere(userId: string): boolean;
  /** Something that the user has to hear. */
  tell(task: Task, what: Told, text: string): void;
}
export type Told = "asks" | "approval" | "waits" | "over";

/** What the one who has asked for the task hears first. */
export type Begun = { say: string; note?: string } | { asks: string } | { waits: string };

/** So long the assistant waits before it says that there is a question on the card. Whoever looks at it has answered by then. */
const SAID_AFTER_MS = 4_000;
/** So often somebody looks whether the PC is back. */
const LOOKS_MS = 500;
/** A planner that only talks is reminded so often. */
const TALKS = 2;
/** What one answer may hold: a report, or the moves of 200 files. */
const MOST_TOKENS = 12_000;
/** A list of 200 files has about 20,000 letters. What is longer would only push everything else out. */
const LONGEST_RESULT = 26_000;
/** These can be done again without any harm. */
const HARMLESS = new Set(["files_find", "files_read", "files_new_folder", "web_live_answer", "web_research_report", "pc_status"]);
/** What makes something that the user can open afterwards. */
const MAKES = new Set(["create_spreadsheet", "create_document", "create_note", "files_new_folder", "web_research_report"]);

/** One task, from its plan to its end (11.3). */
export class Run {
  readonly task: Task;
  readonly #parts: RunParts;
  /** Resolves when the plan is there, or when it is clear that none comes for now. */
  readonly begun = Promise.withResolvers<Begun>();
  /** Ends what is going on: a question to the planner, or one on the card. */
  #stop = new AbortController();
  #wants: "pause" | "stop" | undefined;
  #takeBack: (() => void) | undefined;
  #since: number | undefined;
  #tools: ReturnType<typeof toolsFor>;
  /** Everything that is running now. Whoever carries the task on waits for its end first. */
  #working: Promise<void> | undefined;
  /** For what is paid at the same time as something else. */
  #paying: Promise<unknown> = Promise.resolve();
  #talks = 0;
  #warned = false;
  #awaySince: number | undefined;

  constructor(task: Task, parts: RunParts) {
    this.task = task;
    this.#parts = parts;
    this.#tools = toolsFor(`${task.work.words}\n${task.work.before}`, tongue(isHindi(task.work.words)));
    this.begun.promise.catch(() => undefined);
  }

  // -- From outside -----------------------------------------------------------------------------

  /** Begins, or goes on from where it was. */
  go(): Promise<void> {
    const before = this.#working ?? Promise.resolve();
    this.#working = before.then(() => this.#run());
    return this.#working;
  }

  /** The user wants a break. What the PC is doing now, it brings to its end. */
  async pause(why: Why = "asked"): Promise<void> {
    if (!isActive(this.task)) return;
    this.#wants = "pause";
    this.#halt();
    if (this.task.state === "waiting_answer") await this.#pauseNow(why);
    await this.#working;
  }

  /** The user does not want it any more. It is over at once, whatever the PC is still bringing to its end. */
  async stop(): Promise<void> {
    if (isOver(this.task)) return;
    this.#wants = "stop";
    await this.#end("stopped", this.soFar());
    this.#halt();
    this.begun.resolve({ waits: this.task.result ?? "" });
  }

  /** The server stops. Everything is written down, and the next one goes on from here. */
  async leave(): Promise<void> {
    this.#wants = "pause";
    this.#leaves = true;
    this.#halt();
    await this.#working;
    await this.#paying.catch(() => undefined);
  }
  #leaves = false;

  #halt(): void {
    this.#stop.abort(new Error("The task is paused"));
    this.#takeBack?.();
  }

  /** The user has answered the question of the task. */
  answer(text: string): void {
    const { work } = this.task;
    const open = this.#open()[0];
    if (this.task.state !== "waiting_answer" || !open) return;
    work.messages.push({ role: "tool", callId: open.id, text: JSON.stringify(done("The user has answered.", { answer: cut(text, 1_000) })) });
    delete work.question;
    this.task.state = "running";
    this.#parts.show(this.task);
    void this.go();
  }

  /** What was done and what was not, in words of the server. */
  soFar(): string {
    const { plan } = this.task;
    const was = plan.filter(({ state }) => state === "done").map(({ label }) => label);
    if (was.length === 0) return "Nothing was done yet.";
    return was.length === plan.length ? "All of it was done." : `${was.length} of ${plan.length} steps ${was.length === 1 ? "was" : "were"} done: ${was.join("; ")}.`;
  }

  // -- The work ---------------------------------------------------------------------------------

  async #run(): Promise<void> {
    const { task } = this;
    if (isOver(task)) return;
    this.#stop = new AbortController();
    this.#wants = undefined;
    Object.assign(task, { state: "running", why: null });
    this.#since = performance.now();
    try {
      this.#parts.show(task);
      await this.#parts.save(task);
      while (task.state === "running" && !this.#wants) await this.#next();
    } catch (error) {
      if (this.#wants) { /* It was broken off. */ }
      else if (error instanceof NoPlanner) await this.#pauseNow("outage");
      else {
        this.#parts.log.error({ err: error, task: task.id }, "tasks.failed");
        await this.#end("failed", `Something went wrong on the server. ${this.soFar()}`).catch(() => undefined);
      }
    }
    this.#count();
    this.#since = undefined;
    if (this.#wants === "pause" && !isOver(task) && task.state !== "paused") {
      // A new server goes on by itself, so for it the task is still running.
      if (this.#leaves) await this.#parts.save(task).catch(() => undefined);
      else await this.#pauseNow("asked");
    }
    if (this.#wants === "stop") await this.#parts.save(task).catch(() => undefined);
    this.begun.resolve({ waits: task.result ?? this.soFar() });
  }

  /** The time in which it waits for the user does not count (9.4). */
  #count(): void {
    if (this.#since === undefined) return;
    this.task.workedMs += performance.now() - this.#since;
    this.#since = performance.now();
  }

  get #lane(): Lane { return this.task.lane === 3 ? this.#parts.settings.strong : this.#parts.settings.low; }

  /** The calls of the last answer that have no result yet. */
  #open(): Call[] {
    const { messages } = this.task.work;
    const at = messages.findLastIndex((message) => message.role === "assistant");
    const last = messages[at];
    if (last?.role !== "assistant") return [];
    const answered = new Set(messages.slice(at + 1).map((message) => (message.role === "tool" ? message.callId : "")));
    return (last.calls ?? []).filter(({ id }) => !answered.has(id));
  }

  async #next(): Promise<void> {
    const open = this.#open()[0];
    if (open) return this.#do(open);
    if (await this.#isSpent()) return this.#lastWord();
    await this.#think();
    await this.#parts.save(this.task);
  }

  /** Whether one of the limits is reached (9.4). */
  async #isSpent(): Promise<boolean> {
    this.#count();
    await this.#paying;
    const { task, task: { work: { from } } } = this;
    const { actions, minutes, cost_inr: cost } = this.#lane;
    return task.actions - from.actions >= actions || task.workedMs - from.workedMs >= minutes * 60_000 || task.costInr - from.costInr >= cost || this.#parts.capReached(task.userId);
  }

  /** A limit is reached. If everything is done by now, only the last words are missing. Otherwise the task pauses, and nothing more is done. */
  async #lastWord(): Promise<void> {
    const { work } = this.task;
    const before = work.messages.length;
    work.messages.push({ role: "user", text: "The limit of this task is reached, so no other tool can be called. If everything that the goal asks for is done, call finish with complete = true now. If something is missing, call finish with complete = false." });
    await this.#think();
    const [last] = this.#open();
    if (last?.name === OWN.finish.name && (JSON.parse(last.arguments) as { complete?: unknown }).complete === true && !this.#tools.wrongWith(last.name, JSON.parse(last.arguments))) return this.#do(last);
    work.messages.splice(before);
    return this.#pauseNow("limit");
  }

  async #think(): Promise<void> {
    const { task, task: { work } } = this;
    const { settings, facts } = await this.#parts.about(task.userId);
    const { instructions, context } = taskInstructions({ settings, facts, language: tongue(isHindi(work.words)), actions: this.#lane.actions, documents: this.#parts.settings.documents, now: new Date() });
    const { text, calls, cut: isCut, thinking, model } = await this.#parts.planner({
      planners: this.#lane.planners, session: task.id, messages: [{ role: "system", text: instructions }, { role: "system", text: context }, ...work.messages], tools: this.#tools.tools, most: MOST_TOKENS, signal: this.#stop.signal,
      spent: (company, usage) => this.#pay(company, usage),
    });
    // Ids of our own, because some models use one twice, or none.
    const named = calls.map((call, i) => ({ ...call, id: `call_${work.messages.length}_${i}`, arguments: isJson(call.arguments) ? call.arguments : "{}", ...(isJson(call.arguments) ? {} : { broken: true }) }));
    if (named.length > 0) work.messages.push({ role: "assistant", text: text.trim() || null, calls: named.map(({ broken: _, ...call }) => call), thinking, by: model });
    for (const { id, broken } of named as (Call & { broken?: true })[]) if (broken) this.#result(id, not("failed", "Nothing was done, because the parameters are no JSON. Call it again."));
    if (named.length > 0 && !isCut) { this.#talks = 0; return; }
    if (isCut) {
      const why = "Your last call was longer than an answer can be, so nothing of it was done. Do it in smaller parts.";
      work.messages.push({ role: "user", text: why });
      work.size.failures += 1;
      return this.#mayRise();
    }
    this.#talks += 1;
    if (text.trim()) work.messages.push({ role: "assistant", text: text.trim(), by: model });
    if (this.#talks > TALKS) return this.#end("failed", this.soFar());
    work.messages.push({ role: "user", text: task.plan.length ? "Nobody reads this. Go on with the next tool, or call finish." : "Nobody reads this. Call the tool plan." });
  }

  #pay(company: string, usage: ProviderUsage): void {
    const { task } = this;
    this.#paying = this.#paying.then(() => this.#parts.pay(task, company, usage)).then((inr) => { task.costInr += inr; }, (err: unknown) => this.#parts.log.error({ err }, "usage.not_written"));
  }

  #result(callId: string, { ok, code, summary, data }: ActionResult): void {
    const all = JSON.stringify({ ok, code, summary, data });
    this.task.work.messages.push({ role: "tool", callId, text: all.length <= LONGEST_RESULT ? all : JSON.stringify({ ok, code, summary, data: { beginning: JSON.stringify(data).slice(0, LONGEST_RESULT), cut: "This is only the beginning." } }) });
  }

  /** One call of the planner. */
  async #do(call: Call): Promise<void> {
    const { task, task: { work } } = this;
    const parameters = JSON.parse(call.arguments) as Record<string, unknown>;
    const back = (result: ActionResult): Promise<void> => { this.#result(call.id, result); return this.#parts.save(task); };
    const wrong = this.#tools.wrongWith(call.name, parameters);
    if (wrong) {
      work.size.failures += 1;
      await this.#mayRise();
      return back(not("failed", `Nothing was done, because the parameters do not fit: ${wrong}.`));
    }
    if (call.name === OWN.plan.name) return this.#plan(call, parameters as unknown as PlanGiven);
    if (call.name === OWN.sum.name) return back(sums((parameters as unknown as { sums: { what: string; expression: string }[] }).sums));
    if (task.plan.length === 0 && call.name !== OWN.ask.name && call.name !== OWN.finish.name) return back(not("failed", "Nothing was done. Call plan first."));
    const { step, step_before: before, need, ...rest } = parameters as { step?: number; step_before?: string; need?: string; [name: string]: unknown };
    this.#goTo(step, before);
    if (call.name === OWN.ask.name) return this.#ask(String((rest as { question: string }).question));
    if (call.name === OWN.finish.name) return this.#finish(call, rest as unknown as { complete: boolean; say: string });
    // It was asked before the server was started anew.
    if (work.begun === call.id && !HARMLESS.has(call.name)) {
      delete work.begun;
      return back(not("timeout", "There was a break while this was being done, so it is not known whether it was done. Look before you do it again."));
    }
    if (call.name === "files_read" && work.size.documents >= this.#parts.settings.documents) return back(not("not_supported", `A task reads at most ${this.#parts.settings.documents} documents, and that many were read. Go on with what you have, and say at the end which ones are missing.`));
    const words = call.name === "create_spreadsheet" ? notToAdd(rest["sheets"] as Parameters<typeof notToAdd>[0]) : [];
    if (words.length > 0) return back(not("failed", `Nothing was made: ${words.map((one) => `"${one}"`).join(", ")} can't be added up. totals_row names the headings of the columns with numbers, and each of them exactly as in columns.`));
    const unknown = WRITES.has(call.name) ? unknownFigures(call.arguments, this.#known()) : [];
    // The second time it may stand: a price list from memory is the planner's own, and it was told.
    if (unknown.length > 0 && !this.#doubted.has(unknown.join())) {
      this.#doubted.add(unknown.join());
      return back(not("failed", `Nothing was made, because these figures stand in no result and not in the goal: ${unknown.slice(0, 10).join(", ")}. Copy figures exactly, and work out sums with calculate. Then call it again.`));
    }
    await this.#act(call, call.name === "files_move_rename" ? this.#intoOurFolders(rest) : rest, need);
  }
  /** Figures of which the planner was told that nobody knows them. */
  readonly #doubted = new Set<string>();

  /** Everything that has come from the user or from a result. What the planner has written itself proves nothing. */
  #known(): string[] {
    const { work, goal } = this.task;
    return [goal, work.words, work.before, ...work.messages.flatMap(({ role, text }) => (role === "tool" && text?.startsWith('{"ok":true') ? [text] : []))];
  }

  /** "Documents" is the folder that this task has made in Downloads, and not the one of Windows. */
  #intoOurFolders(parameters: Record<string, unknown>): Record<string, unknown> {
    const { folders } = this.task.work;
    const items = parameters["items"] as { from: string; to: string; to_is: string }[];
    return { ...parameters, items: items.map((one) => (one.to_is === "folder" ? { ...one, to: folders[one.to.trim().replaceAll("/", "\\").split("\\").at(-1)!.toLowerCase()] ?? one.to } : one)) };
  }

  /** The card shows how far it is. What the planner says about the step before is more than what it had planned. */
  #goTo(step: number | undefined, before: string | undefined): void {
    const { plan, work } = this.task;
    const to = Math.min(Math.max(step ?? work.step, 1), plan.length);
    if (plan.length === 0) return;
    if (to > work.step) {
      const last = plan[work.step - 1];
      // Some planners say the same once more at the next step.
      const isNew = before?.trim() && !plan.some(({ label, done: was }, i) => i !== work.step - 1 && (label === before.trim() || was === before.trim()));
      if (last && last.state === "running" && isNew) last.done = cut(before!, 120);
      for (const one of plan.slice(0, to - 1)) settle(one);
    }
    // Back to an earlier one: something was forgotten.
    work.step = to;
    const now = plan[to - 1]!;
    if (now.state !== "skipped") now.state = "running";
    if (to > work.step) work.size.failures = 0;
    this.#parts.show(this.task);
  }

  async #plan(call: Call, { title, say, steps, documents, sources, written_pages: writtenPages }: PlanGiven): Promise<void> {
    const { task, task: { work } } = this;
    const isNew = task.plan.length === 0;
    task.title = cut(title, 60) || task.title;
    // What is done stays done, also if the planner has written it anew.
    task.plan = steps.slice(0, 20).map(({ label, done: was }, i): Step => {
      const old = task.plan[i];
      return old && old.state !== "waiting" && i < work.step - 1 ? old : { label: cut(label, 120), done: cut(was, 120), state: "waiting" };
    });
    work.step = Math.min(Math.max(work.step, 1), task.plan.length);
    task.plan[work.step - 1]!.state = "running";
    Object.assign(work.size, { steps: steps.length, sources, writtenPages, documents: Math.max(work.size.documents, isNew ? documents : 0) });
    // From here on, only those that were really read count.
    const note = isHard(work.size, this.#parts.settings.hard) ? await this.#rise() : undefined;
    work.size.documents = isNew ? 0 : work.size.documents;
    this.#result(call.id, done("The plan stands. Begin with the first step that is not done."));
    await this.#parts.save(task);
    this.#parts.show(task);
    this.begun.resolve({ say, ...(note ? { note } : {}) });
  }

  /** Something has shown that the task is hard. It gets the stronger planner, if the user has one (9.3). */
  async #mayRise(): Promise<void> {
    if (isHard(this.task.work.size, this.#parts.settings.hard)) await this.#rise();
  }

  async #rise(): Promise<string | undefined> {
    const { task } = this;
    if (task.hard) return undefined;
    task.hard = true;
    const { settings: { strong } } = this.#parts;
    if (!(await this.#parts.takeHard(task.userId))) return "weaker";
    task.lane = 3;
    task.work.size.failures = 0;
    this.#parts.log.info({ task: task.id, count: strong.actions }, "tasks.hard");
    return undefined;
  }

  async #ask(question: string): Promise<void> {
    const { task, task: { work } } = this;
    work.question = cut(question, 300);
    this.#count();
    task.state = "waiting_answer";
    await this.#parts.save(task);
    this.#parts.show(task, work.question);
    // Whoever has just asked for the task hears it as the answer.
    if (this.#hasBegun || task.plan.length > 0) this.#parts.tell(task, "asks", work.question);
    this.begun.resolve({ asks: work.question });
  }
  #hasBegun = false;
  /** Whoever has asked for it does not wait any longer. */
  goesOnAlone(): void { this.#hasBegun = true; }

  async #finish(call: Call, { complete, say }: { complete: boolean; say: string }): Promise<void> {
    const { task, task: { plan, work } } = this;
    if (complete && work.failed.length > 0 && !this.#warned) {
      // It says that all is well, and something has not worked. Nobody may hear that (7.6).
      this.#warned = true;
      this.#result(call.id, not("failed", `This has not worked and was not made up for: ${work.failed.join(", ")}. Do it now, or call finish with complete = false and say truthfully what was not done.`));
      return this.#parts.save(task);
    }
    const unknown = unknownFigures(say, this.#known());
    if (unknown.length > 0 && !this.#doubted.has("say")) {
      this.#doubted.add("say");
      this.#result(call.id, not("failed", `These figures stand in no result: ${unknown.join(", ")}. Work them out with calculate, or leave them out. Then call finish again.`));
      return this.#parts.save(task);
    }
    // What the user did not want is no failure, and neither is what depended on it.
    const refused = plan.some(({ state }) => state === "skipped");
    const ok = work.failed.length === 0 && (complete || refused);
    for (const one of plan) {
      if (one.state === "waiting" && !complete) { if (ok) one.state = "skipped"; }
      else settle(one, ok ? "done" : "failed");
    }
    await this.#end(ok ? "done" : "failed", this.#onlyKnown(say));
    this.#parts.tell(task, "over", task.result!);
  }

  /** A sentence with a figure that nobody knows is not said. */
  #onlyKnown(say: string): string {
    const known = this.#known();
    const kept = say.replace(/\s+/g, " ").trim().split(/(?<=[.!?।])\s+/).filter((sentence) => unknownFigures(sentence, known).length === 0).join(" ");
    return kept || this.soFar();
  }

  // -- Actions ----------------------------------------------------------------------------------

  async #act(call: Call, parameters: Record<string, unknown>, need: string | undefined): Promise<void> {
    const { task, task: { work } } = this;
    if (!(await this.#isHere())) return;
    work.begun = call.id;
    await this.#parts.save(task);
    const outcome = call.name === "web_research_report" ? await this.#report(parameters as { topic: string; depth: string; format: string }) : await this.#onThePc(call.name, parameters, need);
    const ended = await this.#itsEnd(outcome);
    // The next server finds out what has come of it.
    if (!ended || this.#leaves) return;
    const { result, outside, sources = [] } = ended;
    // The PC has gone in the middle of it. It is done again when it is back, if that does no harm.
    if (result.code === "offline" && !this.#parts.isHere(task.userId)) return;
    delete work.begun;
    task.actions += 1;
    if (outside) task.outside = true;
    work.links.push(...sources.map(({ url }) => plainAddress(url)));
    if (call.name === "files_read" && result.ok) {
      work.size.documents += 1;
      work.size.pages = Math.max(work.size.pages, parseInt(String(result.data["length"] ?? ""), 10) || 0);
    }
    this.#keep(call.name, result);
    const totals = call.name === "create_spreadsheet" && result.ok ? totalsOf(parameters["sheets"] as Parameters<typeof totalsOf>[0]) : {};
    const step = task.plan[work.step - 1];
    const refused = result.code === "denied" || result.code === "cancelled";
    if (refused && step) step.state = "skipped";
    if (result.ok) work.size.failures = 0;
    else if (FAILURES.has(result.code)) work.size.failures += 1;
    await this.#parts.did(task, call.name.replace("_", "."), cut(result.summary, 300), result.code);
    await this.#mayRise();
    const note = refused ? " Leave this step and everything that depends on it, and do the rest. Do not ask for it again." : work.size.failures >= this.#parts.settings.hard.failures ? " It has failed more than once. Leave it, do what does not depend on it, and then call finish with complete = false." : "";
    this.#result(call.id, { ...result, summary: result.summary + note, data: { ...result.data, ...(Object.keys(totals).length ? { totals } : {}) } });
    await this.#parts.save(task);
    this.#parts.show(task);
  }

  /** What has not worked and what was made up for it, and what the user can open or undo at the end. */
  #keep(tool: string, { ok, code, data, undo_id: undo }: ActionResult): void {
    const { made, work } = this.task;
    const looks = onlyLooks(TOOLS.find(({ name }) => name === tool) ?? { looks: true }, data);
    if (!looks) {
      if (ok) work.failed = work.failed.filter((one) => one !== nameOf(tool));
      // What the user did not want is no failure, and a question is none either.
      else if (code !== "denied" && code !== "cancelled" && code !== "needs_choice" && !work.failed.includes(nameOf(tool))) work.failed.push(nameOf(tool));
    }
    if (!ok) return;
    if (undo) made.undo.unshift(undo);
    if (tool === "files_new_folder" && typeof data["ref"] === "string" && typeof data["name"] === "string") work.folders[data["name"].toLowerCase()] = data["ref"];
    const { ref, name } = data;
    if (MAKES.has(tool) && typeof ref === "string" && typeof name === "string" && !made.created.some((one) => one.ref === ref)) {
      const one = { ref, name: cut(name, 200), is_folder: tool === "files_new_folder" };
      // What was written is worth more than the folder in which something lies.
      if (one.is_folder) made.created.push(one);
      else made.created.splice(made.created.findIndex(({ is_folder }) => is_folder) >>> 0, 0, one);
    }
  }

  #onThePc(tool: string, parameters: Record<string, unknown>, need: string | undefined): Promise<Outcome> {
    const { task: { work, outside, id, userId } } = this;
    return this.#parts.about(userId).then(({ settings: { time_zone: timeZone, city, hindi_script } }) => this.#parts.desk.run({
      userId, timeZone, city, conversationId: id, taskId: id, source: "task", tool, parameters, words: work.words, before: work.before, replied: "", roman: hindi_script === "roman", outside, links: new Set(work.links),
      ...(need === undefined ? {} : { need }), spent: (_kind, company, usage) => this.#pay(company, usage), signal: this.#stop.signal,
    }));
  }

  /** Waits for what the user has to approve, or what takes long. Nothing if it was taken back for a break. */
  async #itsEnd(outcome: Outcome): Promise<Outcome | undefined> {
    const { task } = this;
    if (!outcome.later) return outcome;
    if (!needsApproval(outcome.result)) return { ...outcome, ...(await outcome.later) };
    const step = task.plan[task.work.step - 1];
    this.#count();
    this.#since = undefined;
    task.state = "waiting_approval";
    if (step) step.state = "needs_approval";
    this.#takeBack = outcome.cancel;
    // The break was wanted while the question was on its way.
    if (this.#wants) outcome.cancel?.();
    const said = setTimeout(() => this.#parts.tell(task, "approval", outcome.question ?? ""), SAID_AFTER_MS);
    await this.#parts.save(task);
    this.#parts.show(task);
    const told = await outcome.later;
    const wasOpen = outcome.waits?.() ?? false;
    clearTimeout(said);
    this.#takeBack = undefined;
    this.#since = performance.now();
    if (step) step.state = "running";
    const { code } = told.result;
    if (wasOpen && (code === "timeout" || (this.#wants && code === "cancelled"))) {
      // Nobody has said no. So it is asked again when the task goes on.
      delete task.work.begun;
      if (!isOver(task)) task.state = "running";
      if (!this.#wants) await this.#pauseNow("no_answer");
      return undefined;
    }
    if (!isOver(task)) task.state = "running";
    return { ...outcome, ...told };
  }

  /** Waits a moment for a PC that is away. False if the task has to. */
  async #isHere(): Promise<boolean> {
    const { userId } = this.task;
    for (this.#awaySince ??= performance.now(); !this.#parts.isHere(userId); await new Promise((resolve) => setTimeout(resolve, LOOKS_MS))) {
      if (this.#wants) return false;
      if (performance.now() - this.#awaySince < this.#parts.settings.away_ms) continue;
      this.#awaySince = undefined;
      await this.#pauseNow("offline");
      return false;
    }
    this.#awaySince = undefined;
    return true;
  }

  async #report({ topic, depth, format }: { topic: string; depth: string; format: string }): Promise<Outcome> {
    const { task, task: { work } } = this;
    // A full report is hard (9.3). Without the stronger planner, it gets as many sources as the limit of a usual task can pay for.
    if (depth === "full") {
      work.size.sources = Math.max(work.size.sources, this.#parts.settings.research.full);
      await this.#mayRise();
    }
    const { settings: { time_zone } } = await this.#parts.about(task.userId);
    const { now } = NAMES_OF_THINGS(new Date(), time_zone);
    const report = await this.#parts.research({
      topic, full: depth === "full" && task.lane === 3, now, language: REPORT_IN_HINDI.test(`${work.words}\n${topic}`) ? "Hindi in Devanagari letters" : "English", planners: this.#lane.planners, session: task.id, signal: this.#stop.signal,
      spent: (company, usage) => this.#pay(company, usage), onProgress: (text) => this.#parts.show(task, text),
    });
    if (!report) return { result: not("failed", "The web did not bring enough for a report, so none was written.") };
    const { title, blocks, sources } = report;
    const all = [...blocks, { kind: "heading", text: "Sources" }, { kind: "sources", items: sources.map(({ title: name, url }) => `${name}: ${url}`) }];
    const saved = await this.#onThePc("create_document", { format, title, blocks: all, save_to: fill("Documents\\{product}\\Reports") }, undefined);
    const { result } = saved;
    if (!result.ok) return saved;
    const begins = blocks.flatMap(({ text, kind }) => (kind === "paragraph" && text ? [text] : [])).join(" ");
    return { ...saved, outside: true, sources, result: { ...result, data: { ...result.data, sources: sources.length, outside_text: cut(begins, 1_200), from: "the web" } } };
  }

  // -- Breaks and the end -----------------------------------------------------------------------

  async #pauseNow(why: Why): Promise<void> {
    const { task } = this;
    Object.assign(task, { state: "paused", why });
    const step = task.plan[task.work.step - 1];
    if (step?.state === "needs_approval") step.state = "running";
    await this.#parts.save(task);
    this.#parts.show(task);
    if (why !== "asked" && why !== "offline") this.#parts.tell(task, "waits", this.soFar());
    this.begun.resolve({ waits: this.soFar() });
  }

  async #end(state: "done" | "failed" | "stopped", result: string): Promise<void> {
    const { task } = this;
    this.#count();
    Object.assign(task, { state, why: null, result: cut(result, 600) });
    for (const one of task.plan) if (one.state === "running" || one.state === "needs_approval") one.state = state === "done" ? "done" : "waiting";
    await this.#paying;
    await this.#parts.save(task);
    this.#parts.show(task);
  }
}

/** Here, a figure that nobody knows would do harm for a long time. */
const WRITES = new Set(["create_spreadsheet", "create_document", "create_email_draft", "create_note"]);
const sums = (all: { what: string; expression: string }[]): ActionResult => {
  const worked = all.slice(0, 40).map(({ what, expression }) => { try { return { what, is: plainly(workOut(expression)) }; } catch (error) { return { what, problem: (error as Error).message }; } });
  const wrong = worked.filter((one) => "problem" in one).length;
  return wrong === worked.length ? not("failed", "None of it could be worked out.", { sums: worked }) : done(wrong ? "Some of it could not be worked out." : "Worked out.", { sums: worked });
};

interface PlanGiven { title: string; say: string; steps: { label: string; done: string }[]; documents: number; sources: number; written_pages: number }

const FAILURES: ReadonlySet<string> = new Set(["failed", "timeout", "not_supported"]);
const REPORT_IN_HINDI = /\bin hindi\b|hindi (?:me|mein)\b|हिंदी में|हिन्दी में/iu;
const isJson = (text: string): boolean => { try { const value: unknown = JSON.parse(text); return typeof value === "object" && value !== null; } catch { return false; } };
/** As a person calls it: "create spreadsheet". */
const nameOf = (tool: string): string => tool.replaceAll("_", " ");
/** A step is over. Its label says from now on what it has brought. */
const settle = (step: Step, state: "done" | "failed" = "done"): void => {
  if (step.state === "skipped" || step.state === "done" || step.state === "failed") return;
  if (state === "done") step.label = step.done;
  step.state = state;
};
