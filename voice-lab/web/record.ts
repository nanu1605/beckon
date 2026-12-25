/** The Record screen: goes through the test sentences one by one. The lab page and the recorder share it. */
import { encodeWav } from "../src/audio/pcm.ts";
import type { Lang, TestCommand } from "../src/content/types.ts";
import { FRAME_MS, INPUT_FORMAT, type RecordingSet } from "../src/contract.ts";
import type { Assets } from "./assets.ts";
import { Microphone } from "./audio/mic.ts";
import { SpeechModel, type SpeechWatcher } from "./audio/speech-model.ts";
import { blob, download, fill, h, LevelMeter, plural, Status, usesSpace } from "./dom.ts";
import { checkTake, exportZip, readZip, type RecordingStore, type Take } from "./recordings.ts";

export type Sentence = Pick<TestCommand, "id" | "say" | "lang" | "noise">;

/** `off`: the microphone is not on yet. `problem`: a take was not kept. `finished`: the round is complete. */
type State = "off" | "ready" | "recording" | "checking" | "problem" | "finished";

const LANGUAGES: Record<Lang, string> = { en: "English", hi: "Hindi", hg: "Hinglish" };
const ROUNDS: Record<RecordingSet, { name: string; hint: string }> = {
  clean: { name: "Round 1: quiet room", hint: "Sit where you normally sit, with the laptop's own microphone. Say each sentence once, the way you would say it to a person." },
  noise: { name: "Round 2: with noise", hint: "Switch on a fan, or play music without singing, as loud as you normally have it. Then say these sentences once more." },
};

const SILENCE_MS = 1_200;
const FRAME = (INPUT_FORMAT.sampleRate * FRAME_MS) / 1000;
/** What was heard just before the key went down belongs to the take. */
const LEAD_FRAMES = 300 / FRAME_MS;
const NOTHING_SAID_FRAMES = 8_000 / FRAME_MS;
const LONGEST_FRAMES = 30_000 / FRAME_MS;

export class RecordScreen {
  readonly element: HTMLElement;
  readonly #sentences: Sentence[];
  readonly #store: RecordingStore;
  readonly #assets: Assets;

  #state: State = "off";
  #set: RecordingSet = "clean";
  #at = 0;
  /** The sentence that was just saved, so that one key leads back to it. */
  #justSaved: number | null = null;
  /** `clean/open-chrome-en` for everything that is recorded. */
  #done = new Set<string>();
  #mic: Microphone | null = null;
  #model: SpeechModel | null = null;
  #watcher: SpeechWatcher | null = null;
  #lead: Int16Array[] = [];
  #take: Int16Array[] = [];
  /** A take that was not kept, so that it can be kept anyway. */
  #rejected: { samples: Int16Array; take: Take } | null = null;
  #player: HTMLAudioElement | null = null;

  readonly #status = new Status();
  readonly #rounds = { clean: this.#roundButton("clean"), noise: this.#roundButton("noise") };
  readonly #hint = h("p", { className: "quiet" });
  readonly #progress = h("progress", {});
  readonly #count = h("p", { className: "count" });
  readonly #language = h("p", { className: "language" });
  readonly #sentence = h("p", { className: "sentence", "aria-live": "polite" });
  readonly #next = h("p", { className: "next quiet" });
  readonly #stage = h("div", { className: "stage" }, this.#language, this.#sentence, this.#next);
  /** Has the focus whenever possible, so that Space always records. */
  readonly #main = h("button", { type: "button", className: "main large", onclick: () => void this.#press() });
  readonly #meter = new LevelMeter();
  readonly #micName = h("span", { className: "quiet" });
  readonly #back = h("button", { type: "button", onclick: () => this.#move(-1) }, "Back (←)");
  readonly #skip = h("button", { type: "button", onclick: () => this.#move(1) }, "Skip (→)");
  readonly #play = h("button", { type: "button", onclick: () => void this.#listen() }, "Hear it (P)");
  readonly #keep = h("button", { type: "button", onclick: () => void this.#keepAnyway() }, "Keep it anyway (K)");
  readonly #autoStop = h("input", { type: "checkbox", id: "auto-stop", checked: true, onchange: () => this.#main.focus({ preventScroll: true }) });
  readonly #download = h("button", { type: "button", onclick: () => void this.#export() }, "Download my recordings");
  readonly #file = h("input", { type: "file", id: "import-file", accept: ".zip,application/zip", onchange: () => void this.#import() });

