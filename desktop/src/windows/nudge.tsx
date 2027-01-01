import { render } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { openFound, openMain, type Outcome, sizeNudge, undoTask } from "../bridge.ts";
import { SOFT } from "../light/shine.ts";
import { useApp } from "../state.ts";

/** What one can do with what a task has made or changed (16.5). */
const Offers = ({ id, open, can_undo }: Outcome) => {
  const [undoes, setUndoes] = useState(false);
  return (
    <>
      {open && <button type="button" class="offer first" aria-label={`Open ${open.name}`} onClick={() => void openFound(open.ref)}>Open</button>}
      {can_undo && <button type="button" class="offer" disabled={undoes} onClick={() => { setUndoes(true); void undoTask(id); }}>Undo</button>}
    </>
  );
};

/** A few words beside the floating orb (13.1). A click opens the main window. */
const Nudge = () => {
  const state = useApp();
  const [text, outcome] = [state?.nudge, state?.outcome];
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The words are measured in their own font, which may still be loading.
    void document.fonts.load("14px Outfit").then(() => {
      const size = box.current?.getBoundingClientRect();
      if (size) void sizeNudge(Math.ceil(size.width) + 2 * SOFT, Math.ceil(size.height) + 2 * SOFT);
    });
  }, [text, outcome?.id, outcome?.open?.ref, outcome?.can_undo]);
  return text ? (
    <div ref={box} class={`nudge${outcome ? " came" : ""}`}>
      <button type="button" class="words" onClick={() => void openMain()}><span role="status">{text}</span></button>
      {outcome && <Offers key={outcome.id} {...outcome} />}
    </div>
  ) : null;
};

render(<Nudge />, document.getElementById("root")!);
