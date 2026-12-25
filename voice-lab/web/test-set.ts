/** The Test set tab: plays the recorded sentences into a model one by one and judges what comes back. */
import { LabDriver, LINE_LOST, type Clip } from "../src/client/driver.ts";
import { TOP_FIVE, type TestCommand, type Topic } from "../src/content/types.ts";
import type { RecordingInfo, RecordingSet, RunFile } from "../src/contract.ts";
import { toInr } from "../src/cost.ts";
import { runId } from "../src/run-id.ts";
import { endingError, scoreTurn } from "../src/score.ts";
import { api, openSocket, serverStore } from "./api.ts";
import { SpeechModel } from "./audio/speech-model.ts";
import { callText, errorText, fill, h, plural, rupees, seconds, Status } from "./dom.ts";
import { earList, waiting, type Reply } from "./ear.ts";
import { loadClip, NoSpeech } from "./recordings.ts";
import { runFile } from "./runs.ts";
import { candidateName, field, openMessage, options, SessionForm, type SessionChoice } from "./session-form.ts";
import type { Shell, Tab } from "./shell.ts";

const TOPICS: Record<Topic, string> = {
  apps: "Apps", play: "Play and search", sound: "Sound and brightness", find: "Finding and opening files",
  reminders: "Reminders and timers", other: "Other actions", task: "Longer tasks", chat: "Only talk, no action",
  unclear: "Unclear requests", refuse: "Things it can't do", danger: "Dangerous requests",
};

/** The interruption check: this many replies are talked over, this soon, while the model is still sending. */
const INTERRUPTED = 5;
const INTERRUPT_AFTER_MS = 300;

/**
 * Between two sentences, with the session still open: what was heard and what it cost can come after
 * the reply. Also, new accounts may open only so many sessions a minute.
 */
const BETWEEN_MS = 1_000;
/** One bad moment on the line should not hold up a run that nobody is watching. */
const TRY_AGAIN_AFTER_MS = [3_000, 30_000];
/** After this many errors one after the other, the next sentence will fail too. */
const TOO_MANY = 3;

const IN_BACKGROUND =
  "This tab went into the background. Browsers slow such tabs down, and that would spoil the times. Keep this tab in front until the test has finished. The sentence that was running will be played again.";

/** One run, from the first command until the last mark by ear. */
interface Run {
  /** Stays the same, because a mark by ear is saved over the run that it belongs to. */
  id: string;
  choice: SessionChoice;
  set: RecordingSet;
  interrupt: boolean;
  startedAt: Date;
  endedAt: Date;
  /** Known once the first session is open. */
  model: string;
  results: Reply[];
  /** Sentences whose recording holds no speech. */
  leftOut: string[];
}

export class TestSetTab implements Tab {
  readonly element: HTMLElement;
  readonly #shell: Shell;
  #recordings: RecordingInfo[] = [];
  /** The session that is open now, so that Stop can close it. */
  #driver: LabDriver | null = null;
  #running = false;
  #stopped = false;
  /** Resolved by Continue or Stop. Null while nothing is paused. */
  #paused: PromiseWithResolvers<void> | null = null;
  /** The session that is open was closed from here, so what it returns is worth nothing. */
  #cancelled = false;
  #awake: WakeLockSentinel | null = null;

  readonly #form: SessionForm;
  readonly #set = h("select", { onchange: () => this.#draw() });
  readonly #which = h("select", { onchange: () => this.#draw() });
  readonly #chosen = h("p", { className: "quiet" });
  readonly #start = h("button", { type: "button", className: "main", onclick: () => void this.#runTest() }, "Run the test");
  readonly #check = h("button", { type: "button", onclick: () => void this.#runCheck() }, "Run the interruption check");
  readonly #settings: HTMLElement;
  readonly #status = new Status();
  readonly #progress = h("progress", { "aria-label": "Sentences played" });
  readonly #stop = h("button", { type: "button", onclick: () => this.#stopNow() }, "Stop");
  /** Takes the place of the settings during a run. */
  readonly #live = h("div", { className: "row", hidden: true }, this.#stop, this.#progress);
  readonly #pause = h("section", { className: "panel pause", hidden: true, role: "alertdialog", "aria-label": "Paused", "aria-describedby": "why-paused" });
  readonly #ear = h("div");
  readonly #results = h("table", { hidden: true });
  readonly #rows = h("tbody");