  constructor(options: { sentences: Sentence[]; store: RecordingStore; assets: Assets }) {
    this.#sentences = options.sentences;
    this.#store = options.store;
    this.#assets = options.assets;
    this.element = h("section", { className: "record", "aria-label": "Record" },
      h("div", { className: "row" },
        h("div", { className: "row", role: "group", "aria-label": "Round" }, this.#rounds.clean, this.#rounds.noise),
        h("div", { className: "row progress" }, this.#progress, this.#count)),
      this.#hint,
      this.#stage,
      this.#status.element,
      h("div", { className: "row middle" }, this.#main, h("div", { className: "mic" }, this.#meter.element, this.#micName)),
      h("div", { className: "row" }, this.#back, this.#skip, this.#play, this.#keep,
        h("label", { htmlFor: "auto-stop", className: "check" }, this.#autoStop, "Stop by itself when I have finished")),
      h("details", { className: "files", ontoggle: () => this.#main.focus({ preventScroll: true }) }, h("summary", {}, "Keep a copy, or bring recordings in"),
        h("div", { className: "row" }, this.#download, h("label", { htmlFor: "import-file" }, "Bring in a zip from the recorder:"), this.#file)),
    );
    document.addEventListener("keydown", (event) => this.#onKey(event));
    this.#draw();
  }

  /** Called when the screen comes into view. */
  async show(): Promise<void> {
    try {
      this.#done = new Set((await this.#store.list()).map(({ set, id }) => `${set}/${id}`));
    } catch (error) {
      this.#status.warn((error as Error).message);
    }
    if (this.#nextMissing(-1) === null) this.#set = "noise";
    this.#goTo(this.#nextMissing(-1) ?? this.#list.length);
  }

  /** The microphone is on only while this screen is in use. */
  hide(): void {
    this.#mic?.close();
    this.#mic = null;
    this.#player?.pause();
    this.#setState("off");
  }

  // -- Where we are -----------------------------------------------------------------------------

  get #list(): Sentence[] {
    return this.#set === "clean" ? this.#sentences : this.#sentences.filter((s) => s.noise);
  }

  #isDone(sentence: Sentence): boolean {
    return this.#done.has(`${this.#set}/${sentence.id}`);
  }

  #nextMissing(after: number): number | null {
    const list = this.#list;
    const order = [...list.keys()].map((i) => (after + 1 + i) % list.length);
    return order.find((i) => !this.#isDone(list[i]!)) ?? null;
  }

  #goTo(at: number): void {
    this.#at = at;
    this.#justSaved = this.#rejected = null;
    this.#setState(at === this.#list.length ? "finished" : this.#mic ? "ready" : "off");
  }

  #move(by: number): void {
    if (this.#state === "recording" || this.#state === "checking") return;
    const last = this.#list.length;
    this.#status.say("");
    if (by < 0) this.#goTo(this.#justSaved ?? Math.max(0, this.#at - 1));
    // After the last sentence come those that were skipped.
    else this.#goTo(this.#at + 1 < last ? this.#at + 1 : (this.#nextMissing(-1) ?? last));
    this.#focus();
  }

  /** On a small screen the way to the button must not push the sentence out of sight. */
  #focus(): void {
    this.#main.focus();
    this.#stage.scrollIntoView({ block: "nearest" });
  }

  #setState(state: State): void {
    this.#state = state;
    this.#draw();
  }

  // -- Recording --------------------------------------------------------------------------------

  async #press(): Promise<void> {
    if (this.#main.disabled) return;
    if (this.#state === "off") await this.#switchOn();
    else if (this.#state === "recording") await this.#stop();
    else if (this.#state === "finished") this.#afterRound();
    else if (this.#state !== "checking") this.#start();
    this.#focus();
  }

  async #switchOn(): Promise<void> {
    this.#main.disabled = true;
    this.#lead = [];
    this.#status.say("Waiting for the microphone. If the browser asks, choose Allow.");
    try {
      const mic = await Microphone.open(this.#assets, (samples, at) => this.#hear(samples, at));
      // The owner has gone to another tab in the meantime.
      if (this.element.offsetParent === null) mic.close();
      else this.#mic = mic;
      mic.onlost = (): void => {
        this.#mic?.close();
        this.#mic = null;
        this.#setState("off");
        this.#status.warn("The microphone was unplugged or switched off. Plug it in and switch it on again. Everything recorded so far is kept.");
      };
      this.#status.say("");
    } catch (error) {
      this.#status.warn((error as Error).message);
    }
    if (this.#mic && !this.#model) {
      this.#status.say("Getting ready. The first time takes a moment.");
      try {
        this.#model = await SpeechModel.load(this.#assets);
        this.#status.say("");
      } catch {
        this.#autoStop.checked = false;
        this.#autoStop.disabled = true;
        this.#status.warn("The part that notices when you have finished could not be loaded. Press Space yourself after each sentence, or reload the page to try again.");
      }
    }
    this.#main.disabled = false;
    this.#goTo(this.#at);
  }

  #start(): void {
    this.#player?.pause();
    this.#rejected = null;
    this.#take = [...this.#lead];
    this.#watcher =
      this.#model?.watch(SILENCE_MS, { onStart: () => {}, onEnd: () => void (this.#autoStop.checked && this.#stop()) }) ?? null;
    this.#status.say("");
    this.#setState("recording");
  }

  #hear(samples: Int16Array, at: number): void {
    if (this.#mic) this.#meter.level = this.#mic.level;
    this.#lead.push(samples);
    if (this.#lead.length > LEAD_FRAMES) this.#lead.shift();
    if (this.#state !== "recording") return;
    this.#take.push(samples);
    this.#watcher?.push(samples, at);
    const silent = this.#watcher?.lastSoundAt === 0 && this.#take.length > NOTHING_SAID_FRAMES;
    if (silent || this.#take.length > LONGEST_FRAMES) void this.#stop();
  }

  async #stop(): Promise<void> {
    if (this.#state !== "recording") return;
    this.#setState("checking");
    const samples = new Int16Array(this.#take.length * FRAME);
    for (const [i, frame] of this.#take.entries()) samples.set(frame, i * FRAME);
    const { id, say } = this.#list[this.#at]!;
    const take = await checkTake(id, this.#set, samples, this.#model, new Date().toISOString(), say);
    if (take.problem) this.#reject(samples, take, `${take.problem} Press Space to try again.`);
    else await this.#save(samples, take);
  }

  async #save(samples: Int16Array, take: Take): Promise<void> {
    const { id, say } = this.#list[this.#at]!;
    try {
      await this.#store.save(this.#set, id, encodeWav(samples, INPUT_FORMAT.sampleRate), take.label);
    } catch (error) {
      return this.#reject(samples, take, `This take could not be saved. ${(error as Error).message} Press K to save it again.`);
    }
    this.#done.add(`${this.#set}/${id}`);
    const spoken = (take.label.speech_end_ms - take.label.speech_start_ms) / 1000;
    const saved = this.#at;
    this.#goTo(this.#nextMissing(saved) ?? this.#list.length);
    this.#justSaved = saved;
    this.#status.say(`Saved: “${say}” (${spoken.toFixed(1)} seconds). Press ← to hear it or to say it again.`);
  }

  #reject(samples: Int16Array, take: Take, why: string): void {
    this.#rejected = { samples, take };
    this.#setState("problem");
    this.#status.warn(why);
  }

  async #keepAnyway(): Promise<void> {
    if (!this.#rejected) return;
    const { samples, take } = this.#rejected;
    this.#setState("checking");
    await this.#save(samples, take);
    this.#focus();
  }

  async #listen(): Promise<void> {
    this.#player?.pause();
    try {
      const wav = this.#rejected
        ? encodeWav(this.#rejected.samples, INPUT_FORMAT.sampleRate)
        : await this.#store.read(this.#set, this.#list[this.#at]!.id);
      this.#player = new Audio(URL.createObjectURL(blob(wav, "audio/wav")));
      await this.#player.play();
    } catch (error) {
      this.#status.warn(`This recording could not be played. ${(error as Error).message}`);
    }
    this.#focus();
  }

  // -- Rounds and files -------------------------------------------------------------------------

  #roundButton(set: RecordingSet): HTMLButtonElement {
    return h("button", { type: "button", onclick: () => this.#chooseRound(set) });
  }

  #chooseRound(set: RecordingSet): void {
    if (this.#state === "recording" || this.#state === "checking") return;
    this.#set = set;
    this.#status.say("");
    this.#goTo(this.#nextMissing(-1) ?? this.#list.length);
    this.#focus();
  }

  /** The main button of a finished round. */
  #afterRound(): void {
    if (this.#set === "clean") this.#chooseRound("noise");
    else void this.#export();
  }

  async #export(): Promise<void> {
    if (this.#done.size === 0) return this.#status.warn("There is nothing to download yet. Record a sentence first.");
    this.#status.say("Packing your recordings.");
    try {
      download(await exportZip(this.#store), "application/zip", `beckon-recordings-${new Date().toISOString().slice(0, 10)}.zip`);
      this.#status.say(`${plural(this.#done.size, "recording is", "recordings are")} in your Downloads folder now, in one zip file.`);
    } catch (error) {
      this.#status.warn(`The zip could not be made. ${(error as Error).message}`);
    }
    this.#main.focus({ preventScroll: true });
  }

  async #import(): Promise<void> {
    const file = this.#file.files?.[0];
    if (!file) return;
    this.#file.disabled = true;
    this.#status.say("Reading the zip.");
    try {
      const known = new Map(this.#sentences.map((s) => [s.id, s.say]));
      const { recordings, problems } = await readZip(new Uint8Array(await file.arrayBuffer()), known, () => SpeechModel.load(this.#assets));
      const twice = recordings.filter(({ set, id }) => this.#done.has(`${set}/${id}`)).length;
      const question = `${plural(twice, "sentence in this zip is", "sentences in this zip are")} already recorded here. Replace what is here with the zip?`;
      if (twice > 0 && !confirm(question)) {
        this.#status.say("Nothing was brought in.");
        return;
      }
      for (const [i, { set, id, wav, label }] of recordings.entries()) {
        this.#status.say(`Bringing in ${i + 1} of ${recordings.length}.`);
        await this.#store.save(set, id, wav, label);
        this.#done.add(`${set}/${id}`);
      }
      this.#goTo(this.#nextMissing(-1) ?? this.#list.length);
      const summary = `${plural(recordings.length, "recording was", "recordings were")} brought in.`;
      if (problems.length > 0) this.#status.warn(`${summary} Left out: ${problems.join(" ")}`);
      else this.#status.say(summary);
    } catch (error) {
      this.#status.warn((error as Error).message);
    } finally {
      this.#file.disabled = false;
      this.#file.value = "";
    }
  }

  #onKey(event: KeyboardEvent): void {
    // Not while typing, choosing a tab, or on another screen.
    if (this.element.offsetParent === null || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
    if (event.target instanceof Element && event.target.closest("[role=tablist], input:not([type=checkbox])")) return;
    const keys: Record<string, () => void> = {
      " ": () => void this.#press(),
      ArrowLeft: () => this.#move(-1),
      ArrowRight: () => this.#move(1),
      p: () => (this.#play.hidden ? undefined : void this.#listen()),
      k: () => void this.#keepAnyway(),
    };
    const action = keys[event.key.toLowerCase()] ?? keys[event.key];
    if (!action || (event.key === " " && usesSpace(event.target) && event.target !== this.#main)) return;
    event.preventDefault();
    action();
  }

  // -- Drawing ----------------------------------------------------------------------------------

  #draw(): void {
    const list = this.#list;
    const sentence = list[this.#at];
    const count = (set: RecordingSet): string => {
      const all = this.#sentences.filter((s) => set === "clean" || s.noise);
      return `${all.filter((s) => this.#done.has(`${set}/${s.id}`)).length} of ${all.length}`;
    };
    for (const set of ["clean", "noise"] as const) {
      this.#rounds[set].textContent = `${ROUNDS[set].name}, ${count(set)}`;
      this.#rounds[set].setAttribute("aria-pressed", String(set === this.#set));
    }
    this.#hint.textContent = ROUNDS[this.#set].hint;
    this.#progress.max = list.length;
    this.#progress.value = list.filter((s) => this.#isDone(s)).length;
    this.#progress.setAttribute("aria-label", `${count(this.#set)} recorded`);
    this.#count.textContent = `${count(this.#set)} recorded`;

    if (sentence) {
      this.#language.textContent = `${LANGUAGES[sentence.lang]}, sentence ${this.#at + 1}${this.#isDone(sentence) ? ", recorded" : ""}`;
      this.#sentence.textContent = sentence.say;
      const after = this.#nextMissing(this.#at);
      const next = after === null || after === this.#at ? undefined : list[after];
      this.#next.textContent = next ? `Next: ${next.say}` : "This is the last one.";
    } else {
      this.#language.textContent = "Finished";
      this.#sentence.textContent = this.#set === "clean" ? "Round 1 is complete." : "Everything is recorded.";
      const again = this.#sentences.filter((s) => s.noise).length;
      this.#next.textContent = this.#set === "clean" ? `Round 2 repeats ${again} of the sentences with noise in the background.` : "Download a copy to be safe. The recordings are also kept here.";
    }

    const labels: Record<State, [string, string]> = {
      off: ["Switch on the microphone", "Space"],
      ready: [sentence && this.#isDone(sentence) ? "Record it again" : "Record", "Space"],
      recording: ["Speak now. Press to stop", "Space"],
      checking: ["Checking", ""],
      problem: ["Try again", "Space"],
      finished: [this.#set === "clean" ? "Start round 2" : "Download my recordings", "Space"],
    };
    const [label, key] = labels[this.#state];
    fill(this.#main, label, key && h("kbd", {}, key));
    this.element.dataset["state"] = this.#state;
    const busy = this.#state === "recording" || this.#state === "checking";
    for (const button of [this.#play, this.#rounds.clean, this.#rounds.noise]) button.disabled = busy;
    this.#back.disabled = busy || this.#at === 0;
    this.#skip.disabled = busy || !sentence;
    this.#play.hidden = !this.#rejected && !(sentence && this.#isDone(sentence));
    this.#keep.hidden = this.#state !== "problem";
    this.#micName.textContent = this.#mic ? this.#mic.name : "The microphone is off";
    if (!this.#mic) this.#meter.level = -60;
  }
}
