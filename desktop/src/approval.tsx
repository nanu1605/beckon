import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { answerQuestion, type Card, type Countdown, type Question } from "./bridge.ts";
import { WarningIcon } from "./icons.tsx";

/** So long a button has to be held (10.4, 15.7). */
const HOLD_MS = 800;
/** After the first of two presses, the second one has to come by then. */
const AGAIN_MS = 6_000;
const HINT_MS = 2_500;

/**
 * A button that has to be held, so that nobody presses it by mistake: with the mouse, or with Space or Enter. Whoever can't do that
 * presses it twice, for example with a screen reader, or where nothing may move (13.12).
 */
export const Hold = ({ children, class: name, onDone }: { children: string; class: string; onDone: () => void }) => {
  const [holding, setHolding] = useState(false);
  const [says, setSays] = useState<"again" | "longer">();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    if (!says) return undefined;
    const back = setTimeout(() => setSays(undefined), says === "again" ? AGAIN_MS : HINT_MS);
    return () => clearTimeout(back);
  }, [says]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const begin = (): void => {
    if (timer.current !== undefined) return;
    setSays(undefined);
    setHolding(true);
    timer.current = setTimeout(() => { stop(); onDone(); }, HOLD_MS);
  };
  const stop = (): boolean => {
    const was = timer.current !== undefined;
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
    return was;
  };
  const letGo = (): void => { if (stop()) setSays("longer"); };
  return (
    <button
      type="button"
      class={`${name}${holding ? " holding" : ""}`}
      onPointerDown={(event) => {
        if (calm || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        begin();
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onBlur={letGo}
      onKeyDown={(event) => {
        if (calm || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        if (!event.repeat) begin();
      }}
      onKeyUp={(event) => {
        if (calm || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        letGo();
      }}
      onClick={(event) => {
        // A click of the mouse has been held for too short a time. One without a mouse comes from a screen reader.
        if (!calm && event.detail > 0) return;
        if (says === "again") onDone();
        else setSays("again");
      }}
    >
      <svg aria-hidden="true" class="ring" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round">
        <circle cx="12" cy="12" r="8.5" stroke-opacity="0.25" />
        <circle class="fills" cx="12" cy="12" r="8.5" pathLength={100} transform="rotate(-90 12 12)" />
      </svg>
      <span aria-live="polite">{says === "again" ? `Press again: ${children.replace(/^Hold to /, "")}` : says === "longer" ? "Hold it a little longer" : children}</span>
    </button>
  );
};

const Amber = ({ title, children }: { title: string; children: ComponentChildren }) => (
  <section class="approval" role="alertdialog" aria-label={title}>
    <h2><WarningIcon />{title}</h2>
    {children}
  </section>
);

/** A question for an approval. Nothing happens until the user has held the button, and a spoken yes does not count (10.4). */
const Ask = ({ id, text, details, always, note, dangerous }: Question) => (
  <Amber title={dangerous ? "This runs a program" : "This needs your approval"}>
    <p class="asks">{text}</p>
    {details.length > 1 && (
      <details>
        <summary>Show all {details.length}</summary>
        <ul>{details.map((one, i) => <li key={i}>{one}</li>)}</ul>
      </details>
    )}
    {note && <p class="aside">{note}</p>}
    <div class="answers">
      <Hold class="hold" onDone={() => void answerQuestion(id, "once")}>Hold to allow once</Hold>
      <div>
        {always && <Hold class="hold quiet" onDone={() => void answerQuestion(id, "always")}>Always allow</Hold>}
        <button type="button" class="hold quiet" onClick={() => void answerQuestion(id, "cancel")}>Cancel</button>
      </div>
    </div>
    {always && <p class="aside">Always allow covers: {always.charAt(0).toLowerCase()}{always.slice(1)}. You can change this in the settings.</p>}
  </Amber>
);

/** Something that happens in a few seconds. Until then, it can be stopped (10.3, actions 10 and 11). */
const Counts = ({ id, text, seconds }: Countdown) => {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const from = performance.now();
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil(seconds - (performance.now() - from) / 1_000))), 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <section class="counts" role="alertdialog" aria-label={text}>
      <p role="timer"><span>{text}</span> in {left} {left === 1 ? "second" : "seconds"}</p>
      <button type="button" class="button" onClick={() => void answerQuestion(id, "cancel")}>Cancel</button>
    </section>
  );
};

/** What waits for the user: in the small card beside the orb, and in the main window if it is open. */
export const Waiting = ({ card }: { card: Card }) => (card.kind === "question" ? <Ask key={card.id} {...card} /> : <Counts key={card.id} {...card} />);
