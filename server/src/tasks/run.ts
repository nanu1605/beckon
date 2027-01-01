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
import { agrees, privateIn } from "./private.ts";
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
  /** Whether the plan of the user has no such tasks at all. */
  hasNoHard(userId: string): Promise<boolean>;
  capReached(userId: string): Promise<boolean>;
  /** Writes down what was paid, and says how much that is. */
  pay(task: Task, company: string, usage: ProviderUsage): Promise<number>;
  /** The PC of the user that is connected now. */
  pcOf(userId: string): string | undefined;
  /** The PC is there, and the task has to ask whether to go on. */
  isBack(userId: string): void;
  /** One line for the page "Activity". */
  wrote(userId: string, result: ActionResult): void;
  /** Something that the user has to hear, unless `isHeard`: then it is only written down. */
  tell(task: Task, what: Told, text: string, isHeard?: boolean): void;
}
export type Told = "begins" | "asks" | "approval" | "waits" | "over" | "late";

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
/** An app that is being closed is gone by then. */
const GOES_MS = 2_000;
const IS_OWN: ReadonlySet<string> = new Set(Object.values(OWN).map(({ name }) => name));
/** What goes out to a search company. */
const TO_THE_WEB: Record<string, string[]> = { web_live_answer: ["question"], web_research_report: ["topic"], web_open: ["site"], web_search_play: ["query"] };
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
    const turn = (this.#turn += 1);
    this.#holds = false;
    // An error here belongs to this task alone. Nobody else may feel it.
    this.#working = before.then(() => this.#run(turn)).catch((err: unknown) => this.#parts.log.error({ err, task: this.task.id }, "tasks.not_kept"));
    return this.#working;
  }

  /** Counts how often it was carried on. What is left of the time before makes room for the newest. */
  #turn = 0;
  /** The user has paused it since then, perhaps before its first step. */
  #holds = false;

  /** The user wants a break. What the PC is doing now, it brings to its end. */
  async pause(why: Why = "asked"): Promise<void> {
    if (!isActive(this.task)) return;
    this.#wants = "pause";
    this.#holds = true;
    this.#halt();
    if (this.task.state === "waiting_answer") await this.#pauseNow(why);
    await this.#working;
    // It was just about to go on.
    if (this.#holds && isActive(this.task)) await this.#pauseNow(why);
  }

  /** The user does not want it any more. It is over at once, whatever the PC is still bringing to its end: what comes of that, they hear later. */
  async stop(result = `${this.soFar()}${this.task.work.begun && this.task.state === "running" && this.#isAtThePc ? " What the PC has just begun, it still finishes." : ""}`): Promise<void> {
    if (isOver(this.task)) return;
    this.#wants = "stop";
    await this.#end("stopped", result);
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

  /**
   * The user has said more about it: the answer to its question, or that they want something differently (11.2). `words` are their own, which
   * count for what may be moved without asking, and not those of the model.
   */
  async add(text: string, words: string): Promise<void> {
    const { work } = this.task;
    work.words = `${work.words}\n${words}`.slice(-4_000);
    if (this.task.state === "waiting_answer") return this.#answer(text, words);
    work.added = [...(work.added ?? []), cut(text, 1_000)];
    // What the card asks may not be wanted any more.
    if (this.task.state === "waiting_approval") this.#takeBack?.();
    await this.#parts.save(this.task);
  }

  /** Written down at once. Whoever has handed it on lets the task go on. */
  async #answer(text: string, words: string): Promise<void> {
    const { work } = this.task;
    const open = this.#open()[0];
    if (!open) return;
    // Their own yes, and not one that the model has made of it.
    if (work.question && agrees(words)) work.agreed = `${work.agreed ?? ""}\n${work.question}`;
    work.messages.push({ role: "tool", callId: open.id, text: JSON.stringify(done("The user has answered.", { answer: cut(text, 1_000) })) });
    delete work.question;
    this.task.state = "running";
    this.#parts.show(this.task);
    await this.#parts.save(this.task);
  }

  /** It goes on at this PC. At another one than before, the short names of files mean others, and what was made is not there. */
  at(device: string): void {
    const { work, made } = this.task;
    if (work.device !== undefined && work.device !== device) {
      const foreign = (text: string): string => text.replace(/\bf_(\d+)\b/g, "gone_$1");
      work.messages = work.messages.map((message) => ({
        ...message, ...(message.text ? { text: foreign(message.text) } : {}), ...(message.role === "assistant" && message.calls ? { calls: message.calls.map((call) => ({ ...call, arguments: foreign(call.arguments) })) } : {}),
      }) as typeof message);
      Object.assign(made, { created: [], undo: [] });
    }
    work.device = device;
  }

  /** What was done and what was not, in words of the server. `all`: also what is left. */
  soFar(all = false): string {
    const { plan } = this.task;
    const was = plan.filter(({ state }) => state === "done").map(({ label }) => label);
    const left = plan.filter(({ state }) => state !== "done" && state !== "skipped").map(({ doing }) => doing);
    const rest = all && left.length > 0 ? ` Not done: ${left.join("; ")}.` : "";
    if (was.length === 0) return `Nothing was done yet.${rest}`;
    return was.length === plan.length ? "All of it was done." : `${was.length} of ${plan.length} steps ${was.length === 1 ? "was" : "were"} done: ${was.join("; ")}.${rest}`;
  }

  // -- The work ---------------------------------------------------------------------------------

  async #run(turn: number): Promise<void> {
    const { task } = this;
    // What was going on before can have paused it meanwhile, because the PC or the planner was away. Then it stays so, and another one may run.
    if (!isRunning(task) || this.#leaves || this.#holds || turn !== this.#turn) return;
    this.#stop = new AbortController();
    this.#wants = undefined;
    this.#since = performance.now();
    try {
      this.#parts.show(task);
      await this.#parts.save(task);
      while (task.state === "running" && !this.#wants && turn === this.#turn) await this.#next();
    } catch (error) {
      if (this.#wants) { /* It was broken off. */ }
      else if (error instanceof NoPlanner) await this.#pauseNow("outage");
      else {
        this.#parts.log.error({ err: error, task: task.id }, "tasks.failed");
        await this.#fail(`Something went wrong on the server. ${this.soFar()}`).catch(() => undefined);
      }
    }
    this.#count();
    this.#since = undefined;
    if (this.#wants === "pause" && turn === this.#turn && !isOver(task) && task.state !== "paused") {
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
    const { work } = this.task;
    const spent = open && IS_OWN.has(open.name) ? undefined : await this.#isSpent();
    // The user has paused or stopped it while that was looked up.
    if (this.#wants || isOver(this.task)) return;
    if (open) {
      // The user has just said that they want something differently. So nothing more is done before the planner has read it.
      const why = spent ? "the limit of this task is reached" : work.added?.length && !HARMLESS.has(open.name) ? "the user has just said something more. Read it first" : undefined;
      if (!why) return this.#do(open);
      this.#result(open.id, not("failed", `Not done, because ${why}.`));
      return this.#parts.save(this.task);
    }
    if (spent) return this.#lastWord(spent);
    if (work.note) {
      work.messages.push({ role: "user", text: work.note });
      delete work.note;
    }
    if (work.added?.length) {
      work.messages.push({ role: "user", text: `THE USER HAS JUST SAID MORE. It counts more than the goal: ${work.added.join("\n")}\nIf it changes what has to be done, call plan again.` });
      delete work.added;
    }
    await this.#think();
    await this.#parts.save(this.task);
  }

  /** Which of the limits is reached, if any (9.4, 12.7). */
  async #isSpent(): Promise<"limit" | "day" | undefined> {
    this.#count();
    await this.#paying;
    const { task, task: { work: { from } } } = this;
    const { actions, minutes, cost_inr: cost } = this.#lane;
    if (task.actions - from.actions >= actions || task.workedMs - from.workedMs >= minutes * 60_000 || task.costInr - from.costInr >= cost) return "limit";
    return (await this.#parts.capReached(task.userId)) ? "day" : undefined;
  }

  /** A limit is reached. If everything is done by now, only the last words are missing. Otherwise the task pauses, and nothing more is done. */
  async #lastWord(why: "limit" | "day"): Promise<void> {
    const { work } = this.task;
    const before = work.messages.length;
    work.messages.push({ role: "user", text: "The limit of this task is reached, so no other tool can be called. If everything that the goal asks for is done, call finish with complete = true now. If something is missing, call finish with complete = false." });
    await this.#think();
    // It has given up, or the user has stopped it meanwhile.
    if (isOver(this.task)) return;
    const [last] = this.#open();
    const isDone = last?.name === OWN.finish.name && (JSON.parse(last.arguments) as { complete?: unknown }).complete === true && !this.#tools.wrongWith(last.name, JSON.parse(last.arguments));
    if (isDone && work.failed.length === 0 && this.#untouched().length === 0) return this.#do(last);
    work.messages.splice(before);
    return this.#pauseNow(why);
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
      // Whatever of it was whole is not done either. Every call needs its answer before anything else may be said.
      for (const { id } of this.#open()) this.#result(id, not("failed", "Not done, because the answer was cut off."));
      work.beyond = true;
      const why = "Your last call was longer than an answer can be, so nothing of it was done. Do it in smaller parts.";
      work.messages.push({ role: "user", text: why });
      work.size.failures += 1;
      return this.#mayRise();
    }
    this.#talks += 1;
    if (text.trim()) work.messages.push({ role: "assistant", text: text.trim(), by: model });
    if (this.#talks > TALKS) return this.#fail(this.soFar());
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
    /** The server turns it down, so it is as little done as what the PC turns down. */
    const refuse = (result: ActionResult): Promise<void> => {
      // A tool that does not exist was no part of the plan either.
      if (!IS_OWN.has(call.name) && this.#tools.tools.some(({ name }) => name === call.name)) { this.#keep(call.name, parameters, result); this.#mark(call.name, parameters, result); }
      return back(result);
    };
    const wrong = this.#tools.wrongWith(call.name, parameters);
    if (wrong) {
      if (work.size.failures > 0) work.beyond = true;
      work.size.failures += 1;
      await this.#mayRise();
      return refuse(not("failed", `Nothing was done, because the parameters do not fit: ${wrong}.`));
    }
    if (call.name === OWN.plan.name) return this.#plan(call, parameters as unknown as PlanGiven);
    if (task.plan.length === 0 && call.name !== OWN.ask.name && call.name !== OWN.finish.name) return back(not("failed", "Nothing was done. Call plan first."));
    const { step, step_before: before, need, ...rest } = parameters as { step?: number; step_before?: string; need?: string; [name: string]: unknown };
    this.#goTo(step, before);
    if (call.name === OWN.sum.name) {
      const result = sums((rest as unknown as { sums: { what: string; expression: string }[] }).sums);
      this.#mark(call.name, rest, result);
      return back(result);
    }
    if (call.name === OWN.ask.name) return this.#ask(String((rest as { question: string }).question));
    if (call.name === OWN.finish.name) return this.#finish(call, rest as unknown as { complete: boolean; say: string });
    // It was asked before the server was started anew.
    if (work.begun === call.id && !HARMLESS.has(call.name)) {
      delete work.begun;
      return back(not("timeout", "There was a break while this was being done, so it is not known whether it was done. Look before you do it again."));
    }
    if (call.name === "files_read" && work.size.documents >= this.#parts.settings.documents) return back(not("not_supported", `A task reads at most ${this.#parts.settings.documents} documents, and that many were read. Go on with what you have, and say at the end which ones are missing.`));
    const secret = TO_THE_WEB[call.name]?.flatMap((name) => privateIn(String(rest[name] ?? ""), this.#fromFiles(), `${work.words}\n${work.before}\n${work.agreed ?? ""}`)) ?? [];
    if (secret.length > 0) return refuse(not("failed", `Nothing was sent to the web, because this stands in a file of the user and is nobody else's business: ${secret.slice(0, 5).join(", ")}. Ask again in general words, without names, numbers and dates of people. If the goal needs exactly this, ask the user first with ask_user, and name in the question what would be sent.`));
    const words = call.name === "create_spreadsheet" ? notToAdd(rest["sheets"] as Parameters<typeof notToAdd>[0]) : [];
    if (words.length > 0) return refuse(not("failed", `Nothing was made: ${words.map((one) => `"${one}"`).join(", ")} can't be added up. totals_row names the headings of the columns with numbers, and each of them exactly as in columns.`));
    const unknown = WRITES.has(call.name) ? unknownFigures(JSON.stringify(rest), this.#known()) : [];
    // The second time it may stand: a price list from memory is the planner's own, and it was told.
    if (unknown.length > 0 && !this.#doubted.has(unknown.join())) {
      this.#doubted.add(unknown.join());
      return refuse(not("failed", `Nothing was made, because these figures stand in no result and not in the goal: ${unknown.slice(0, 10).join(", ")}. Copy figures exactly, and work out sums with calculate. Then call it again.`));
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

  /** What has come out of the user's own files and their clipboard. */
  #fromFiles(): string {
    const { messages } = this.task.work;
    const reads = new Set(messages.flatMap((message) => (message.role === "assistant" ? (message.calls ?? []).filter(({ name }) => name === "files_read" || name === "clipboard").map(({ id }) => id) : [])));
    return messages.flatMap((message) => (message.role === "tool" && reads.has(message.callId) ? [String((JSON.parse(message.text) as ActionResult).data["outside_text"] ?? "")] : [])).join("\n");
  }

  /** "Documents" is the folder that this task has made in Downloads, and not the one of Windows. */
  #intoOurFolders(parameters: Record<string, unknown>): Record<string, unknown> {
    const { folders } = this.task.work;
    const ours = (to: string): string => {
      const path = pathOf(to);
      if (folders[path]) return folders[path];
      const same = path.includes("\\") ? [] : Object.entries(folders).filter(([one]) => one.split("\\").at(-1) === path);
      return same.length === 1 ? same[0]![1] : to;
    };
    const items = parameters["items"] as { from: string; to: string; to_is: string }[];
    return { ...parameters, items: items.map((one) => (one.to_is === "folder" ? { ...one, to: ours(one.to) } : one)) };
  }

  /** With the folder in which it lies, because "Invoices" can be made for every year. */
  #ourPath({ parent, name }: { parent?: unknown; name?: unknown }): string {
    const above = pathOf(String(parent ?? ""));
    const known = Object.entries(this.task.work.folders).find(([, ref]) => ref === above)?.[0] ?? above;
    return [known, pathOf(String(name ?? ""))].filter(Boolean).join("\\");
  }

  /** The card shows how far it is. What the planner says about the step before is more than what it had planned. */
  #goTo(step: number | undefined, before: string | undefined): void {
    const { plan, work } = this.task;
    const to = Math.min(Math.max(step ?? work.step, 1), plan.length);
    if (plan.length === 0 || isOver(this.task)) return;
    const last = plan[work.step - 1];
    // Some planners say the same once more at the next step.
    const isNew = before?.trim() && !plan.some(({ label, done: was }, i) => i !== work.step - 1 && (label === before.trim() || was === before.trim()));
    if (last && last.state === "running" && isNew && (to > work.step || step === undefined)) Object.assign(last, { done: cut(before!, 120), said: true });
    for (const [i, one] of plan.entries()) if (i !== to - 1) leave(one);
    // What failed at the step before says nothing about this one (9.3).
    if (to > work.step) work.size.failures = 0;
    // Back to an earlier one: something was forgotten.
    work.step = to;
    const now = plan[to - 1]!;
    if (now.state !== "skipped") become(now, "running");
    this.#parts.show(this.task);
  }

  async #plan(call: Call, { title, say, steps, documents, sources, written_pages: writtenPages }: PlanGiven): Promise<void> {
    const { task, task: { work } } = this;
    const isNew = task.plan.length === 0;
    // Later, a stranger's text could have a say in it, and the title stands in every conversation.
    if (isNew || !task.outside) task.title = cut(title, 60) || task.title;
    // What is done stays done when the plan comes once more. A step is known by its words, and only if they are new, by its place.
    const before = task.plan;
    const same = (one: Step, { label, done: was }: { label: string; done: string }): boolean => [one.doing, one.done, one.label].some((words) => words === cut(label, 120) || words === cut(was, 120));
    const fresh = steps.slice(0, 20).map((one): [typeof one, Step | undefined] => [one, before.find((old) => same(old, one))]);
    const taken = new Set(fresh.map(([, old]) => old));
    task.plan = fresh.map(([{ label, done: was }, known], i): Step => {
      const there = before[i];
      const old = known ?? (there && !taken.has(there) && i <= work.step - 1 ? there : undefined);
      return old && (old.state !== "waiting" || old.worked || old.failed) ? old : { label: cut(label, 120), doing: cut(label, 120), done: cut(was, 120), state: "waiting" };
    });
    const at = before[work.step - 1];
    const open = task.plan.findIndex(({ state }) => state === "waiting" || state === "running");
    work.step = at && task.plan.includes(at) ? task.plan.indexOf(at) + 1 : open >= 0 ? open + 1 : task.plan.length;
    for (const [i, one] of task.plan.entries()) if (i !== work.step - 1) leave(one);
    const now = task.plan[work.step - 1]!;
    if (now.state !== "skipped") become(now, "running");
    Object.assign(work.size, { steps: steps.length, sources, writtenPages, documents: Math.max(work.size.documents, isNew ? documents : 0) });
    // From here on, only those that were really read count.
    const note = isHard(work.size, this.#parts.settings.hard) ? await this.#rise() : undefined;
    work.size.documents = isNew ? 0 : work.size.documents;
    this.#result(call.id, done("The plan stands. Begin with the first step that is not done."));
    await this.#parts.save(task);
    this.#parts.show(task);
    // It was the turn of another one, or something had to be asked first. So nobody has heard yet what it is going to do (11.2).
    if (isNew && this.#hasBegun) this.#parts.tell(task, "begins", say);
    if (note && this.#hasBegun) work.weaker = true;
    this.begun.resolve({ say, ...(note ? { note } : {}) });
  }

  /** Something has shown that the task is hard. It gets the stronger planner, if the user has one (9.3). */
  async #mayRise(): Promise<void> {
    if (isHard(this.task.work.size, this.#parts.settings.hard) && (await this.#rise())) this.task.work.weaker = true;
  }

  async #rise(): Promise<string | undefined> {
    const { task } = this;
    if (isHard({ ...task.work.size, failures: 0 }, this.#parts.settings.hard)) task.work.beyond = true;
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
      this.#result(call.id, not("failed", `This has not worked and was not made up for: ${[...new Set(work.failed.map(nameOf))].join(", ")}. Do it now, or call finish with complete = false and say truthfully what was not done.`));
      return this.#parts.save(task);
    }
    // It was said before anybody knew what becomes of the other calls of the same answer.
    const beside = complete ? this.#notDoneBeside() : [];
    if (beside.length > 0) {
      this.#result(call.id, not("failed", `It is not over yet. Something that you have called together with this was not done: ${beside.join("; ")}`));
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
    const untouched = this.#untouched();
    if (complete && !refused && untouched.length > 0 && !this.#reminded) {
      this.#reminded = true;
      this.#result(call.id, not("failed", `Nothing was done yet for ${untouched.length === 1 ? "this step" : "these steps"} of your plan: ${untouched.map(({ doing }) => doing).join("; ")}. If the goal needs it, do it now. If another step has done it already, call plan again without it, and then finish. If it is not needed, call finish again.`));
      return this.#parts.save(task);
    }
    const ok = work.failed.length === 0 && (complete || refused);
    for (const one of plan) {
      leave(one);
      if (one.state === "waiting") become(one, "skipped");
    }
    const hindi = isHindi(work.words);
    const none = await this.#parts.hasNoHard(task.userId);
    // Said once, after what was done. It sells nothing: nobody hears it about what another planner could not do either (9.3).
    const more = !ok && task.lane === 2 && work.beyond && none ? (hindi ? " ज़्यादा मुश्किल काम Premium plan में होते हैं।" : " Harder tasks are part of Premium.")
      : work.weaker && !none ? (hindi ? " इस महीने के मुश्किल काम पूरे हो चुके हैं, इसलिए इसमें कुछ छूट सकता है।" : " The hard tasks of this month are used up, so this may be less thorough.") : "";
    await this.#end(ok ? "done" : "failed", this.#onlyKnown(say) + more);
    // Whoever still waits for the first words gets it as the answer.
    this.#parts.tell(task, "over", task.result!, !this.#hasBegun);
  }

  /** What was not done of the calls in the last answer, without what the user did not want. */
  #notDoneBeside(): string[] {
    const { messages } = this.task.work;
    const at = messages.findLastIndex(({ role }) => role === "assistant");
    return messages.slice(at + 1).flatMap((message) => {
      if (message.role !== "tool") return [];
      const { ok, code, summary } = JSON.parse(message.text) as ActionResult;
      return ok || code === "denied" || code === "cancelled" || code === "not_found" ? [] : [summary];
    });
  }

  /** The steps in which nothing was done. */
  #untouched(): Step[] { return this.task.plan.filter((one) => one.state === "waiting" || (one.state === "running" && !one.worked?.length && !hasFailed(one))); }

  /** Whether the planner was told that it has left out a step of its plan. */
  #reminded = false;

  /** It can't go on, and nobody has planned this end. The user has to hear of it all the same (11.4). */
  async #fail(text: string): Promise<void> {
    await this.#end("failed", text);
    this.#parts.tell(this.task, "over", this.task.result!, !this.#hasBegun);
  }

  /** What a call has brought says whether its step is done. What has failed is made up for when the same thing works later, and not when another does. */
  #mark(tool: string, parameters: Record<string, unknown>, { ok, code }: Pick<ActionResult, "ok" | "code">): void {
    const { plan, work } = this.task;
    const step = plan[work.step - 1];
    if (!step || code === "needs_choice" || code === "denied" || code === "cancelled") return;
    const things = about(tool, parameters);
    // Nothing found is no failure. But nobody may read then that something was found.
    const isEmpty = code === "not_found" && LOOKS_ONLY.has(tool);
    if (isEmpty) { if (!step.worked?.length) step.empty = true; }
    else if (ok && LOOKS_ONLY.has(tool)) delete step.empty;
    if (ok || isEmpty) {
      step.worked = [...new Set([...(step.worked ?? []), ...things])];
      for (const one of plan) {
        if (!one.failed) continue;
        one.failed = one.failed.filter((failed) => !things.some((thing) => isSame(thing, failed)));
        if (one.failed.length > 0) continue;
        delete one.failed;
        if (one.state === "failed") { one.worked ??= things; become(one, "done"); }
      }
    } else {
      step.failed = [...new Set([...(step.failed ?? []), ...things])];
      step.worked = (step.worked ?? []).filter((worked) => !things.some((thing) => isSame(thing, worked)));
    }
  }

  /** A sentence with a figure that nobody knows is not said. */
  #onlyKnown(say: string): string {
    const known = this.#known();
    const kept = say.replace(/\s+/g, " ").trim().split(/(?<=[.!?।])\s+/).filter((sentence) => unknownFigures(sentence, known).length === 0).join(" ");
    return kept || this.soFar();
  }

  // -- Actions ----------------------------------------------------------------------------------

  /** The PC is doing something for it. */
  #isAtThePc = false;

  async #act(call: Call, parameters: Record<string, unknown>, need: string | undefined): Promise<void> {
    const { task, task: { work } } = this;
    if (!(await this.#isHere())) return;
    work.begun = call.id;
    await this.#parts.save(task);
    if (this.#wants || isOver(task)) { delete work.begun; return; }
    this.#isAtThePc = call.name !== "web_research_report";
    const outcome = call.name === "web_research_report" ? await this.#report(call.id, parameters as { topic: string; depth: string; format: string }) : await this.#onThePc(call.name, parameters, need);
    const ended = await this.#itsEnd(outcome);
    this.#isAtThePc = false;
    // The next server finds out what has come of it.
    if (!ended || this.#leaves) return;
    const { result, outside, sources = [] } = ended;
    if (result.code === "offline") {
      // The PC has gone in the middle of it. It is done again when it is back, if that does no harm.
      if (!this.#parts.pcOf(task.userId)) return;
      // The app is being closed, and has not even begun with it. But a file that lies only in the cloud can't be reached either, and then the PC stays.
      if (await this.#leavesSoon()) { delete work.begun; return; }
    }
    delete work.begun;
    task.actions += 1;
    if (outside) task.outside = true;
    work.links.push(...sources.map(({ url }) => plainAddress(url)));
    if (call.name === "files_read" && result.ok) {
      work.size.documents += 1;
      work.size.pages = Math.max(work.size.pages, parseInt(String(result.data["length"] ?? ""), 10) || 0);
    }
    this.#keep(call.name, parameters, result);
    this.#mark(call.name, parameters, result);
    if (isOver(task)) return this.#late(result);
    // All others write their own.
    if (call.name === "web_research_report" && !result.ok) this.#parts.wrote(task.userId, result);
    const totals = call.name === "create_spreadsheet" && result.ok ? totalsOf(parameters["sheets"] as Parameters<typeof totalsOf>[0]) : {};
    const step = task.plan[work.step - 1];
    const refused = result.code === "denied" || result.code === "cancelled";
    if (refused && step) become(step, "skipped");
    if (result.ok) work.size.failures = 0;
    else if (FAILURES.has(result.code)) work.size.failures += 1;
    await this.#parts.did(task, call.name.replace("_", "."), cut(result.summary, 300), result.code);
    await this.#mayRise();
    const note = refused ? " Leave this step and everything that depends on it, and do the rest. Do not ask for it again." : work.size.failures >= this.#parts.settings.hard.failures ? " It has failed more than once. Leave it, do what does not depend on it, and then call finish with complete = false." : "";
    this.#result(call.id, { ...result, summary: result.summary + note, data: { ...result.data, ...(Object.keys(totals).length ? { totals } : {}) } });
    await this.#parts.save(task);
    this.#parts.show(task);
  }

  /** The user has stopped the task while the PC was still at it. What has come of that counts, and can be undone. */
  async #late(result: ActionResult): Promise<void> {
    const { task } = this;
    const step = task.plan[task.work.step - 1];
    if (step?.worked?.length && !hasFailed(step)) become(step, "done");
    task.result = this.soFar();
    await this.#parts.save(task);
    this.#parts.show(task);
    if (result.ok) this.#parts.tell(task, "late", result.summary);
  }

  /** What has not worked and what was made up for it, and what the user can open or undo at the end. */
  #keep(tool: string, parameters: Record<string, unknown>, { ok, code, data, undo_id: undo }: ActionResult): void {
    const { made, work } = this.task;
    const looks = !MAKES.has(tool) && onlyLooks(TOOLS.find(({ name }) => name === tool) ?? { looks: true }, data);
    if (!looks) {
      const things = about(tool, parameters);
      if (ok) work.failed = work.failed.filter((one) => !things.some((thing) => isSame(thing, one)));
      // What the user did not want is no failure, and a question is none either.
      else if (code !== "denied" && code !== "cancelled" && code !== "needs_choice") work.failed = [...new Set([...work.failed, ...things])];
    }
    if (!ok) return;
    if (undo) made.undo.unshift(undo);
    if (tool === "files_new_folder" && typeof data["ref"] === "string") work.folders[this.#ourPath({ parent: parameters["parent"], name: data["name"] ?? parameters["name"] })] = data["ref"];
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
      // Only what the goal needs of it is written down, as with a document (12.5).
      ...(need !== undefined ? { need } : tool === "clipboard" && parameters["op"] === "read" ? { need: `What this goal needs of it: ${this.task.goal}` } : {}), spent: (_kind, company, usage) => this.#pay(company, usage), signal: this.#stop.signal,
    }));
  }

  /** Waits for what the user has to approve, or what takes long. Nothing if it was taken back for a break. */
  async #itsEnd(outcome: Outcome): Promise<Outcome | undefined> {
    const { task } = this;
    if (!outcome.later) return outcome;
    if (!needsApproval(outcome.result)) return { ...outcome, ...(await outcome.later) };
    // It was stopped while the question was on its way. Nobody is asked any more.
    if (isOver(task)) { outcome.cancel?.(); return { ...outcome, ...(await outcome.later) }; }
    const step = task.plan[task.work.step - 1];
    this.#count();
    this.#since = undefined;
    task.state = "waiting_approval";
    if (step) step.state = "needs_approval";
    this.#takeBack = outcome.cancel;
    // The break was wanted, or something else, while the question was on its way.
    if (this.#wants || task.work.added?.length) outcome.cancel?.();
    const said = setTimeout(() => this.#parts.tell(task, "approval", outcome.question ?? ""), SAID_AFTER_MS);
    await this.#parts.save(task);
    this.#parts.show(task);
    const told = await outcome.later;
    const wasOpen = outcome.waits?.() ?? false;
    clearTimeout(said);
    this.#takeBack = undefined;
    this.#since = performance.now();
    if (step && !isOver(task)) step.state = "running";
    const { code } = told.result;
    const added = Boolean(task.work.added?.length);
    if (wasOpen && (code === "timeout" || ((this.#wants || added) && code === "cancelled"))) {
      // Nobody has said no. So it is asked again when the task goes on, or the planner has read what the user has said instead.
      delete task.work.begun;
      if (!isOver(task)) task.state = "running";
      if (!this.#wants && !added) await this.#pauseNow("no_answer");
      return undefined;
    }
    if (!isOver(task)) task.state = "running";
    return { ...outcome, ...told };
  }

  /** Waits a moment for a PC that is away. False if the task has to. */
  async #isHere(): Promise<boolean> {
    const { userId, work } = this.task;
    for (this.#awaySince ??= performance.now(); !this.#parts.pcOf(userId); await new Promise((resolve) => setTimeout(resolve, LOOKS_MS))) {
      if (this.#wants) return false;
      if (performance.now() - this.#awaySince < this.#parts.settings.away_ms) continue;
      this.#awaySince = undefined;
      await this.#pauseNow("offline");
      return false;
    }
    this.#awaySince = undefined;
    const pc = this.#parts.pcOf(userId)!;
    // The user has moved to another PC. Nobody wants a task to go on there by itself.
    if (work.device !== undefined && work.device !== pc) { await this.#pauseNow("offline"); this.#parts.isBack(userId); return false; }
    work.device = pc;
    return true;
  }

  /** Whether the PC goes within a moment. */
  async #leavesSoon(): Promise<boolean> {
    for (let waited = 0; waited < GOES_MS; waited += LOOKS_MS) {
      await new Promise((resolve) => { setTimeout(resolve, LOOKS_MS); });
      if (!this.#parts.pcOf(this.task.userId)) return true;
      if (this.#wants) return false;
    }
    return false;
  }

  async #report(callId: string, { topic, depth, format }: { topic: string; depth: string; format: string }): Promise<Outcome> {
    const { task, task: { work } } = this;
    // A full report is hard (9.3). Without the stronger planner, it gets as many sources as the limit of a usual task can pay for.
    if (depth === "full") {
      work.size.sources = Math.max(work.size.sources, this.#parts.settings.research.full);
      await this.#mayRise();
    }
    const { settings: { time_zone } } = await this.#parts.about(task.userId);
    const { now } = NAMES_OF_THINGS(new Date(), time_zone);
    const report = work.report?.call === callId ? work.report.report : await this.#parts.research({
      topic, full: depth === "full" && task.lane === 3, now, language: REPORT_IN_HINDI.test(`${work.words}\n${topic}`) ? "Hindi in Devanagari letters" : "English", planners: this.#lane.planners, session: task.id, signal: this.#stop.signal,
      spent: (company, usage) => this.#pay(company, usage), onProgress: (text) => this.#parts.show(task, text),
    });
    if (!report) return { result: not("failed", "The web did not bring enough for a report, so none was written.") };
    work.report = { call: callId, report };
    await this.#parts.save(task);
    const { title, blocks, sources } = report;
    // The address stands behind the name there, so the name of the website is not needed a second time.
    const all = [...blocks, { kind: "heading", text: "Sources" }, { kind: "sources", items: sources.map(({ title: name, url }) => `${name.replace(/ \([^()\s]+\)$/, "")}: ${url}`) }];
    const saved = await this.#onThePc("create_document", { format, title, blocks: all, save_to: fill("Documents\\{product}\\Reports") }, undefined);
    const { result } = saved;
    if (result.code !== "offline") delete work.report;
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
    if (why !== "asked" && why !== "offline" && this.#hasBegun) this.#parts.tell(task, "waits", this.soFar(true));
    this.begun.resolve({ waits: this.soFar() });
  }

  async #end(state: "done" | "failed" | "stopped", result: string): Promise<void> {
    const { task } = this;
    this.#count();
    Object.assign(task, { state, why: null, result: cut(result, 600) });
    for (const one of task.plan) if (one.state === "running" || one.state === "needs_approval") become(one, "waiting");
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
/** As a person calls it: "create_spreadsheet:january" is "create spreadsheet January". Short names of files say nothing to anybody. */
const nameOf = (thing: string): string => {
  const [tool = "", ...what] = thing.split(":");
  return `${tool.replaceAll("_", " ")}${/^(?:|f_\d+)$/.test(what.join(":")) ? "" : ` "${what.join(":")}"`}`;
};
/** What a call is about. A sheet that was made does not make up for another one that was not. Of a search, any other words will do. */
const about = (tool: string, parameters: Record<string, unknown>): string[] => {
  const of = (one: unknown): string => `${tool}:${String(one ?? "").normalize("NFC").trim().toLowerCase().slice(0, 120)}`;
  const items = Array.isArray(parameters["items"]) ? (parameters["items"] as unknown[]) : [];
  switch (tool) {
    case "files_read": return [of(parameters["ref"])];
    case "files_move_rename": return items.map((item) => of((item as { from?: unknown } | null)?.from));
    case "files_delete": return items.map(of);
    case "files_new_folder": return [of(parameters["name"])];
    case "create_spreadsheet": case "create_document": case "create_note": return [of(parameters["title"])];
    case "create_email_draft": return [of(parameters["subject"])];
    default: return [of("")];
  }
};
/** The same, or the same file with a longer or shorter name: whoever tries it again often changes that. */
const isSame = (one: string, other: string): boolean => {
  if (one === other) return true;
  const [[tool, ...a], [same, ...b]] = [one.split(/[^\p{L}\p{M}\p{N}_]+/u).filter(Boolean), other.split(/[^\p{L}\p{M}\p{N}_]+/u).filter(Boolean)];
  if (tool !== same || !tool?.startsWith("create_") || a.length === 0 || b.length === 0) return false;
  return a.every((word) => b.includes(word)) || b.every((word) => a.includes(word));
};
const LOOKS_ONLY: ReadonlySet<string> = new Set(["files_find", "web_live_answer", "pc_status"]);
/** "Downloads/2026/ Invoices" and "downloads\\2026\\invoices" are the same. */
const pathOf = (text: string): string => text.split(/[\\/]/).map((part) => part.trim().toLowerCase()).filter(Boolean).join("\\");
/** Only a step that is done says what it has brought. */
const isRunning = ({ state }: Task): boolean => state === "running";
const become = (step: Step, state: Step["state"]): void => { Object.assign(step, { state, label: state === "done" && !(step.empty && !step.said) ? step.done : step.doing }); };
const hasFailed = ({ failed = [] }: Step): boolean => failed.length > 0;
/** The task goes to another step. This one is only done if something in it has worked, and it waits if nobody has touched it. */
const leave = (step: Step): void => {
  if (step.state === "running" || step.state === "needs_approval") become(step, hasFailed(step) ? "failed" : step.worked?.length ? "done" : "waiting");
};