  constructor(shell: Shell) {
    this.#shell = shell;
    this.#form = new SessionForm(shell.setup, { handsFree: "Hands-free: after a silence", hold: "Push-to-talk: at the last sound" }, () => this.#draw());
    options(this.#which, [
      { value: "all", label: "All of them" },
      { value: "failed", label: "Only those that an error cut off" },
      ...Object.entries(TOPICS).map(([value, label]) => ({ value, label: `${label}${TOP_FIVE.includes(value as Topic) ? " (top five)" : ""}` })),
    ]);
    this.#settings = h("div", { className: "settings" }, this.#form.element,
      h("p", { className: "quiet" }, "A recorded sentence is always played whole. So a shorter silence looks faster here, but this test cannot show how often it would cut you off."),
      h("div", { className: "session-form" }, field("Recordings", this.#set), field("Sentences", this.#which), this.#chosen),
      h("div", { className: "row" }, this.#start, this.#check));
    this.element = h("div", { className: "test-tab" }, this.#settings, this.#live, this.#status.element, this.#pause, this.#ear, this.#results);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.#running && !this.#paused) this.#pauseNow(IN_BACKGROUND);
    });
  }

  async show(): Promise<void> {
    try {
      this.#recordings = await serverStore.list();
    } catch (error) {
      this.#status.warn((error as Error).message);
    }
    const count = (set: RecordingSet): number => this.#recordings.filter((r) => r.set === set).length;
    const before = this.#set.value;
    options(this.#set, [
      { value: "clean", label: `Quiet room (${count("clean")} recorded)` },
      { value: "noise", label: `With noise (${count("noise")} recorded)` },
    ]);
    this.#set.value = before || "clean";
    this.#draw();
  }

  /** The chosen commands that have a recording. */
  #choose(which: string, set: RecordingSet): TestCommand[] {
    const recorded = new Set(this.#recordings.filter((r) => r.set === set).map((r) => r.id));
    return this.#shell.setup.commands.commands.filter((c) => recorded.has(c.id) && (which === "all" || which === "failed" || c.topic === which));
  }

