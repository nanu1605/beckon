import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Waiting } from "../approval.tsx";
import { answerQuestion, openMain, sizeCard } from "../bridge.ts";
import { useApp } from "../state.ts";

/** The line around the card, above and below. */
const EDGE = 2;
/** So long the page waits until its window has followed. Only then does it know whether there is room for all of it. */
const FOLLOWS_MS = 150;

/** The small card beside the floating orb (13.1, 16.5): a question for an approval, or something that is about to happen. */
const SmallCard = () => {
  const card = useApp()?.card;
  const frame = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** The screen has less room than the card needs, so it scrolls. While the window still grows, a scroll bar would only flash up. */
  const [isCut, setIsCut] = useState(false);
  const id = card?.id;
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
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape" && id) void answerQuestion(id, "cancel"); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [id]);
  return card ? (
    <main ref={frame} class={`frame${isCut ? " cut" : ""}`}>
      <div ref={box} class="small-card">
        {card.kind === "question" && <button type="button" class="link" onClick={() => void openMain()}>Open in app</button>}
        <Waiting card={card} />
      </div>
    </main>
  ) : null;
};

render(<SmallCard />, document.getElementById("root")!);
