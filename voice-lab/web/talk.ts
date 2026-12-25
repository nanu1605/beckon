/** The Talk tab: a live conversation with one model, with the times of every turn. */
import type { DriverEvent } from "../src/client/driver.ts";
import { LiveTalk, type Phase } from "../src/client/live.ts";
import type { RunFile, TurnRecord } from "../src/contract.ts";
import { toInr } from "../src/cost.ts";
import { runId } from "../src/run-id.ts";
import { api, openSocket } from "./api.ts";
import { Microphone } from "./audio/mic.ts";
import { Player } from "./audio/player.ts";
import { SpeechModel } from "./audio/speech-model.ts";
import { callText, errorText, fill, h, LevelMeter, plural, rupees, ScoreButtons, seconds, Status, usesSpace } from "./dom.ts";
import { replyWav, runFile } from "./runs.ts";
import { candidateName, CHARACTERS, openMessage, SessionForm, type SessionChoice } from "./session-form.ts";
import type { Shell, Tab } from "./shell.ts";

/** Everything that lives as long as one conversation. */
interface Conversation {
  /** Of the saved run. */
  id: string;
  talk: LiveTalk;
  mic: Microphone;
  player: Player;
  choice: SessionChoice;
  model: string;
  startedAt: Date;
  records: TurnRecord[];
}

export class TalkTab implements Tab {
  readonly element: HTMLElement;
  readonly #shell: Shell;
  #now: Conversation | null = null;
  /** The button or the key is down (hold-to-talk), or listening is on (hands-free). */
  #on = false;
  #phase: Phase = "quiet";

  readonly #form: SessionForm;
  readonly #connect = h("button", { type: "button", className: "main", onclick: () => void this.#start() }, "Connect");
  readonly #settings: HTMLElement;
  readonly #status = new Status();
  readonly #button = h("button", { type: "button", className: "main talk" });
  readonly #phaseLine = h("p", { className: "phase" });
  readonly #meter = new LevelMeter();
  readonly #micName = h("p", { className: "quiet" });
  readonly #end = h("button", { type: "button", onclick: () => void this.#finish() }, "End the talk");
  /** Takes the place of the settings during a talk. */
  readonly #live = h("div", { className: "live", hidden: true }, this.#button, this.#phaseLine, this.#meter.element, this.#micName, this.#end);
  readonly #ratings = h("form", { className: "panel", hidden: true, tabIndex: -1 });
  /** The conversation and its times. Out of sight until there is one. */
  readonly #talked: HTMLElement;
  readonly #transcript: Transcript;
  readonly #rows = h("tbody");
  /** Numbers were picked for the last talk and not saved. */
  #unrated: () => boolean = () => false;
  /** The newest line of the table, which can still change. */
  #last: { record: TurnRecord; row: HTMLElement } | null = null;

