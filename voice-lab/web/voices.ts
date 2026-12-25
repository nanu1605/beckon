/** The Voices tab: every voice says the same two sentences, and the owner rates it. */
import { LabDriver } from "../src/client/driver.ts";
import type { CandidateStatus, Character, Rating, VoiceChoice } from "../src/contract.ts";
import { api, openSocket } from "./api.ts";
import { Player } from "./audio/player.ts";
import { errorText, fill, h, plural, ScoreButtons, Status } from "./dom.ts";
import { candidateName, CHARACTERS, openMessage, voicesFor, whatIsMissing } from "./session-form.ts";
import type { Shell, Tab } from "./shell.ts";

/** What the assistant says most: that something is done, with a name and a number in it. */
const ENGLISH = "Good evening, Chrome is open and your meeting starts in ten minutes.";
const HINGLISH = "Theek hai, volume tees par kar diya, aur aapki meeting das minute mein shuru hogi.";
/** For voices that read Hindi only in its own script. In a talk, they never get it in another one. */
const IN_DEVANAGARI = "ठीक है, volume तीस पर कर दिया, और आपकी meeting दस मिनट में शुरू होगी।";

export class VoicesTab implements Tab {
  readonly element: HTMLElement;
  readonly #shell: Shell;
  readonly #status = new Status();
  readonly #list = h("div");
  #ratings: Rating[] = [];
  #busy = false;

  constructor(shell: Shell) {
    this.#shell = shell;
    this.element = h("div", { className: "voices-tab" },
      h("p", {}, "Each voice says one sentence in English and one in Hinglish. Listen for a calm, clear voice that suits the character. 1 is poor, 5 is excellent."),
      ...[ENGLISH, HINGLISH].map((sentence) => h("p", { className: "quiet" }, `“${sentence}”`)),
      this.#status.element,
      this.#list);
  }

  async show(): Promise<void> {
    try {
      this.#ratings = await api.ratings();
    } catch (error) {
      this.#status.warn((error as Error).message);
    }
    // Drawn once, so that a number that was picked but not saved is still there after a look at another tab.
    if (this.#list.childElementCount === 0) fill(this.#list, ...this.#shell.setup.candidates.map((candidate) => this.#candidate(candidate)));
  }

  #candidate(candidate: CandidateStatus): HTMLElement {
    return h("section", { className: "candidate" },
      h("h2", {}, candidateName(candidate)),
      !candidate.ready && h("p", { className: "problem" }, `Not ready: ${whatIsMissing(candidate)}.`),
      h("div", { className: "two" }, ...(["sterling", "vesper"] as const).map((character) =>
        h("section", { className: "panel", "data-character": character }, h("h3", {}, CHARACTERS[character]),
          ...voicesFor(candidate, character).map((voice) => this.#voice(candidate, character, voice))))));
  }

  #voice(candidate: CandidateStatus, character: Character, voice: VoiceChoice): HTMLElement {
    const about = `${voice.id} as ${CHARACTERS[character]}`;
    const average = h("p", { className: "quiet" });
    const save = h("button", { type: "button", className: "small", hidden: true, "aria-label": `Save the rating for ${about}` }, "Save");
    const rating = new ScoreButtons(`Rating for ${about}`, () => (save.hidden = false));
    // One rating each time it is heard, because every rating counts towards the average.
    rating.disabled = true;
    const showAverage = (): void => {
      const scores = this.#ratings.filter((r) => r.question === "voice" && r.candidate === candidate.id && r.voice === voice.id && r.character === character).map((r) => r.score);
      const mean = scores.reduce((sum: number, score) => sum + score, 0) / scores.length;
      average.textContent = scores.length === 0 ? "Not rated yet" : `Rated ${mean.toFixed(1)} on average (${plural(scores.length, "rating")})`;
    };
    save.onclick = async (): Promise<void> => {
      const mark: Rating = { at: new Date().toISOString(), candidate: candidate.id, voice: voice.id, character, question: "voice", score: rating.score!, note: "" };
      save.disabled = true;
      try {
        await api.rate(mark);
        this.#ratings.push(mark);
        rating.score = null;
        rating.disabled = save.hidden = true;
        showAverage();
        this.#status.say(`Saved: ${mark.score} of 5 for ${about}.`);
      } catch (error) {
        this.#status.warn(`The rating could not be saved. ${(error as Error).message}`);
      } finally {
        save.disabled = false;
      }
    };
    showAverage();
    const hear = h("button", { type: "button", disabled: !candidate.ready, "aria-label": `Hear ${about}`, onclick: async () => {
      if (await this.#hear(candidate, character, voice, about)) rating.disabled = false;
    } }, "Hear it");
    return h("div", { className: "voice" },
      h("div", {}, h("b", {}, voice.id), h("p", { className: "quiet" }, voice.note)),
      hear, h("div", {}, h("div", { className: "row" }, rating.element, save), average));
  }

  /** True when the voice said something. */
  async #hear(candidate: CandidateStatus, character: Character, voice: VoiceChoice, about: string): Promise<boolean> {
    if (this.#busy) {
      this.#status.say("One voice at a time. Wait until this one has finished.");
      return false;
    }
    this.#busy = true;
    this.#shell.busy(true);
    this.#status.say(`Connecting to ${candidate.name} for ${about}.`);
    let player: Player | null = null;
    let driver: LabDriver | null = null;
    try {
      // A connection cannot ask for the password, so this makes sure that we are signed in.
      await api.setup();
      player = await Player.open(this.#shell.assets);
      const speaker = player;
      driver = new LabDriver({ openSocket, onEvent: (event) => void (event.type === "audio" && speaker.play(event.bytes)) });
      await driver.open(openMessage({ candidate, character, voice: voice.id, silence_ms: this.#shell.setup.defaults.silence_ms, turns: "client" }, this.#shell.setup));
      this.#status.say(`${about} is speaking.`);
      // One by one, as in a talk: the backup chain reads a whole answer in the language of the question.
      for (const sentence of [ENGLISH, voice.hindi_script ? IN_DEVANAGARI : HINGLISH]) {
        driver.sendText("voice", `This is a test of your voice. Say this sentence exactly as it is written, and nothing else: "${sentence}"`);
        const { errors, assistant_seconds } = await driver.finishTurn();
        await player.end();
        if (assistant_seconds > 0) continue;
        this.#status.warn(`${about} said nothing. ${errorText(errors)} Try again in a moment.`);
        return false;
      }
      this.#status.say(`That was ${about}. Rate it, or hear the next one.`);
      return true;
    } catch (error) {
      this.#status.warn((error as Error).message);
      return false;
    } finally {
      driver?.close();
      player?.close();
      this.#busy = false;
      this.#shell.busy(false);
    }
  }
}
