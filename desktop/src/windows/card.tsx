import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useStill, Waiting } from "../approval.tsx";
import { type AppState, closeTask, leaveCard, openMain, sizeCard, type Task } from "../bridge.ts";
import { CloseIcon } from "../icons.tsx";
import { Light } from "../light/light.tsx";
import { colourOf, REACH } from "../light/shine.ts";
import { ACCENT } from "../orb/orb.tsx";
import { useApp } from "../state.ts";
import { isOver, SmallTask, useKept } from "../task.tsx";

/** What the window has around the words: the line around the card, and the room for the light, above and below. */
const EDGE = 2 * (1 + REACH);
/** As round as the card is (15.4). */
const ROUNDED = 20;
const AMBER = colourOf("#FFD166");
const COLOUR = { sterling: colourOf(ACCENT.sterling), vesper: colourOf(ACCENT.vesper) };
/** If the card is still there so long after the user has allowed something, it comes back and says why. */
const GONE_MS = 1_000;
/** So long the page waits until its window has followed. Only then does it know whether there is room for all of it. */
const FOLLOWS_MS = 150;
/** So much of what stands above a question can still be seen if the card has to scroll to it. */
const ABOVE = 12;

const Link = () => <button type="button" class="link" onClick={() => void openMain()}>Open in app</button>;

/** What stands on the card. As long as a part of it stays, it is the same card, and nothing that the user holds or reads begins anew. */
const useCard = (state: AppState | undefined) => {
  const last = useRef<{ number: number; card: string | undefined; task: Task | undefined }>({ number: 0, card: undefined, task: undefined });
  const before = last.current;
  const [card, open] = [state?.card ?? undefined, state?.task && !state.task.closed ? state.task : undefined];
  // The task has gone, and with it the card. It goes back into the orb, and the window follows.
  const leaves = !card && !open && before.task !== undefined;
  const task = leaves ? before.task : open;
  const same = (card !== undefined && card.id === before.card) || (task !== undefined && task.id === before.task?.id);
  last.current = { number: before.number + (same ? 0 : 1), card: card?.id, task };
  return { number: last.current.number, card, task, leaves };
};

/** The small card beside the floating orb (13.1, 16.5): how far a task is, and below it a question for an approval, or something that is about to happen. */
const SmallCard = () => {
  const state = useStill(useApp());
  const { number, card, task, leaves } = useCard(state);
  const kept = useKept();
  const frame = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** The screen has less room than the card needs, so it scrolls. While the window still grows, a scroll bar would only flash up. */
  const [isCut, setIsCut] = useState(false);
  const id = card?.id;
  /** The question that the user has just answered with yes. Its card goes back into the orb, or only the question if there is a task. */
  const [goes, setGoes] = useState<string>();
  useEffect(() => {
    if (!goes) return undefined;
    const back = setTimeout(() => setGoes(undefined), GONE_MS);
    return () => clearTimeout(back);
  }, [goes]);
  useLayoutEffect(() => {
    const [around, element] = [frame.current, box.current];
    if (!around || !element) return undefined;
    // The next question begins at its beginning, also if somebody has scrolled down in this one.
    around.scrollTop = 0;
    setIsCut(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isNew = true;
    const look = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const cut = element.offsetHeight > around.clientHeight;
        setIsCut(cut);
        // What the user is asked comes before the task above it.
        const question = element.querySelector<HTMLElement>(".task ~ .below");
        if (cut && isNew && question) requestAnimationFrame(() => { around.scrollTop = question.offsetTop - ABOVE; });
        isNew = false;
      }, FOLLOWS_MS);
    };
    // The words are measured in their own font, which may still be loading. While the card still grows, it looks smaller than it is.
    const watcher = new ResizeObserver(() => {
      clearTimeout(timer);
      void sizeCard(element.offsetHeight + EDGE).then(look, look);
    });
    void document.fonts.load("15px Outfit").then(() => watcher.observe(element));
    addEventListener("resize", look);
    return () => { clearTimeout(timer); watcher.disconnect(); removeEventListener("resize", look); };
  }, [id, number]);
  /** What is asked has to be answered. Without that, the card can go, and the task goes on. */
  const canClose = task !== undefined && !card && !leaves;
  useEffect(() => {
    if (!canClose) return undefined;
    // Whoever still holds the key has said no to a question with it.
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape" && !event.repeat) void closeTask(); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [canClose]);
  // A click gives this window the keyboard. Whoever has clicked goes on typing where they were, but only once nothing is asked any more:
  // until then Escape and Alt + F4 are a no, and must not reach the window below. Whoever uses the card with the keyboard, which makes
  // clicks too, stays in it.
  const asks = card !== undefined;
  const click = useRef({ asks, waits: false });
  click.current.asks = asks;
  useEffect(() => {
    const clicked = (event: MouseEvent): void => {
      if (event.detail === 0) return;
      if (click.current.asks) click.current.waits = true;
      else void leaveCard();
    };
    const typed = (): void => { click.current.waits = false; };
    addEventListener("click", clicked);
    addEventListener("keydown", typed);
    return () => { removeEventListener("click", clicked); removeEventListener("keydown", typed); };
  }, []);
  useEffect(() => {
    if (asks || !click.current.waits) return;
    click.current.waits = false;
    // Without a task, the whole window goes now, and Windows itself hands the keyboard on.
    if (task) void leaveCard();
  }, [asks]);
  const isQuestion = card?.kind === "question";
  const answered = goes !== undefined && goes === id;
  return state && (card || task) ? (
    <div key={number} class={`lit${isQuestion ? " amber" : ""}${task ? " tasked" : ""}${leaves ? " leaves" : answered && !task ? " goes" : ""}`}>
      <main ref={frame} class={`frame${isCut ? " cut" : ""}`} {...(task ? kept : {})}>
        <div ref={box} class="small-card">
          {task && (
            <SmallTask key={task.id} state={state} task={task}>
              <Link />
              {!card && <button type="button" class="shut" aria-label="Close the card" title={isOver(task) ? "Close" : "Close. The task goes on."} onClick={() => void closeTask()}><CloseIcon /></button>}
            </SmallTask>
          )}
          {card && (
            <div key={card.id} class={`below${answered && task ? " goes" : ""}`}>
              {isQuestion && !task && <Link />}
              <Waiting card={card} isSmall onSure={() => setGoes(card.id)} />
            </div>
          )}
        </div>
      </main>
      <Light rounded={ROUNDED} colour={isQuestion ? AMBER : COLOUR[state.account?.character ?? "sterling"]} on home="bottom right" round={`${id ?? ""} ${task !== undefined && isOver(task)}`} />
    </div>
  ) : null;
};

render(<SmallCard />, document.getElementById("root")!);