  constructor(shell: Shell) {
    this.#shell = shell;
    this.#form = new SessionForm(shell.setup, { handsFree: "Hands-free: I just talk", hold: "Hold to talk" }, () => this.#draw());
    this.#transcript = new Transcript();
    this.#settings = h("div", { className: "settings" }, this.#form.element, h("div", { className: "row" }, this.#connect));
    this.#talked = h("div", { className: "talked", hidden: true },
      h("div", { className: "conversation" }, this.#live, this.#transcript.element),
      h("table", {}, h("caption", {}, "Every turn of this talk"),
        h("thead", {}, h("tr", {}, ...[
          "Turn", "What it heard", "Reply, from your last word", "Reply, from the end of the turn", "First action",
          "Stopped after you spoke over it", "Speech in all", "Cost",
        ].map((title) => h("th", { scope: "col" }, title)))),
        this.#rows));
    this.element = h("div", { className: "talk-tab" }, this.#settings, this.#status.element, this.#ratings, this.#talked);
    this.#button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      this.#button.setPointerCapture(event.pointerId);
      this.#down();
    });
    for (const name of ["pointerup", "pointercancel"]) this.#button.addEventListener(name, () => this.#up());
    // Screen readers click without a pointer. They cannot hold, so one click starts and one ends.
    this.#button.addEventListener("click", (event) => {
      if (event.detail === 0) (this.#on && this.#holding ? this.#up() : this.#down());
    });
    document.addEventListener("keydown", (event) => this.#onKey(event, () => !event.repeat && this.#down()));
    document.addEventListener("keyup", (event) => this.#onKey(event, () => this.#up()));
    // The key can be let go in another window, and then this page never hears of it.
    window.addEventListener("blur", () => this.#up());
    this.#draw();
  }

  get #holding(): boolean {
    return (this.#now?.choice ?? this.#form.read()).mode === "push-to-talk";
  }

  // -- Starting and ending ------------------------------------------------------------------------

  async #start(): Promise<void> {
    if (this.#unrated() && !confirm("You picked numbers for the last talk and did not save them. Start a new talk without them?")) return;
    const choice = this.#form.read();
    this.#shell.busy(true);
    this.#form.disabled = this.#connect.disabled = true;
    this.#ratings.hidden = true;
    this.#last = null;
    this.#rows.replaceChildren();
    this.#transcript.clear(CHARACTERS[choice.character]);
    let mic: Microphone | undefined;
    let player: Player | undefined;
    try {
      // A connection cannot ask for the password, so this makes sure that we are signed in.
      await api.setup();
      const speech = choice.mode === "hands-free" ? await this.#loadSpeechModel() : null;
      if (choice.mode === "hands-free" && !speech) return this.#stopped();
      this.#status.say("Waiting for the microphone. If the browser asks, choose Allow.");
      mic = await Microphone.open(this.#shell.assets, (samples, at) => {
        this.#now?.talk.hear(samples, at);
        if (mic) this.#meter.level = mic.level;
      });
      player = await Player.open(this.#shell.assets);
      this.#status.say(`Connecting to ${choice.candidate.name}.`);
      const talk = new LiveTalk({
        openSocket,
        speaker: player,
        watch: speech && ((events) => speech.watch(choice.silence_ms, events)),
        turns: choice.turns,
        onPhase: (phase) => this.#setPhase(phase),
        onTurnStart: () => this.#transcript.startTurn(),
        onEvent: (event) => {
          // While connecting, a refusal is shown beside the settings and nowhere else.
          if (this.#now) this.#transcript.add(event);
          // What was heard, and what it cost, can come after the end of a turn.
          if (event.type === "caption" || event.type === "usage") this.#drawLast();
        },
        onTurn: (record, sound) => this.#onTurn(record, sound),
        onClosed: (reason) => void this.#finish(reason),
      });
      const ready = await talk.open(openMessage(choice, this.#shell.setup));
      const startedAt = new Date();
      this.#now = { id: runId(startedAt, "talk", choice.candidate.id), talk, mic, player, choice, model: ready.model, startedAt, records: [] };
      mic.onlost = (): void => void this.#finish("The microphone was unplugged or switched off.");
      this.#micName.textContent = mic.name;
      this.#status.say(`Connected to ${candidateName(choice.candidate)} in ${seconds(ready.connect_ms)}. The voice is ${choice.voice}.`);
      this.#talked.hidden = false;
      this.#setPhase("quiet");
      this.#button.focus();
    } catch (error) {
      mic?.close();
      player?.close();
      this.#status.warn((error as Error).message);
      this.#stopped();
    }
  }

  async #loadSpeechModel(): Promise<SpeechModel | null> {
    this.#status.say("Loading speech detection. The first time takes a moment.");
    try {
      return await SpeechModel.load(this.#shell.assets);
    } catch {
      this.#form.chooseHold();
      this.#status.warn("Speech detection could not be loaded, so hands-free talk does not work now. Hold to talk is chosen instead: press Connect to go on with it, or reload the page to try again.");
      return null;
    }
  }

  /** Ends the talk and keeps it. `reason` is set when it ended by itself. */
  async #finish(reason?: string): Promise<void> {
    const now = this.#now;
    if (!now) return;
    this.#end.disabled = true;
    now.talk.close();
    this.#now = null;
    now.mic.close();
    now.player.close();
    this.#stopped();
    const ended = reason ? `The talk has ended. ${reason} ` : "";
    if (now.records.length === 0) {
      this.#say(reason, `${ended}Nothing was said, so nothing was saved.`);
      return;
    }
    this.#askForRatings(now.choice);
    await this.#save(this.#file(now), ended, reason);
  }

  #file({ id, choice, startedAt, model, records }: Conversation): RunFile {
    return runFile({ id, kind: "talk", recordings: "live" }, startedAt, new Date(), choice, model, records);
  }

  async #save(run: RunFile, ended: string, reason: string | undefined): Promise<void> {
    try {
      await api.saveRun(run);
      this.#shell.unsaved(false);
      this.#say(reason, `${ended}Saved, with ${plural(run.records.length, "turn")}.`);
    } catch (error) {
      this.#shell.unsaved(true);
      this.#status.warn(`${ended}The talk could not be saved. ${(error as Error).message}`);
      const again = h("button", { type: "button", onclick: () => void this.#save(run, ended, reason) }, "Save it again");
      this.#status.element.append(" ", again);
    }
  }

  #say(reason: string | undefined, text: string): void {
    if (reason) this.#status.warn(text);
    else this.#status.say(text);
  }

  #stopped(): void {
    this.#shell.busy(false);
    this.#form.disabled = this.#connect.disabled = this.#end.disabled = false;
    this.#on = false;
    this.#draw();
  }

  /** The two marks that make the Hinglish score (spec 6.5). */
  #askForRatings(choice: SessionChoice): void {
    const questions = [
      { question: "understanding", text: "How well did it understand you?" },
      { question: "natural", text: "How natural did it sound?" },
    ] as const;
    const rows = questions.map(({ question, text }) => ({
      question, text, buttons: new ScoreButtons(text, () => (save.disabled = rows.some((row) => row.buttons.score === null))),
    }));
    this.#unrated = () => !this.#ratings.hidden && rows.some((row) => row.buttons.score !== null);
    const note = h("input", { type: "text", maxLength: 500 });
    const save = h("button", { type: "submit", className: "main", disabled: true }, "Save the ratings");
    const problem = new Status();
    this.#ratings.replaceChildren(
      h("h2", {}, `How was ${CHARACTERS[choice.character]} with ${choice.candidate.name}?`),
      h("p", { className: "quiet" }, "1 is poor, 5 is excellent. Think of the Hindi and Hinglish parts above all."),
      ...rows.map(({ text, buttons }) => h("div", { className: "row" }, h("span", { className: "question" }, text), buttons.element)),
      h("label", { className: "field" }, h("span", {}, "Anything you noticed (optional)"), note),
      h("div", { className: "row" }, save, h("button", { type: "button", onclick: () => (this.#ratings.hidden = true) }, "Skip")),
      problem.element,
    );
    this.#ratings.onsubmit = async (event): Promise<void> => {
      event.preventDefault();
      save.disabled = true;
      try {
        for (const { question, buttons } of rows) {
          const { character, voice, candidate } = choice;
          await api.rate({ at: new Date().toISOString(), candidate: candidate.id, voice, character, question, score: buttons.score!, note: note.value.trim() });
        }
        this.#ratings.hidden = true;
        this.#status.say("Your ratings are saved.");
      } catch (error) {
        save.disabled = false;
        problem.warn(`The ratings could not be saved. ${(error as Error).message}`);
      }
    };
    this.#ratings.hidden = false;
    this.#ratings.focus();
  }

  // -- While talking --------------------------------------------------------------------------------

  #down(): void {
    if (!this.#now || (this.#holding && this.#on)) return;
    this.#on = !this.#on;
    this.#status.say("");
    if (this.#holding) this.#now.talk.press();
    else this.#now.talk.listen(this.#on);
    this.#draw();
  }

  #up(): void {
    if (!this.#now || !this.#holding || !this.#on) return;
    const before = this.#phase;
    this.#on = false;
    const long = this.#now.talk.release();
    // A tap that silenced the assistant did what it was meant to do.
    if (!long && before === "user") this.#status.say("That was too short to hear anything. Hold the button while you speak.");
    this.#draw();
  }

  #onKey(event: KeyboardEvent, action: () => void): void {
    const here = event.target === this.#button;
    if (event.key !== " " && !(event.key === "Enter" && here)) return;
    if (!this.#now || this.element.offsetParent === null || (usesSpace(event.target) && !here)) return;
    event.preventDefault();
    action();
  }

  #setPhase(phase: Phase): void {
    this.#phase = phase;
    this.#draw();
  }

  #onTurn(record: TurnRecord, sound: Uint8Array[]): void {
    const now = this.#now;
    if (!now) return;
    now.records.push(record);
    // Saved as it grows, so that no more than the last turn can be lost.
    void api.saveRun(this.#file(now)).catch(() => {});
    this.#last = { record, row: h("tr") };
    this.#drawLast();
    this.#rows.append(this.#last.row);
    if (sound.length === 0) return;
    const { candidate, voice, character } = now.choice;
    const keep = h("button", { type: "button", className: "small", onclick: async () => {
      keep.disabled = true;
      try {
        await api.saveClip({ candidate: candidate.id, voice, character, said: record.said }, replyWav(sound));
        keep.textContent = "Kept. You find it under Results";
      } catch (error) {
        keep.disabled = false;
        this.#status.warn(`The reply could not be kept. ${(error as Error).message}`);
      }
      this.#button.focus();
    } }, "Keep this reply");
    this.#transcript.addTo(Number(record.test_id), keep);
  }

  #drawLast(): void {
    if (!this.#last) return;
    const { record, row } = this.#last;
    const { timings } = record;
    const stop = timings.playback_stop_ms === null ? "–" : `${timings.playback_stop_ms} ms`;
    const model = timings.model_stop_ms === null ? null : h("small", {}, `the model: ${timings.model_stop_ms} ms`);
    fill(row,
      h("th", { scope: "row" }, record.test_id),
      h("td", { className: "words" }, record.heard || "–", record.errors.length > 0 && h("small", { className: "problem" }, errorText(record.errors))),
      h("td", {}, seconds(timings.reply_ms)),
      h("td", {}, seconds(timings.reply_after_end_ms)),
      h("td", {}, seconds(timings.tool_call_ms)),
      h("td", {}, stop, model),
      h("td", {}, `${(record.user_seconds + record.assistant_seconds).toFixed(1)} s`),
      h("td", {}, rupees(toInr(record.cost_usd, this.#shell.setup.prices))));
  }

  #draw(): void {
    const live = this.#now !== null;
    const holding = this.#holding;
    const { character } = this.#now?.choice ?? this.#form.read();
    const name = CHARACTERS[character];
    this.element.dataset["character"] = character;
    this.#settings.hidden = live;
    this.#live.hidden = !live;
    this.#button.textContent = holding ? (this.#on ? "Let go when you have finished" : "Hold to talk") : this.#on ? "Stop listening" : "Start listening";
    this.#button.setAttribute("aria-pressed", String(this.#on));
    this.element.dataset["phase"] = this.#phase;
    const quiet = holding ? "Ready. Hold the button or the Space key while you speak." : this.#on ? "Listening. Just speak." : "Not listening. Press the button or the Space key to start.";
    const phases: Record<Phase, string> = {
      quiet,
      user: "I can hear you.",
      waiting: "Waiting for the reply.",
      assistant: holding ? `${name} is speaking. Hold the button to interrupt.` : `${name} is speaking. Speak to interrupt.`,
      stopping: "Stopping the reply.",
    };
    this.#phaseLine.textContent = phases[this.#phase];
  }
}

/** Both sides of the conversation, with tool calls as short lines in between. */
class Transcript {
  readonly element: HTMLElement;
  readonly #list = h("ol", { className: "turns" });
  readonly #calls = new Map<string, HTMLElement>();
  #name = "";
  #turn: HTMLElement | null = null;
  #you: HTMLElement | null = null;
  /** The sentence that the assistant is still speaking. */
  #open: HTMLElement | null = null;

  constructor() {
    this.element = h("section", { className: "transcript", "aria-label": "Transcript", role: "log", tabIndex: 0 }, this.#list);
  }

  clear(name: string): void {
    this.#name = name;
    this.#turn = this.#you = this.#open = null;
    this.#calls.clear();
    this.#list.replaceChildren(h("li", { className: "quiet" }, "What you say and what the assistant says will be written here."));
  }

  startTurn(): void {
    if (!this.#turn) this.#list.replaceChildren();
    this.#you = h("span", {}, "…");
    this.#turn = h("li", {}, h("p", { className: "you" }, h("b", {}, "You"), this.#you));
    this.#open = null;
    this.#list.append(this.#turn);
    this.#scroll();
  }

  add(event: DriverEvent): void {
    if (event.type === "caption" && event.who === "user" && this.#you) this.#you.textContent = event.text;
    else if (event.type === "caption" && event.who === "assistant") {
      // The same line until the model says that it is final, also when it does something in between:
      // some send everything they have said in the turn each time.
      this.#open ??= this.#line("them", h("b", {}, this.#name), h("span"));
      this.#open.lastElementChild!.textContent = event.text;
      // Empty when the user spoke before anything of it was heard.
      if (event.final && event.text === "") this.#open.remove();
      if (event.final) this.#open = null;
    } else if (event.type === "tool.call") {
      this.#calls.set(event.call_id, this.#line("tool", callText(event.action, event.args)));
    } else if (event.type === "tool.result") {
      this.#calls.get(event.call_id)?.append(`: ${event.result.code.replaceAll("_", " ")}`);
    } else if (event.type === "error") this.#line("problem", event.error.message);
    else return;
    this.#scroll();
  }

  /** Adds something under turn number `n`. */
  addTo(n: number, node: HTMLElement): void {
    this.#list.children[n - 1]?.append(node);
    this.#scroll();
  }

  #line(className: string, ...children: (Node | string)[]): HTMLElement {
    const line = h("p", { className }, ...children);
    (this.#turn ?? this.#list).append(line);
    return line;
  }

  #scroll(): void {
    this.element.scrollTop = this.element.scrollHeight;
  }
}
