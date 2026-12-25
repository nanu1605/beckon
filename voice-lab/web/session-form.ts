/** The choices that a talk and a test run share: which model, whose voice, and how a turn ends. */
import type { CandidateStatus, Character, OpenMessage, SetupReply, TurnDetection, VoiceChoice } from "../src/contract.ts";
import { fill, h } from "./dom.ts";

export const CHARACTERS: Record<Character, string> = { sterling: "Sterling", vesper: "Vesper" };

export interface SessionChoice {
  candidate: CandidateStatus;
  character: Character;
  voice: string;
  mode: "hands-free" | "push-to-talk";
  silence_ms: number;
  turns: TurnDetection;
}

export const candidateName = (candidate: CandidateStatus): string =>
  candidate.letter === "-" ? candidate.name : `${candidate.letter}. ${candidate.name}`;
export const whatIsMissing = (candidate: CandidateStatus): string => `${candidate.missing.join(" and ")} not set on the server`;
export const voicesFor = (candidate: CandidateStatus, character: Character): VoiceChoice[] =>
  candidate.voices.filter((v) => v.suits === character || v.suits === "either");

export const openMessage = (choice: Pick<SessionChoice, "candidate" | "character" | "voice" | "silence_ms" | "turns">, setup: SetupReply, test_id?: string): Omit<OpenMessage, "type"> => ({
  candidate: choice.candidate.id,
  character: choice.character,
  voice: choice.voice,
  turns: choice.turns,
  silence_ms: choice.silence_ms,
  address: setup.defaults.address,
  ...(test_id === undefined ? {} : { test_id }),
});

export const field = (label: string, control: HTMLElement): HTMLElement => h("label", { className: "field" }, h("span", {}, label), control);

/** Puts the choices into a list. */
export function options(select: HTMLSelectElement, items: { value: string; label: string; disabled?: boolean }[]): void {
  fill(select, ...items.map((item) => h("option", { value: item.value, disabled: item.disabled ?? false }, item.label)));
}

let forms = 0;

export class SessionForm {
  readonly element: HTMLFieldSetElement;
  readonly #setup: SetupReply;
  readonly #name = `form-${++forms}`;
  readonly #candidate = h("select", { onchange: () => this.#changed() });
  readonly #character = h("select", { onchange: () => this.#changed() });
  readonly #voice = h("select", {});
  readonly #handsFree: HTMLInputElement;
  readonly #hold: HTMLInputElement;
  readonly #silence: HTMLInputElement;
  readonly #page: HTMLInputElement;
  readonly #model: HTMLInputElement;
  readonly #onChange: () => void;

  constructor(setup: SetupReply, words: { hold: string; handsFree: string }, onChange: () => void) {
    this.#setup = setup;
    this.#onChange = onChange;
    options(this.#candidate, setup.candidates.map((c) => ({
      value: c.id,
      label: c.ready ? candidateName(c) : `${candidateName(c)} (${whatIsMissing(c)})`,
      disabled: !c.ready,
    })));
    this.#candidate.value = setup.candidates.find((c) => c.ready)?.id ?? "";
    options(this.#character, Object.entries(CHARACTERS).map(([value, label]) => ({ value, label })));
    const choice = (group: string, checked: boolean): HTMLInputElement =>
      h("input", { type: "radio", name: `${this.#name}-${group}`, checked, onchange: () => this.#changed() });
    this.#hold = choice("mode", false);
    this.#handsFree = choice("mode", true);
    this.#page = choice("turns", true);
    this.#model = choice("turns", false);
    this.#silence = h("input", { type: "number", min: "100", max: "3000", step: "50", value: String(setup.defaults.silence_ms), onchange: () => this.#tidySilence() });
    this.element = h("fieldset", { className: "session-form" },
      h("legend", {}, "What to test"),
      field("Voice model", this.#candidate),
      field("Character", this.#character),
      field("Voice", this.#voice),
      h("fieldset", { className: "choice" }, h("legend", {}, "How a turn ends"),
        h("label", {}, this.#handsFree, words.handsFree),
        h("label", {}, this.#hold, words.hold)),
      field("Silence that ends a turn, in ms", this.#silence),
      h("fieldset", { className: "choice" }, h("legend", {}, "Who decides that you have finished"),
        h("label", {}, this.#page, "This page"),
        h("label", {}, this.#model, "The voice model")),
    );
    this.#refresh();
  }

  read(): SessionChoice {
    const push = this.#hold.checked;
    return {
      candidate: this.#setup.candidates.find((c) => c.id === this.#candidate.value)!,
      character: this.#character.value as Character,
      voice: this.#voice.value,
      mode: push ? "push-to-talk" : "hands-free",
      silence_ms: Number(this.#silence.value),
      turns: !push && this.#model.checked ? "provider" : "client",
    };
  }

  set disabled(off: boolean) {
    this.element.disabled = off;
  }

  chooseHold(): void {
    this.#hold.checked = true;
    this.#changed();
  }

  #tidySilence(): void {
    const wanted = Math.round(Number(this.#silence.value)) || this.#setup.defaults.silence_ms;
    this.#silence.value = String(Math.min(3000, Math.max(100, wanted)));
    this.#onChange();
  }

  #changed(): void {
    this.#refresh();
    this.#onChange();
  }

  #refresh(): void {
    const character = this.#character.value as Character;
    const candidate = this.#setup.candidates.find((c) => c.id === this.#candidate.value);
    const voices = candidate ? voicesFor(candidate, character) : [];
    const before = this.#voice.value;
    options(this.#voice, voices.map((v) => ({ value: v.id, label: `${v.id}: ${v.note}` })));
    this.#voice.value = voices.some((v) => v.id === before) ? before : (candidate?.default_voice[character] ?? "");
    // Letting go of the key ends the turn, so there is nothing to wait for and nothing to decide.
    this.#silence.disabled = this.#page.disabled = this.#model.disabled = this.#hold.checked;
  }
}
