import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { answerQuestion, type AppState, type Card, type Countdown, type Question } from "./bridge.ts";
import { useCalm } from "./calm.ts";
import { WarningIcon } from "./icons.tsx";
import { Charge, type Phase } from "./light/charge.tsx";

/** So long a button has to be held (10.4, 15.7). */
const HOLD_MS = 800;
/** After the first of two presses, the second one has to come by then. */
const AGAIN_MS = 6_000;
/** But not as soon as this. Many people click twice by habit, and a hand can tremble. */
const APART_MS = 500;
const HINT_MS = 2_500;
/** So long the button and the card show that it has worked. Then the answer goes, and the window with it. */
const FAREWELL_MS = 360;
/** If the question is still there so long after that, the PC is busy with something else, and the card says so. */
const BUSY_MS = 500;

/** While a button is held, and until its answer has gone, nothing around it may move, or the mouse would lose it. */
const still = { now: false, hears: new Set<() => void>(), ends: undefined as ReturnType<typeof setTimeout> | undefined };
const keepStill = (on: boolean, for_ms?: number): void => {
  clearTimeout(still.ends);
  if (for_ms !== undefined) still.ends = setTimeout(() => keepStill(false), for_ms);
  if (still.now === on) return;
  still.now = on;
  for (const hear of still.hears) hear();
};
/** The state of the app for a page with a question. A task that comes, goes or ends while its button is held is seen a moment later. */
export const useStill = (state: AppState | undefined): AppState | undefined => {
  const [, drawAnew] = useState({});
  const last = useRef(state);
  useEffect(() => {
    const hear = (): void => drawAnew({});
    still.hears.add(hear);
    return () => { still.hears.delete(hear); };
  }, []);
  const before = last.current;
  const now = still.now && state?.card && before?.card?.id === state.card.id ? { ...state, task: before.task, page: before.page } : state;
  last.current = now;
  return now;
};

/**
 * The yes of the user. It waits for the farewell, and whoever presses Cancel or Escape in this moment is quicker. It belongs to the page
 * and not to the button: a countdown can take the place of the question in between, and then it has to go all the same.
 */
let yes: { id: string; timer?: ReturnType<typeof setTimeout>; send?: () => void } | undefined;
/** For whoever is about to close the page. */
export const sendNow = (): void => yes?.send?.();
const allow = (id: string, answer: "once" | "always", after: number): void => {
  sendNow();
  const send = (): void => {
    clearTimeout(timer);
    yes = { id };
    void answerQuestion(id, answer);
  };
  const timer = setTimeout(send, after);
  yes = { id, timer, send };
  if (!after) send();
};
const refuse = (id: string): void => {
  if (yes?.id === id) {
    clearTimeout(yes.timer);
    yes = undefined;
  }
  void answerQuestion(id, "cancel");
};

/**
 * A button that has to be held, so that nobody presses it by mistake: with the mouse, or with Space or Enter. Whoever can't do that
 * presses it twice, for example with a screen reader, or where nothing may move (13.12). `to` is what it does: "allow once". `onSure` comes
 * as soon as that is certain, and says whether one sees it on the button.
 */
export const Hold = ({ to, children, class: name, onSure }: { to: string; children: string; class: string; onSure: (isSeen: boolean) => void }) => {
  const [fills, setFills] = useState<Phase>("rest");
  const [says, setSays] = useState<"again" | "longer">();
  /** What holds it: the mouse, or a key by its name. `full`: only the key has to be let go. */
  const held = useRef<{ by: string; full: boolean; since: number; timer?: ReturnType<typeof setTimeout> }>(undefined);
  const firstPress = useRef(0);
  const calm = useCalm();
  useEffect(() => {
    if (!says) return undefined;
    const back = setTimeout(() => setSays(undefined), says === "again" ? AGAIN_MS : HINT_MS);
    return () => clearTimeout(back);
  }, [says]);
  useEffect(() => () => { clearTimeout(held.current?.timer); keepStill(false); }, []);

  const stop = (): void => {
    clearTimeout(held.current?.timer);
    held.current = undefined;
    keepStill(false);
    setFills((now) => (now === "done" ? now : "rest"));
  };
  /** It was held long enough. */
  const sure = (): void => {
    stop();
    setFills("done");
    onSure(true);
  };
  /** `since`: when it really was pressed. On a busy PC, the page can hear of that later. */
  const begin = (by: string, since: number): void => {
    if (fills === "done") return;
    stop();
    keepStill(true);
    setSays(undefined);
    setFills("now");
    const mine: typeof held.current = { by, full: false, since };
    mine.timer = setTimeout(() => {
      if (by === "mouse") {
        // If the page was stuck, this comes before it hears that the mouse was let go or has left the button. The browser tells it all of
        // that before it draws the next picture, and two of them are as good as certain.
        const look = (pictures: number): void => void requestAnimationFrame(() => {
          if (held.current !== mine) return;
          if (pictures > 1) look(pictures - 1);
          else sure();
        });
        look(2);
        return;
      }
      // With the answer, this window goes. A key that is still down would then type into the window below, again and again.
      held.current = { by, full: true, since };
      setFills("full");
    }, HOLD_MS);
    held.current = mine;
  };
  /** One of two presses. The first one only asks. */
  const press = (): void => {
    const now = performance.now();
    if (says !== "again") {
      firstPress.current = now;
      setSays("again");
    } else if (now - firstPress.current > APART_MS) {
      setSays(undefined);
      onSure(false);
    }
  };
  const letGo = (by: string, at: number): void => {
    if (held.current?.by !== by) return;
    const { full, since } = held.current;
    stop();
    if (by === "mouse" && at - since >= HOLD_MS) sure();
    else if (!full) setSays("longer");
    else if (calm) press();
    else sure();
  };
  const label = fills === "done" ? "Allowed"
    : fills === "full" ? `Let go to ${to}`
    : says === "again" ? `Press again to ${to}`
    : says === "longer" ? "Hold it a little longer"
    : calm ? `Press to ${to}` : children;
  return (
    <button
      type="button"
      class={`${name}${fills === "rest" ? "" : ` holding ${fills}`}${says === "again" ? " again" : ""}`}
      onPointerDown={(event) => {
        if (calm || event.button !== 0) return;
        // The browser ties a finger to what it has touched, also after it has slid off.
        const touched = event.target as Element;
        if (touched.hasPointerCapture(event.pointerId)) touched.releasePointerCapture(event.pointerId);
        begin("mouse", event.timeStamp);
      }}
      onPointerUp={(event) => letGo("mouse", event.timeStamp)}
      onPointerCancel={() => letGo("mouse", 0)}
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
        if (calm) held.current = { by: event.code, full: true, since: event.timeStamp };
        else begin(event.code, event.timeStamp);
      }}
      onKeyUp={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        letGo(event.code, event.timeStamp);
      }}
      onClick={(event) => {
        // The mouse has to hold it, or to press it twice, and the second click of a double click is no second press. A click without a
        // mouse comes from a screen reader.
        if (event.detail > (calm ? 1 : 0)) return;
        press();
      }}
    >
      <span class="sheen" aria-hidden="true" />
      <Charge phase={fills} lasts={HOLD_MS} />
      <svg aria-hidden="true" class="port" width="36" height="36" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-linecap="round">
        <circle class="turns" cx="18" cy="18" r="16" stroke-width="1.5" pathLength={96} stroke-dasharray="5 7" />
        <circle cx="18" cy="18" r="10.5" stroke-width="2.5" stroke-opacity="0.25" />
        <circle class="fills" cx="18" cy="18" r="10.5" stroke-width="2.5" pathLength={100} transform="rotate(-90 18 18)" />
        {fills === "done" ? <path class="tick" d="m13.5 18.5 3.2 3.2 6-6.8" stroke-width="2.5" stroke-linejoin="round" pathLength={100} /> : <circle class="core" cx="18" cy="18" r="4" fill="currentColor" stroke="none" />}
      </svg>
      <span class="says" aria-live="polite">{label}</span>
    </button>
  );
};

