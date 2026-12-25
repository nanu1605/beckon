/** The few helpers the page needs in place of a framework. */
import type { ProviderError, Rating } from "../src/contract.ts";

export type Child = Node | string | null | undefined | false;

/** Makes an element. Names the element does not know, such as `aria-label`, become attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name in node) (node as unknown as Record<string, unknown>)[name] = value;
    else if (value !== undefined) node.setAttribute(name, String(value));
  }
  fill(node, ...children);
  return node;
}

export function fill(node: Element, ...children: Child[]): void {
  node.replaceChildren(...children.filter((child): child is Node | string => Boolean(child)));
}

/** One line that says how things stand. Screen readers read it out when it changes. */
export class Status {
  readonly element = h("p", { className: "status", role: "status" });

  say(text: string): void {
    this.element.classList.remove("problem");
    this.element.textContent = text;
  }

  /** Something the owner has to act on. */
  warn(text: string): void {
    this.element.classList.add("problem");
    this.element.textContent = text;
  }
}

/** Shows how loud the microphone is, from -60 to 0 decibels. Too loud turns amber. */
export class LevelMeter {
  readonly #bar = h("div");
  readonly element = h("div", { className: "meter", role: "meter", "aria-label": "Microphone level", "aria-valuemin": -60, "aria-valuemax": 0 }, this.#bar);

  constructor() {
    this.level = -60;
  }

  set level(db: number) {
    const shown = Math.max(-60, Math.min(0, db));
    this.#bar.style.width = `${100 + (shown * 100) / 60}%`;
    this.#bar.classList.toggle("loud", shown > -2);
    this.element.ariaValueNow = String(Math.round(shown));
  }
}

/** Five buttons rather than a row of radio buttons, so that arrow keys cannot rate by accident. */
export class ScoreButtons {
  readonly element: HTMLElement;
  readonly #buttons: HTMLButtonElement[];
  #score: Rating["score"] | null = null;

  constructor(question: string, onPick: () => void) {
    this.#buttons = ([1, 2, 3, 4, 5] as const).map((score) =>
      h("button", { type: "button", className: "score", "aria-label": `${score} of 5`, onclick: () => {
        this.score = score;
        onPick();
      } }, String(score)));
    this.element = h("div", { className: "scores", role: "group", "aria-label": question }, ...this.#buttons);
    this.score = null;
  }

  set disabled(off: boolean) {
    for (const button of this.#buttons) button.disabled = off;
  }

  get score(): Rating["score"] | null {
    return this.#score;
  }

  set score(score: Rating["score"] | null) {
    this.#score = score;
    for (const [i, button] of this.#buttons.entries()) button.setAttribute("aria-pressed", String(i + 1 === score));
  }
}

export const seconds = (ms: number | null): string => (ms === null ? "–" : `${(ms / 1000).toFixed(2)} s`);
export const rupees = (amount: number): string => `₹${amount.toFixed(amount < 0.1 ? 3 : 2)}`;
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const errorText = (errors: ProviderError[]): string => errors.map((e) => e.message).join(" ");

/** A tool call as one short line: `app.open (name: Chrome)`. */
export function callText(action: string, args: Record<string, unknown>): string {
  const list = Object.entries(args).map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  return list.length > 0 ? `${action} (${list.join(", ")})` : action;
}

/** The types of this TypeScript version tell shared memory apart, which nothing here uses. */
export const blob = (bytes: Uint8Array, type: string): Blob => new Blob([bytes as Uint8Array<ArrayBuffer>], { type });

export function download(bytes: Uint8Array, type: string, name: string): void {
  const link = h("a", { href: URL.createObjectURL(blob(bytes, type)), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** True for controls that have their own use for the Space key. */
export const usesSpace = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && target.closest("button, input, select, textarea, a, audio, summary") !== null;

/** A fault that nothing else caught must not leave the owner with a page that silently does nothing. */
export function showFaults(page: HTMLElement): void {
  const show = (error: unknown): void => {
    const status = new Status();
    status.warn(`Something went wrong in this page: ${error instanceof Error ? error.message : String(error)} Reload the page. If it happens again, pass this message on.`);
    page.append(h("div", { className: "fault", role: "alert" }, status.element));
  };
  window.addEventListener("error", (event) => show(event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => show(event.reason));
}