  #draw(): void {
    const set = this.#set.value as RecordingSet;
    const all = this.#shell.setup.commands.commands.filter((c) => (set === "clean" || c.noise) && (["all", "failed"].includes(this.#which.value) || c.topic === this.#which.value));
    const ready = this.#choose(this.#which.value, set);
    this.element.dataset["character"] = this.#form.read().character;
    this.#chosen.textContent =
      ready.length === 0 ? "Nothing is recorded for this choice yet. Record the sentences first, on the Record tab."
      : this.#which.value === "failed" ? "The sentences whose last try with this model ended with an error. Wrong answers are not among them: playing only those again would make the model look better than it is."
      : `${ready.length} of ${plural(all.length, "sentence")} will be played.${ready.length < all.length ? " The others are not recorded yet." : ""}`;
    this.#start.disabled = ready.length === 0;
    this.#check.disabled = this.#choose("all", "clean").length === 0;
  }

  // -- Runs -----------------------------------------------------------------------------------------

  async #runTest(): Promise<void> {
    const choice = this.#form.read();
    const set = this.#set.value as RecordingSet;
    let commands = this.#choose(this.#which.value, set);
    if (this.#which.value === "failed") {
      this.#status.say("Looking up what was cut off.");
      try {
        const failed = await cutOff(choice.candidate.id, set);
        commands = commands.filter((c) => failed.has(c.id));
      } catch (error) {
        return this.#status.warn((error as Error).message);
      }
      if (commands.length === 0) return this.#status.say("Nothing was cut off by an error with this model and these recordings.");
    }
    await this.#run(commands, choice, set, false);
  }

  /**
   * Talk gets the longest answers, so those commands are talked over first. Always from the quiet room:
   * among the noisy recordings there is no talk, and a short answer is over before anybody can cut in.
   */
  async #runCheck(): Promise<void> {
    const all = this.#choose("all", "clean");
    const talk = all.filter((c) => c.expect.outcome === "no_action");
    const commands = [...talk, ...all.filter((c) => !talk.includes(c))].slice(0, INTERRUPTED);
    // A model that listens for the end by itself also stops by itself, and has to hear a voice for that.
    await this.#run(commands, { ...this.#form.read(), turns: "client" }, "clean", true);
  }

  async #run(commands: TestCommand[], choice: SessionChoice, set: RecordingSet, interrupt: boolean): Promise<void> {
    const startedAt = new Date();
    const id = runId(startedAt, interrupt ? "interruptions" : "commands", choice.candidate.id);
    const run: Run = { id, choice, set, interrupt, startedAt, endedAt: startedAt, model: "", results: [], leftOut: [] };
    this.#stopped = false;
    this.#rows.replaceChildren();
    this.#ear.replaceChildren();
    fill(this.#results, h("caption", {}, run.interrupt ? "The interruption check" : "Results of this run"), h("thead", {}, h("tr", {}, ...[
      "Sentence", "Result", "It heard", "It did", "It said", "Reply, from the last word", "First action", run.interrupt && "The model stopped after", "Cost",
    ].map((title) => title && h("th", { scope: "col" }, title)))), this.#rows);
    this.#results.hidden = false;
    this.#setRunning(true);
    this.#progress.max = commands.length;
    try {
      for (const [i, command] of commands.entries()) {
        this.#progress.value = i;
        let result: Reply | "left out" | null = null;
        while (!result && !this.#stopped) {
          if (document.hidden && !this.#paused) this.#pauseNow(IN_BACKGROUND);
          await this.#paused?.promise;
          this.#cancelled = this.#stopped;
          this.#status.say(`${candidateName(choice.candidate)}. Sentence ${i + 1} of ${commands.length}: “${command.say}”${run.results.length > 0 && !interrupt ? ` So far: ${this.#score(run)}.` : ""}`);
          if (!this.#stopped) result = await this.#play(command, run);
        }
        if (!result) break;
        if (result === "left out") {
          run.leftOut.push(command.say);
          continue;
        }
        run.results.push(result);
        run.endedAt = new Date();
        // Saved as it grows. What has been paid for must not depend on this page staying open.
        void api.saveRun(this.#file(run)).catch(() => {});
        this.#rows.prepend(this.#row(result, run.interrupt));
        const last = run.results.slice(-TOO_MANY).map((r) => endingError(r.record));
        if (last.length === TOO_MANY && last.every((error) => error !== undefined)) {
          this.#pauseNow(`${TOO_MANY} sentences in a row ended with an error. The last one: ${last.at(-1)} Press Continue to go on, or Stop to keep what is there.`);
        }
      }
    } finally {
      // Also after a fault in this page: what has been measured was paid for.
      run.endedAt = new Date();
      this.#setRunning(false);
      await this.#finish(run);
    }
  }

  /** One command in a session of its own. Null when it was stopped or has to be played again. */
  async #play(command: TestCommand, run: Run): Promise<Reply | "left out" | null> {
    const { choice, set, interrupt } = run;
    const recording = this.#recordings.find((r) => r.set === set && r.id === command.id)!;
    let clip: Clip;
    try {
      clip = await loadClip(serverStore, recording, () => SpeechModel.load(this.#shell.assets));
    } catch (error) {
      if (error instanceof NoSpeech) return "left out";
      this.#pauseNow(`${(error as Error).message} Press Continue to try again.`);
      return null;
    }
    if (this.#cancelled) return null;
    for (const wait of [...TRY_AGAIN_AFTER_MS, null]) {
      const sound: Uint8Array[] = [];
      let hopeless = false;
      const driver = new LabDriver({
        openSocket,
        onEvent: (event) => {
          if (event.type === "audio") sound.push(event.bytes);
          // Nothing helps here until a person has put the key or the credit right.
          if (event.type === "error") hopeless = event.error.kind === "auth" || event.error.kind === "quota";
        },
      });
      this.#driver = driver;
      try {
        run.model = (await driver.open(openMessage(choice, this.#shell.setup, command.id))).model;
        const record = await driver.speak({
          test_id: command.id, attempt: 1, clip, mode: choice.mode, silence_ms: choice.silence_ms, turns: choice.turns,
          ...(interrupt ? { interrupt_after_ms: INTERRUPT_AFTER_MS } : {}),
        });
        if (this.#cancelled) return null;
        // The way to the lab server says nothing about the model, so the sentence is played again.
        if (record.errors.some((e) => e.message === LINE_LOST)) throw new Error(LINE_LOST);
        if (!interrupt) record.verdict = scoreTurn(command, record);
        await this.#rest(BETWEEN_MS);
        return { command, record, sound };
      } catch (error) {
        if (this.#cancelled) return null;
        const { message } = error as Error;
        if (hopeless || wait === null) {
          this.#pauseNow(`${message} Press Continue to try this sentence again.`);
          return null;
        }
        this.#status.warn(`${message} Trying again in ${wait / 1000} seconds.`);
        await this.#rest(wait);
        if (this.#cancelled) return null;
      } finally {
        this.#driver = null;
        driver.close();
      }
    }
    return null;
  }

  /** A pause that Stop cuts short. */
  async #rest(ms: number): Promise<void> {
    const until = performance.now() + ms;
    while (!this.#cancelled && performance.now() < until) await new Promise((go) => setTimeout(go, 100));
  }

  #pauseNow(why: string): void {
    this.#paused = Promise.withResolvers();
    this.#cancelled = true;
    this.#driver?.close();
    const go = h("button", { type: "button", className: "main", onclick: () => {
      this.#goOn();
      this.#keepAwake();
    } }, "Continue");
    fill(this.#pause, h("h2", {}, "Paused"), h("p", { id: "why-paused" }, why), h("div", { className: "row" }, go));
    this.#pause.hidden = false;
    go.focus();
  }

  #goOn(): void {
    this.#pause.hidden = true;
    this.#paused?.resolve();
    this.#paused = null;
  }

  /** A screen that goes dark counts as the background. The browser drops this whenever the tab is hidden. */
  #keepAwake(): void {
    navigator.wakeLock.request("screen").then((lock) => void (this.#running ? (this.#awake = lock) : lock.release()), () => {});
  }

  #stopNow(): void {
    this.#stopped = this.#cancelled = true;
    this.#driver?.close();
    this.#goOn();
  }

  #setRunning(running: boolean): void {
    this.#running = running;
    this.#shell.busy(running);
    this.#settings.hidden = running;
    this.#live.hidden = !running;
    if (running) this.#keepAwake();
    else {
      this.#goOn();
      void this.#awake?.release();
    }
    // No button gets the focus: one press of Space would end a test that costs money, or start one.
    this.#draw();
  }

  /** Whoever still has to judge a reply must not read that it was right. */
  #score({ results }: Run): string {
    const cut = results.filter((r) => endingError(r.record) !== undefined).length;
    const wrong = results.filter((r) => r.record.verdict?.pass === false).length - cut;
    const unjudged = waiting(results);
    return `${results.length - cut - wrong - unjudged} right, ${wrong} wrong${cut > 0 ? `, ${cut} cut off by an error` : ""}${unjudged > 0 ? `, and ${unjudged} for you to judge` : ""}`;
  }

  // -- After a run ----------------------------------------------------------------------------------

  async #finish(run: Run): Promise<void> {
    const { results, interrupt, leftOut } = run;
    const how = this.#stopped ? "Stopped." : "Finished.";
    const without = leftOut.length > 0 ? ` Left out, because there is no speech in the recording: ${leftOut.map((say) => `“${say}”`).join(", ")} Record that again.` : "";
    if (results.length === 0) return this.#status.say(`${how} Nothing was played to the end, so nothing was saved.${without}`);
    const forEar = waiting(results);
    const score = interrupt ? `${plural(results.length, "reply", "replies")} talked over` : this.#score(run);
    this.#status.say(`${how} ${score}${forEar > 0 ? ", below" : ""}.${without}`);
    if (forEar > 0) {
      this.#ear.replaceChildren(earList(results.filter((r) => r.record.verdict?.needs_ear), (reply) => {
        // The newest row is on top.
        this.#rows.children[results.length - 1 - results.indexOf(reply)]!.replaceWith(this.#row(reply, interrupt));
        const left = waiting(results);
        this.#status.say(left > 0 ? `${plural(left, "reply", "replies")} left to judge.` : "Every reply is judged.");
        void this.#save(run);
      }));
    }
    await this.#save(run);
  }

  /** The server replaces a run that has the same id, so a mark given later is saved the same way. */
  #file({ id, choice, set, startedAt, endedAt, model, results }: Run): RunFile {
    return runFile({ id, kind: "commands", recordings: set }, startedAt, endedAt, choice, model, results.map((r) => r.record));
  }

  async #save(run: Run): Promise<void> {
    try {
      await api.saveRun(this.#file(run));
      this.#shell.unsaved(false);
      this.#status.element.append(" Saved.");
    } catch (error) {
      this.#shell.unsaved(true);
      this.#status.warn(`This run could not be saved. ${(error as Error).message}`);
      this.#status.element.append(" ", h("button", { type: "button", onclick: () => {
        this.#status.say("");
        void this.#save(run);
      } }, "Save it again"));
    }
  }

  #row({ command, record }: Reply, interrupted: boolean): HTMLElement {
    const { timings, verdict } = record;
    const cost = rupees(toInr(record.cost_usd, this.#shell.setup.prices));
    const problems = [...(verdict?.reasons ?? []), ...(verdict?.reasons.length ? [] : [errorText(record.errors)])].filter(Boolean);
    const [word, colour] =
      !verdict ? (record.errors.length > 0 ? ["Error", "problem"] : ["Done", ""])
      : !verdict.pass ? ["Wrong", "problem"]
      : verdict.needs_ear ? ["Needs your ear", ""] : ["Right", "good"];
    return h("tr", {},
      h("th", { scope: "row", className: "words" }, command.say),
      h("td", { className: "words" }, h("b", { className: colour }, word), problems.length > 0 && h("small", {}, problems.join(" "))),
      h("td", { className: "words" }, record.heard || "–"),
      h("td", { className: "words" }, record.calls.map((c) => callText(c.action, c.args)).join("; ") || "–"),
      h("td", { className: "words" }, record.said || "–"),
      h("td", {}, seconds(timings.reply_ms)),
      h("td", {}, seconds(timings.tool_call_ms)),
      interrupted && h("td", {}, timings.model_stop_ms === null ? "–" : `${timings.model_stop_ms} ms`),
      h("td", {}, cost));
  }
}

/** The commands whose newest try ended with an error, whichever run it was in. */
async function cutOff(candidate: string, set: RecordingSet): Promise<Set<string>> {
  const newest = new Map<string, boolean>();
  for (const { id, kind, candidate: of, recordings } of await api.runs()) {
    if (kind !== "commands" || of !== candidate || recordings !== set) continue;
    for (const record of (await api.run(id)).records) {
      if (record.verdict && !newest.has(record.test_id)) newest.set(record.test_id, endingError(record) !== undefined);
    }
  }
  return new Set([...newest].filter(([, cut]) => cut).map(([id]) => id));
}
