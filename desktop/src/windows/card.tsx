import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { cancel, Waiting } from "../approval.tsx";
import { openMain, sizeCard } from "../bridge.ts";
import { Light } from "../light/light.tsx";
import { colourOf, REACH } from "../light/shine.ts";
import { ACCENT } from "../orb/orb.tsx";
import { useApp } from "../state.ts";

/** What the window has around the words: the line around the card, and the room for the light, above and below. */
const EDGE = 2 * (1 + REACH);
/** As round as the card is (15.4). */
const ROUNDED = 20;
const AMBER = colourOf("#FFD166");
const COLOUR = { sterling: colourOf(ACCENT.sterling), vesper: colourOf(ACCENT.vesper) };
/** If the card is still there so long after the user has allowed something, it is needed. */
const GONE_MS = 1_000;
/** So long the page waits until its window has followed. Only then does it know whether there is room for all of it. */
const FOLLOWS_MS = 150;

/** The small card beside the floating orb (13.1, 16.5): a question for an approval, or something that is about to happen. */
const SmallCard = () => {
  const state = useApp();
  const card = state?.card;
  const frame = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** The screen has less room than the card needs, so it scrolls. While the window still grows, a scroll bar would only flash up. */
  const [isCut, setIsCut] = useState(false);
  const id = card?.id;
  /** The question that the user has just answered with yes. Its card goes back into the orb. */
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
    const look = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => setIsCut(element.offsetHeight > around.clientHeight), FOLLOWS_MS);
    };
    // The words are measured in their own font, which may still be loading. While the card still grows, it looks smaller than it is.
    const watcher = new ResizeObserver(() => {
      clearTimeout(timer);
      void sizeCard(element.offsetHeight + EDGE).then(look, look);
    });
    void document.fonts.load("15px Outfit").then(() => watcher.observe(element));
    addEventListener("resize", look);
    return () => { clearTimeout(timer); watcher.disconnect(); removeEventListener("resize", look); };
  }, [id]);
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape" && id) cancel(id); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [id]);
  const isQuestion = card?.kind === "question";
  return card ? (
    <div key={card.id} class={`lit${isQuestion ? " amber" : ""}${goes === card.id ? " goes" : ""}`}>
      <main ref={frame} class={`frame${isCut ? " cut" : ""}`}>
        <div ref={box} class="small-card">
          {isQuestion && <button type="button" class="link" onClick={() => void openMain()}>Open in app</button>}
          <Waiting card={card} onSure={() => setGoes(card.id)} />
        </div>
      </main>
      <Light rounded={ROUNDED} colour={isQuestion ? AMBER : COLOUR[state?.account?.character ?? "sterling"]} on home="bottom right" />
    </div>
  ) : null;
};

render(<SmallCard />, document.getElementById("root")!);
