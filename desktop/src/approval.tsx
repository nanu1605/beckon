import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { answerQuestion, type Card, type Countdown, type Question } from "./bridge.ts";
import { WarningIcon } from "./icons.tsx";

/** So long a button has to be held (10.4, 15.7). */
const HOLD_MS = 800;
/** After the first of two presses, the second one has to come by then. */
const AGAIN_MS = 6_000;
/** But not as soon as this. Many people click twice by habit, and a hand can tremble. */
const APART_MS = 500;
const HINT_MS = 2_500;

/**
 * A button that has to be held, so that nobody presses it by mistake: with the mouse, or with Space or Enter. Whoever can't do that
 * presses it twice, for example with a screen reader, or where nothing may move (13.12). `to` is what it does: "allow once".
 */
export const Hold = ({ to, children, class: name, onDone }: { to: string; children: string; class: string; onDone: () => void }) => {
  const [fills, setFills] = useState<"now" | "full">();
  const [says, setSays] = useState<"again" | "longer">();
  /** What holds it: the mouse, or a key by its name. `full`: only the key has to be let go. */
  const held = useRef<{ by: string; full: boolean; timer?: ReturnType<typeof setTimeout> }>(undefined);
  const firstPress = useRef(0);
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    if (!says) return undefined;
    const back = setTimeout(() => setSays(undefined), says === "again" ? AGAIN_MS : HINT_MS);
    return () => clearTimeout(back);
  }, [says]);
  useEffect(() => () => clearTimeout(held.current?.timer), []);

  const stop = (): void => {
    clearTimeout(held.current?.timer);
    held.current = undefined;
    setFills(undefined);
  };
  const begin = (by: string): void => {
    stop();
    setSays(undefined);
    setFills("now");
    const timer = setTimeout(() => {
      if (by === "mouse") { stop(); onDone(); return; }
      // With the answer, this window goes. A key that is still down would then type into the window below, again and again.
      held.current = { by, full: true };
      setFills("full");
    }, HOLD_MS);
    held.current = { by, full: false, timer };
  };
  /** One of two presses. The first one only asks. */
  const press = (): void => {
    const now = performance.now();
    if (says !== "again") {
      firstPress.current = now;
      setSays("again");
    } else if (now - firstPress.current > APART_MS) {
      setSays(undefined);
      onDone();
    }
  };
  const letGo = (by: string): void => {
    if (held.current?.by !== by) return;
    const { full } = held.current;
    stop();
    if (!full) setSays("longer");
    else if (calm) press();
    else onDone();
  };
  const label = fills === "full" ? `Let go to ${to}`
    : says === "again" ? `Press again to ${to}`
    : says === "longer" ? "Hold it a little longer"
    : calm ? `Press to ${to}` : children;
  return (
    <button
      type="button"
      class={`${name}${fills ? " holding" : ""}`}
      onPointerDown={(event) => {
        if (calm || event.button !== 0) return;
        // The browser ties a finger to what it has touched, also after it has slid off.
        const touched = event.target as Element;
        if (touched.hasPointerCapture(event.pointerId)) touched.releasePointerCapture(event.pointerId);
        begin("mouse");
      }}
      onPointerUp={() => letGo("mouse")}
      onPointerCancel={() => letGo("mouse")}
      // Whoever has pressed the wrong button pulls the mouse away.
      onPointerLeave={() => { if (held.current?.by === "mouse") stop(); }}
      // Also when another window comes to the front.
      onBlur={stop}
      onKeyDown={(event) => {
        if (event.key === "Escape") stop();
        if (event.key !== "Enter" && event.key !== " ") return;
        // The browser would take every repetition of a key for a press.
        event.preventDefault();
        if (event.repeat) return;
        if (calm) held.current = { by: event.code, full: true };
        else begin(event.code);
      }}
      onKeyUp={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        letGo(event.code);
      }}
      onClick={(event) => {
        // The mouse has to hold it, or to press it twice, and the second click of a double click is no second press. A click without a
        // mouse comes from a screen reader.
        if (event.detail > (calm ? 1 : 0)) return;
        press();
      }}
    >
      <svg aria-hidden="true" class="ring" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round">
        <circle cx="12" cy="12" r="8.5" stroke-opacity="0.25" />
        <circle class="fills" cx="12" cy="12" r="8.5" pathLength={100} transform="rotate(-90 12 12)" />
      </svg>
      <span aria-live="polite">{label}</span>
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
const Ask = ({ id, text, details, always, note, dangerous }: Question) => {
  /** The question can't hold everything. Then all of it stands below, also if that is a single thing. */
  const isCut = text.includes("…");
  // A long text comes in pieces, because a message can't hold it either. Here it is one text again, and the question ends with its last letters.
  const whole = details.join("");
  const isOne = details.length === 1 || (isCut && text.includes(whole.slice(-20)));
  return (
    <Amber title={dangerous ? "This runs a program" : "This needs your approval"}>
      <p class="asks">{text}</p>
      {details.length > (isCut ? 0 : 1) && (
        <details>
          <summary>{isOne ? "Show all of it" : `Show all ${details.length}`}</summary>
          {isOne ? <p class="all">{whole}</p> : <ul class="all">{details.map((one, i) => <li key={i}>{one}</li>)}</ul>}
        </details>
      )}
      {note && <p class="aside">{note}</p>}
      <div class="answers">
        <Hold class="hold" to="allow once" onDone={() => void answerQuestion(id, "once")}>Hold to allow once</Hold>
        <div>
          {always && <Hold class="hold quiet" to="always allow" onDone={() => void answerQuestion(id, "always")}>Always allow</Hold>}
          <button type="button" class="hold quiet" onClick={() => void answerQuestion(id, "cancel")}>Cancel</button>
        </div>
      </div>
      {always && <p class="aside">Always allow covers: {always.charAt(0).toLowerCase()}{always.slice(1)}. You can change this in the settings.</p>}
    </Amber>
  );
};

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