const Amber = ({ title, children }: { title: string; children: ComponentChildren }) => (
  <section class="approval" role="alertdialog" aria-label={title}>
    <span class="corners" aria-hidden="true" />
    <h2><WarningIcon />{title}</h2>
    {children}
  </section>
);

interface Where {
  /** It stands in the small card, where Escape always means no. In the main window it does only after a yes. */
  isSmall?: boolean;
  /** The user has allowed it, and the button shows it. */
  onSure?: () => void;
}

/** A question for an approval. Nothing happens until the user has held the button, and a spoken yes does not count (10.4). */
const Ask = ({ id, text, details, always, note, dangerous, isSmall, onSure }: Question & Where) => {
  /** What the user has said. Until the PC has done it, the question is still there, and nobody is asked twice. */
  const [said, setSaid] = useState(() => (yes?.id === id ? "yes" : undefined) as "yes" | "no" | undefined);
  const [isBusy, setIsBusy] = useState(said !== undefined);
  useEffect(() => {
    if (!said) return undefined;
    const timer = setTimeout(() => setIsBusy(true), FAREWELL_MS + BUSY_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const say = (answer: "once" | "always") => (isSeen: boolean): void => {
    setSaid("yes");
    allow(id, answer, isSeen ? FAREWELL_MS : 0);
    if (!isSeen) return;
    keepStill(true, FAREWELL_MS + BUSY_MS);
    onSure?.();
  };
  const no = (): void => {
    setSaid("no");
    refuse(id);
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape" && (isSmall || yes?.id === id)) no(); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [id, isSmall]);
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
      {isBusy ? (
        <div class="answers">
          <p class="said-so" role="status">{said === "yes" ? "Allowed. It begins as soon as the PC has finished something else." : "Cancelled. It will not be done."}</p>
          {said === "yes" && <div><button type="button" class="hold quiet" onClick={no}>Cancel</button></div>}
        </div>
      ) : (
        <div class="answers">
          <Hold class="hold" to="allow once" onSure={say("once")}>Hold to allow once</Hold>
          <div>
            {always && <Hold class="hold quiet" to="always allow" onSure={say("always")}>Always allow</Hold>}
            <button type="button" class="hold quiet" onClick={no}>Cancel</button>
          </div>
        </div>
      )}
      {always && <p class="aside">Always allow covers: {always.charAt(0).toLowerCase()}{always.slice(1)}. You can change this in the settings.</p>}
    </Amber>
  );
};

/** Something that happens in a few seconds. Until then, it can be stopped (10.3, actions 10 and 11). */
const Counts = ({ id, text, seconds, isSmall }: Countdown & Where) => {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const from = performance.now();
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil(seconds - (performance.now() - from) / 1_000))), 100);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!isSmall) return undefined;
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape") refuse(id); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [id, isSmall]);
  return (
    <section class="counts" role="alertdialog" aria-label={text}>
      <p role="timer"><span>{text}</span> in {left} {left === 1 ? "second" : "seconds"}</p>
      <button type="button" class="button" onClick={() => refuse(id)}>Cancel</button>
    </section>
  );
};

/** What waits for the user: in the small card beside the orb, and in the main window if it is open. */
export const Waiting = ({ card, ...where }: { card: Card } & Where) => (card.kind === "question" ? <Ask key={card.id} {...card} {...where} /> : <Counts key={card.id} {...card} {...where} />);
