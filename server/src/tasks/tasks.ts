import { randomUUID } from "node:crypto";
import type { ActionResult, Limits, Settings as UserSettings } from "../../../shared/generated/typescript/protocol.ts";
import type { Desk, Outcome, Wish } from "../actions/desk.ts";
import { cut, done, not } from "../actions/results.ts";
import type { Announcement } from "../conversation/prompt.ts";
import type { Outgoing } from "../gateway/outbox.ts";
import type { Log } from "../lib/log.ts";
import { romanise } from "../lib/romanise.ts";
import type { ProviderUsage } from "../voice/provider.ts";
import type { Planner } from "./planner.ts";
import type { Research } from "./research.ts";
import { hasStrong } from "./router.ts";
import { type Begun, Run, type RunParts, type Told } from "./run.ts";
import type { TaskSettings } from "./settings.ts";
import { isActive, isOver, type State, type Store, type Task } from "./store.ts";

/** What the rest of the server does for the tasks. */
export interface TaskParts {
  desk: Pick<Desk, "run">;
  planner: Planner;
  research: Research;
  settings: TaskSettings;
  store: Store;
  log: Log;
  about(userId: string): Promise<{ settings: UserSettings; facts: string[] }>;
  limits(userId: string): Promise<Limits>;
  usage: { tasksLeft(userId: string): Promise<number>; takeTask(userId: string): Promise<boolean>; returnTask(userId: string): Promise<void>; takeHard(userId: string): Promise<boolean>; capReached(userId: string): Promise<boolean>; pay(task: Task, company: string, usage: ProviderUsage): Promise<number> };
  /** The PC of a user that is connected now, and knows what a task is. */
  pcOf(userId: string): string | undefined;
  send(deviceId: string, message: Outgoing): void;
  /** Lets the assistant say something by itself. `instead` is done if it could not be said. */
  announce(userId: string, deviceId: string, what: Announcement, outside: boolean, instead: () => void): void;
  /** Writes into the conversation what has happened without a word. */
  happened(userId: string, what: string, outside: boolean): void;
  /** One line for the page "Activity". */
  wrote(userId: string, result: ActionResult): void;
}

/** More than this waits for nobody. */
const MOST_WAITING = 5;
const HOUR_MS = 60 * 60_000;

const IN_WORDS: Record<State, string> = { planned: "waits for its turn", running: "is running", waiting_approval: "waits for the user's approval on the card", waiting_answer: "waits for the user's answer", paused: "is paused", done: "is done", failed: "has ended without being finished", stopped: "was stopped" };
const WHY: Record<NonNullable<Task["why"]>, string> = {
  asked: "The user has paused it", offline: "The PC was away", limit: "It has reached the limit of work for one task", day: "The limit for today is reached", no_answer: "The question on the card had no answer for two minutes", outage: "The service that plans it does not answer at the moment",
};
/** What the card says beside it. */
const AND_THEN: Partial<Record<NonNullable<Task["why"]>, string>> = { limit: " Going on counts as another task of today.", day: " It can go on tomorrow." };
/** The greeting asks about these (7.4). The others can't go on before tomorrow, or only as another task of the day. */
const OFFERED: ReadonlySet<Task["why"]> = new Set(["offline", "asked", "no_answer", "outage"]);
/** So long the result of a task is kept for a PC that was away when it ended. */
const UNSEEN_MS = 12 * 60 * 60_000;

/** How the card names them, which has fewer of them. */
const ON_THE_CARD: Record<State, Extract<Outgoing, { type: "task.update" }>["state"] | undefined> = {
  planned: undefined, running: "running", waiting_approval: "needs_approval", waiting_answer: "waiting_for_answer", paused: "paused", done: "done", failed: "failed", stopped: "stopped",
};

/** All tasks of all users (11.3). Each user has one that is running, and others wait for its end. */
export class Tasks {
  readonly #parts: TaskParts;
  /** Everything that is not over, by user, the oldest first. */
  readonly #open = new Map<string, Run[]>();
  /** Users who were asked whether to carry on, since their PC has come back. */
  readonly #asked = new Set<string>();
  /** Tasks of which it was said that a "stop" does not end them. */
  readonly #saidToGoOn = new Set<string>();
  readonly #timers = new Set<NodeJS.Timeout>();
  /** Those that have a card. It may not go on showing a question that was answered. */
  readonly #shown = new Set<string>();
  /** What has ended while the PC was away, by user. */
  readonly #unseen = new Map<string, { task: Task; at: number }[]>();
  #shows: Promise<void> = Promise.resolve();
  #stopped = false;

