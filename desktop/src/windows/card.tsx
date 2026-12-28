import { render } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { Waiting } from "../approval.tsx";
import { answerQuestion, openMain, sizeCard } from "../bridge.ts";
import { useApp } from "../state.ts";

/** The small card beside the floating orb (13.1, 16.5): a question for an approval, or something that is about to happen. */
const SmallCard = () => {
  const card = useApp()?.card;
  const box = useRef<HTMLElement>(null);
  const id = card?.id;
  useEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    // The words are measured in their own font, which may still be loading. While the card still grows, it looks smaller than it is.
    const tell = (): void => { void sizeCard(element.offsetHeight); };
    const watcher = new ResizeObserver(tell);
    void document.fonts.load("15px Outfit").then(() => watcher.observe(element));
    return () => watcher.disconnect();
  }, [id]);
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape" && id) void answerQuestion(id, "cancel"); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [id]);
  return card ? (
    <main ref={box} class="small-card">
      {card.kind === "question" && <button type="button" class="link" onClick={() => void openMain()}>Open in app</button>}
      <Waiting card={card} />
    </main>
  ) : null;
};

render(<SmallCard />, document.getElementById("root")!);