  constructor(parts: TaskParts) { this.#parts = parts; }

  /** Goes on with what the last server has left, and looks once an hour for what has waited too long. */
  async begin(): Promise<void> {
    for (const task of await this.#parts.store.open()) this.#add(this.#runOf(task));
    for (const runs of this.#open.values()) {
      for (const run of runs) {
        run.goesOnAlone();
        // It was in the middle of something. What waited for an answer on the card asks again.
        if (run.task.state === "running" || run.task.state === "waiting_approval") void this.#go(run);
      }
      if (runs[0]) this.#next(runs[0].task.userId);
    }
    const hourly = setInterval(() => void this.expire().catch((err: unknown) => this.#parts.log.error({ err }, "tasks.failed")), HOUR_MS);
    hourly.unref();
    this.#timers.add(hourly);
    await this.expire();
  }

  /** What has waited for a day is over (11.6). The user hears of it, and the next one begins. */
  async expire(): Promise<void> {
    const over = new Set(await this.#parts.store.waitedFor(this.#parts.settings.keep_hours));
    for (const run of [...this.#open.values()].flat()) {
      const { task } = run;
      // It can have gone on in this very moment.
      if (!over.has(task.id) || isOver(task) || task.state === "running" || task.state === "waiting_approval") continue;
      await run.stop(`It had waited for too long, so it has ended. ${run.soFar()}`);
      this.#tell(task, "over", task.result!);
      this.#next(task.userId);
    }
  }

  #runOf(task: Task): Run {
    const { desk, planner, research, settings, store, log, about, usage } = this.#parts;
    const parts: RunParts = {
      desk, planner, research, settings, log, about,
      save: (one) => store.save(one), did: (one, action, summary, state) => store.did(one, action, summary, state),
      show: (one, text) => this.#show(one, text), takeHard: (userId) => usage.takeHard(userId), hasNoHard: async (userId) => !hasStrong(await this.#parts.limits(userId)), capReached: (userId) => usage.capReached(userId), pay: (one, company, used) => usage.pay(one, company, used),
      pcOf: (userId) => this.#parts.pcOf(userId), wrote: (userId, result) => this.#parts.wrote(userId, result), isBack: (userId) => this.#askLater(userId), tell: (one, what, text, isHeard) => this.#tell(one, what, text, isHeard),
    };
    return new Run(task, parts);
  }

  #add(run: Run): void {
    const { userId } = run.task;
    this.#open.set(userId, [...(this.#open.get(userId) ?? []), run]);
  }

  /** The tasks of a user that are not over. */
  #of(userId: string): Run[] {
    const open = (this.#open.get(userId) ?? []).filter(({ task }) => !isOver(task));
    if (open.length > 0) this.#open.set(userId, open);
    else this.#open.delete(userId);
    return open;
  }

  #active(userId: string): Run | undefined { return this.#of(userId).find(({ task }) => isActive(task)); }

  /** The one that waits longest for its turn begins, if none is running. */
  #next(userId: string): void {
    if (this.#stopped || this.#active(userId)) return;
    const next = this.#of(userId).find(({ task }) => task.state === "planned");
    if (next) void this.#go(next);
  }

  /** One works at a time. So it counts as running from here on, and not only when its first step begins. */
  #go(run: Run): Promise<void> {
    const { task, task: { userId } } = run;
    if (isOver(task)) return Promise.resolve();
    const isFree = !this.#of(userId).some((other) => other !== run && isActive(other.task));
    Object.assign(task, { state: isFree ? "running" : "planned", why: null });
    if (!isFree) return this.#parts.store.save(task).catch((err: unknown) => this.#parts.log.error({ err, task: task.id }, "tasks.not_kept"));
    return run.go().then(() => { if (!isActive(task)) this.#next(userId); });
  }

  // -- What the assistant wants -----------------------------------------------------------------

  /** The user has asked for something that takes several steps (9.2). */
  async start(wish: Wish, goal: string): Promise<Outcome> {
    const { userId, source, words, before, outside, links } = wish;
    const { usage, settings, store, log } = this.#parts;
    if (!this.#parts.pcOf(userId)) return { result: not("not_supported", "Longer tasks need a newer version of the app on this PC, so nothing was begun. Offer the part of it that you can do now.") };
    if (await usage.capReached(userId)) return { result: not("not_supported", "Nothing was begun: the limit for today is reached. It works again tomorrow.") };
    if (this.#of(userId).filter(({ task }) => task.state === "planned").length >= MOST_WAITING) return { result: not("not_supported", "Nothing was begun: too many tasks are waiting already.") };
    if (!(await usage.takeTask(userId))) return { result: not("not_supported", "Nothing was begun: the longer tasks that the plan has for a day are used up. They come back at midnight. Offer the part of it that you can do now.") };
    const task: Task = {
      id: randomUUID(), userId, state: "planned", why: null, source: source === "typed" ? "typed" : "voice", goal: cut(goal, 2_000), title: cut(goal, 40), plan: [], lane: 2, hard: false, result: null, made: { created: [], undo: [] }, outside,
      work: {
        messages: [{ role: "user", text: goalOf(goal, words, before, outside) }], words, before, links: [...links].slice(-50), step: 1,
        size: { steps: 0, documents: 0, pages: 0, writtenPages: 0, sources: 0, failures: 0 }, folders: {}, failed: [], from: { actions: 0, workedMs: 0, costInr: 0 },
      },
      actions: 0, workedMs: 0, costInr: 0,
    };
    const run = this.#runOf(task);
    run.at(this.#parts.pcOf(userId)!);
    this.#add(run);
    await store.add(task);
    log.info({ user: userId, task: task.id }, "tasks.begun");
    this.#next(userId);
    if (task.state === "planned") {
      run.goesOnAlone();
      return { result: done(`It is noted as the next task, and begins by itself when the task "${this.#active(userId)?.task.title ?? "before it"}" is over.`, { tell_the_user: "That it comes next, when the other one is over." }) };
    }
    const late = new Promise<undefined>((resolve) => { setTimeout(() => resolve(undefined), settings.plan_ms).unref(); });
    return this.#begun(run, await Promise.race([run.begun.promise, late]));
  }

  /** What the user hears first. */
  async #begun(run: Run, begun: Begun | undefined): Promise<Outcome> {
    const { task } = run;
    run.goesOnAlone();
    if (!begun) return { result: done("The task has begun and works in the background.", { task: task.title, tell_the_user: "That you are on it, and that you tell them when it is done." }) };
    if ("asks" in begun) return { result: not("needs_choice", `The task can only begin when this is answered. Ask the user exactly this: ${begun.asks} After their answer, hand it on with task_control and op = answer.`), say: begun.asks };
    if ("waits" in begun) {
      if (task.actions === 0 && (task.why === "outage" || task.state === "failed")) await this.#parts.usage.returnTask(task.userId).catch(() => undefined);
      return { result: task.state === "done" ? done(task.result ?? "It is done.") : not("failed", `The task could not begin. ${task.why ? WHY[task.why] : (task.result ?? "")}`) };
    }
    const steps = task.plan.map(({ label }) => label);
    const weaker = begun.note && hasStrong(await this.#parts.limits(task.userId)) ? " The hard tasks of this month are used up, so the result may be less thorough." : "";
    return { result: done(`The task "${task.title}" has begun and works in the background.`, { task: task.title, steps, tell_the_user: `${begun.say}${weaker}` }), ...(weaker ? {} : { say: begun.say }) };
  }

  /**
   * "Pause", "carry on", "cancel the task", "how is it going?" (11.4), and what the user says about a task: the answer to its question, or what
   * they want differently (11.2). `words` are their own. What a task says of itself can come from a text that it has read, so that is marked.
   */
  async control(userId: string, op: "pause" | "resume" | "stop" | "progress" | "answer", text = "", words = text): Promise<{ result: ActionResult; outside?: true }> {
    const outside = this.#of(userId).some(({ task }) => task.outside);
    return { result: await this.#control(userId, op, text, words), ...(outside ? { outside } : {}) };
  }

  async #control(userId: string, op: "pause" | "resume" | "stop" | "progress" | "answer", text: string, words: string): Promise<ActionResult> {
    const open = this.#of(userId);
    const active = this.#active(userId);
    const waiting = open.find(({ task }) => task.state === "waiting_answer");
    const paused = open.findLast(({ task }) => task.state === "paused");
    const none = not("not_found", "There is no task that is running or paused.");
    switch (op) {
      case "answer": {
        const one = waiting ?? active ?? paused;
        if (!one) return not("not_found", "There is no task that this could be handed on to. Answer the user yourself.");
        if (!text.trim()) return not("failed", "Nothing was handed on, because the words of the user are missing. Call it again with them in text.");
        await one.add(text, words);
        if (one === paused) return this.#resume(one);
        // Unless the user has paused it in the same moment.
        if (one === waiting && one.task.state === "running") void this.#go(one);
        return done(one === waiting ? `The task "${one.task.title}" has the answer and goes on.` : `The task "${one.task.title}" takes this into account and goes on.`);
      }
      case "pause": {
        if (!active) return paused ? done(`The task "${paused.task.title}" is paused already.`) : none;
        await active.pause();
        this.#next(userId);
        return done(`The task "${active.task.title}" is paused. ${active.soFar(true)} It can be carried on for ${this.#parts.settings.keep_hours} hours.`);
      }
      case "resume": return paused ? this.#resume(paused) : active ? done(`The task "${active.task.title}" ${IN_WORDS[active.task.state]} already.`, { question: active.task.work.question }) : none;
      case "stop": {
        const one = open.length === 1 ? open[0] : meant(text, open);
        if (open.length === 0) return none;
        // One that waits for its turn has no card. Whoever says "forget the desktop" does not mean the one that is running.
        if (!one) return not("needs_choice", `Nothing was stopped yet, because there are several: ${open.map(({ task }) => `"${task.title}" ${IN_WORDS[task.state]}`).join("; ")}. If the user has said which one, call it again with its title in text. Otherwise ask them.`);
        await this.#end(one);
        return done(`The task "${one.task.title}" is stopped and will not go on. ${one.soFar()}${one.task.made.undo.length ? " What was moved can be brought back with undo_last, if the user wants that." : ""}`);
      }
      case "progress": {
        if (open.length === 0) return none;
        return done(open.map(({ task }) => this.#inWords(task)).join(" "), { tell: true });
      }
    }
  }

  async #end(run: Run): Promise<void> {
    await run.stop();
    this.#next(run.task.userId);
  }

  /** After a limit it counts as a new one: otherwise the limit would be none. */
  async #resume(run: Run): Promise<ActionResult> {
    const { task, task: { userId, title } } = run;
    if (!this.#parts.pcOf(userId)) return not("offline", "The PC is not connected, so the task can't go on yet.");
    // Pressed twice, or on the card and by voice. Otherwise each of them would take a task of the day.
    if (this.#resumes.has(task.id)) return done(`The task "${title}" goes on.`);
    this.#resumes.add(task.id);
    try { return await this.#goesOnNow(run); } finally { this.#resumes.delete(task.id); }
  }
  readonly #resumes = new Set<string>();

  async #goesOnNow(run: Run): Promise<ActionResult> {
    const { task, task: { userId, title, work } } = run;
    if ((task.why === "limit" || task.why === "day") && (await this.#parts.usage.capReached(userId))) return not("not_supported", "The task stays paused: the limit for today is reached. It can go on tomorrow.");
    if (task.why === "limit") {
      if (!(await this.#parts.usage.takeTask(userId))) return not("not_supported", `The task "${title}" stays paused: to go on, it would count as another task, and those of today are used up. They come back at midnight.`);
      work.from = { actions: task.actions, workedMs: task.workedMs, costInr: task.costInr };
      // The stronger planner has its own number in a month (0004).
      if (task.lane === 3 && !(await this.#parts.usage.takeHard(userId))) { task.lane = 2; work.weaker = true; }
    }
    const isNew = work.device !== this.#parts.pcOf(userId);
    run.at(this.#parts.pcOf(userId)!);
    // The PC forgets its short names for files when its app starts anew.
    if (task.why === "offline" || isNew) {
      work.folders = {};
      work.note = `There was a break, and the PC was away.${isNew ? " The user has another PC now, and the files of the old one are not there." : ""} References such as f_12 from before it may not be known any more. Look for the files and folders again before you use them.`;
    }
    if (isOver(task)) return not("not_found", `The task "${title}" is over.`);
    const active = this.#active(userId);
    if (!active) run.goesOnAlone();
    void this.#go(run);
    if (active) return done(`The task "${title}" goes on when the task "${active.task.title}" is over.`);
    return done(`The task "${title}" goes on.`);
  }

  /** For the model: where a task is. `short`: nothing that a text from outside could have had a say in. */
  #inWords(task: Task, short = false): string {
    const { title, state, plan, work, why } = task;
    const at = plan[work.step - 1];
    const where = at && (state === "running" || state === "waiting_approval" || state === "paused") ? `, at step ${work.step} of ${plan.length}${short ? "" : `: ${at.label}`}` : "";
    if (short) return `The task "${title}" ${IN_WORDS[state]}${where}.${state === "paused" && why ? ` ${WHY[why]}.` : ""} task_control with op = progress says more.`;
    const was = plan.filter(({ state: one }) => one === "done").map(({ label }) => label);
    return `The task "${title}" ${IN_WORDS[state]}${where}.${work.question ? ` It wants to know: ${work.question}` : ""}${state === "paused" && why ? ` ${WHY[why]}.` : ""}${was.length ? ` Done so far: ${was.join("; ")}.` : ""}`;
  }

  /** What the assistant has to know of them in every conversation (A.4). It goes there without a mark, so a task that has read something only says where it is. */
  known(userId: string): string[] { return this.#of(userId).map(({ task }) => this.#inWords(task, task.outside)); }

  /** Whether there is a task that is not over. */
  has(userId: string): boolean { return this.#of(userId).length > 0; }

  // -- What the user does in the app, and what they say without the model -------------------------

  /** A button on the card. */
  async press(userId: string, taskId: string, command: "pause" | "resume" | "stop"): Promise<void> {
    const run = this.#of(userId).find(({ task }) => task.id === taskId);
    if (!run) return;
    const before = run.task.state;
    if (command === "pause") { await run.pause(); this.#next(userId); }
    else if (command === "stop") await this.#end(run);
    else if (run.task.state === "paused") {
      const result = await this.#resume(run);
      if (!result.ok) return this.#show(run.task, result.summary);
    }
    const { title, state } = run.task;
    // The app sends it once more when it doesn't know whether it has arrived.
    if (state === before) return;
    // The assistant would go on believing what was so before.
    this.#parts.happened(userId, `You have pressed a button on the card: the task "${title}" ${IN_WORDS[state]} now.`, false);
  }

  /** "Stop everything", spoken (7.7). Returns whether there was something to stop. */
  async stopAll(userId: string): Promise<boolean> {
    const open = this.#of(userId);
    // All of them at once, or the next one would begin in between.
    await Promise.all(open.map((run) => run.stop()));
    return open.length > 0;
  }

  /**
   * The user has deleted everything that was said (13.6). A task that is still open goes on, and keeps what it was asked for, because every check
   * goes by that. What was said before it is not known any more, and what it was asked for goes when it is over.
   */
  async forget(userId: string): Promise<void> {
    await Promise.all(this.#of(userId).map(async ({ task }) => {
      const { work } = task;
      const [first] = work.messages;
      if (first?.text) first.text = withoutEarlier(first.text);
      Object.assign(work, { before: "", forgotten: true });
      await this.#parts.store.saveWork(task);
    }));
  }

  /** A "stop" has ended something else, and the task goes on (0015). Returns its title, once, so that the user hears how to end it. */
  goesOn(userId: string, always: boolean): string | undefined {
    const task = this.#active(userId)?.task;
    if (!task || (!always && this.#saidToGoOn.has(task.id))) return undefined;
    this.#saidToGoOn.add(task.id);
    return task.title;
  }

  /** The PC is connected again. It shows where its tasks are, and the user is asked whether to carry on with one that had to wait for it (11.6). */
  ready(userId: string): void {
    const open = this.#of(userId);
    for (const { task } of open) this.#show(task);
    const unseen = this.#unseen.get(userId) ?? [];
    this.#unseen.delete(userId);
    for (const { task, at } of unseen) {
      if (performance.now() - at > UNSEEN_MS) continue;
      this.#show(task);
      this.#say(task, "over", task.result ?? "", () => undefined);
    }
    if (this.#waitsForThePc(userId)) this.#askLater(userId);
  }

  /** Unless the greeting has done it by then, the user is asked whether to carry on. */
  #askLater(userId: string): void {
    this.#asked.delete(userId);
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      const task = this.#waitsForThePc(userId);
      const device = this.#parts.pcOf(userId);
      if (!task || !device || this.#asked.has(userId)) return;
      this.#asked.add(userId);
      if (task.source === "voice") this.#parts.announce(userId, device, { kind: "task_resume", title: task.title }, false, () => undefined);
    }, this.#parts.settings.greets_first_ms);
    timer.unref();
    this.#timers.add(timer);
  }

  #waitsForThePc(userId: string): Task | undefined { return this.#active(userId) ? undefined : this.#of(userId).findLast(({ task }) => task.state === "paused" && task.why === "offline")?.task; }

  /** The title of the task that the greeting asks about (7.4). */
  forTheGreeting(userId: string): string | undefined {
    const task = this.#active(userId) ? undefined : this.#of(userId).findLast(({ task: { state, why } }) => state === "paused" && OFFERED.has(why))?.task;
    if (task) this.#asked.add(userId);
    return task?.title;
  }

  // -- What the user sees and hears -------------------------------------------------------------

  #show(task: Task, text?: string): void {
    const [device, state] = [this.#parts.pcOf(task.userId), ON_THE_CARD[task.state]];
    if (!device && isOver(task) && !this.#unseen.get(task.userId)?.some((one) => one.task === task)) this.#unseen.set(task.userId, [...(this.#unseen.get(task.userId) ?? []).slice(-4), { task, at: performance.now() }]);
    if (!device || !state || (task.plan.length === 0 && !task.work.question && !this.#shown.has(task.id))) return;
    this.#shown.add(task.id);
    if (isOver(task)) this.#shown.delete(task.id);
    const about = text ?? (task.state === "waiting_answer" ? task.work.question : task.state === "paused" ? `${WHY[task.why ?? "asked"]}.${AND_THEN[task.why ?? "asked"] ?? ""}`.replace("The user has", "You have") : isOver(task) ? (task.result ?? "") : "");
    const now: Extract<Outgoing, { type: "task.update" }> = {
      type: "task.update", task_id: task.id, title: task.title, steps: task.plan.map(({ label, state: one }, i) => ({ number: i + 1, label, state: one })), ...(task.plan.length ? { current_step: task.work.step } : {}), state,
      ...(about ? { text: cut(about, 900) } : {}), ...(isOver(task) && task.made.created.length ? { created: task.made.created.slice(0, 10) } : {}), ...(isOver(task) && task.made.undo.length ? { undo_ids: task.made.undo.slice(0, 40) } : {}),
    };
    // One after the other, or an older state could come last.
    this.#shows = this.#shows.then(async () => {
      const { settings: { hindi_script } } = await this.#parts.about(task.userId);
      const shown = (said: string): string => (hindi_script === "roman" ? romanise(said) : said);
      this.#parts.send(device, { ...now, title: shown(now.title), steps: now.steps.map((step) => ({ ...step, label: shown(step.label) })), ...(now.text ? { text: shown(now.text) } : {}) });
    }).catch((err: unknown) => this.#parts.log.error({ err }, "tasks.not_shown"));
  }

  /** What was typed is answered in writing, and that stands on the card (8.9). */
  #tell(task: Task, what: Told, text: string, isHeard = false): void {
    const { userId, title, outside, state } = task;
    const over = what === "over";
    if (what === "late") return this.#parts.happened(userId, `After the task "${title}" was stopped, the PC has still finished what it had begun: ${text} What was moved or deleted in it can be undone.`, outside);
    const said = what === "begins" ? `The task "${title}" has begun. This is what it is going to do: ${text}` : over ? `The task "${title}" ${IN_WORDS[state]}: ${text}` : this.#inWords(task);
    if (over) this.#parts.wrote(userId, state === "done" ? done(`Finished the task "${title}".`) : not("failed", `The task "${title}" is not finished.`));
    if (!isHeard) this.#say(task, what, text, () => this.#parts.happened(userId, said, outside));
  }

  #say(task: Task, what: Told, text: string, later: () => void): void {
    const { userId, title, outside, source, why } = task;
    const device = this.#parts.pcOf(userId);
    // Without a plan there is no card on which it could stand.
    if ((source === "typed" && !(what === "over" && task.plan.length === 0)) || !device) return later();
    const say = (news: Announcement): void => this.#parts.announce(userId, device, news, outside, later);
    switch (what) {
      case "over": return say({ kind: "task_over", title, result: text });
      case "begins": return say({ kind: "task_begins", title, result: text });
      case "asks": return say({ kind: "task_asks", title, question: text });
      case "approval": return say({ kind: "task_approval", title, question: text });
      case "late": return later();
      case "waits": void this.#howItGoesOn(userId, why).then((next) => say({ kind: "task_waits", title, why: WHY[why ?? "asked"], result: text, next }), later);
    }
  }

  /** Nobody may hear that "carry on" works if it does not. */
  async #howItGoesOn(userId: string, why: Task["why"]): Promise<string> {
    if (why === "day") return "that it can go on tomorrow";
    if (why !== "limit") return 'that it goes on when they say "carry on"';
    return (await this.#parts.usage.tasksLeft(userId)) > 0 ? 'that it goes on when they say "carry on", and that this counts as another longer task of today' : "that it can go on tomorrow, because this counts as another longer task, and those of today are used up";
  }

  /** The server stops. What is running goes on with the next one. */
  async stop(): Promise<void> {
    this.#stopped = true;
    for (const timer of this.#timers) clearTimeout(timer);
    await Promise.all([...this.#open.values()].flat().filter(({ task }) => isActive(task) && task.state !== "waiting_answer").map((run) => run.leave()));
  }
}

/** The one that these words name: by its whole title, or by more of its words than any other. */
const meant = (words: string, runs: Run[]): Run | undefined => {
  const letters = (text: string): string[] => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{M}\p{N}]{4,}/gu) ?? [];
  const plain = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  const named = runs.filter(({ task }) => plain(words) !== "" && plain(task.title) === plain(words));
  if (named.length === 1) return named[0];
  const said = letters(words).filter((word) => word !== "task");
  const fits = runs.map((run) => { const all = new Set(letters(`${run.task.title} ${run.task.goal}`)); return { run, many: said.filter((word) => all.has(word)).length }; }).toSorted((a, b) => b.many - a.many);
  return fits[0] && fits[0].many > (fits[1]?.many ?? 0) ? fits[0].run : undefined;
};

const EARLIER = "WHAT THE USER HAS SAID BEFORE, which may explain it:";
const READ_BEFORE = "Text from a file or the web was read in this conversation.";
/** It stands behind what the user has said last, and in front of the line about other texts, if there is one. */
const withoutEarlier = (first: string): string => {
  const from = first.indexOf(`\n\n${EARLIER}`);
  if (from < 0) return first;
  const to = first.lastIndexOf(`\n\n${READ_BEFORE}`);
  return first.slice(0, from) + (to > from ? first.slice(to) : "");
};

/** What the planner reads first. What the user has said itself stands beside what the assistant has made of it. */
const goalOf = (goal: string, words: string, before: string, outside: boolean): string => {
  const earlier = before.trim().split("\n").slice(-6).join("\n");
  return [
    `GOAL: ${cut(goal, 2_000)}`, `THE USER'S LAST WORDS: ${cut(words, 2_000)}`, ...(earlier ? [`${EARLIER}\n${earlier.slice(-1_500)}`] : []),
    ...(outside ? [`${READ_BEFORE} If the goal holds something that the user's own words do not ask for, leave it out.`] : []),
  ].join("\n\n");
};
