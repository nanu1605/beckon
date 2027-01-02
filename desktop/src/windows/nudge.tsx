import { render } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { answerHint, type Hint, openFound, openMain, type Outcome, sizeNudge, undoTask } from "../bridge.ts";
import { WarningIcon } from "../icons.tsx";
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

/** What one can do with something that the assistant offers (13.8). One answer is enough, and then the program takes the bubble away. */
const Answers = ({ id, button, may_end }: Hint) => {
  const [said, setSaid] = useState(false);
  const say = (answer: "yes" | "later" | "never") => (): void => {
    if (said) return;
    setSaid(true);
    void answerHint(id, answer).catch(() => setSaid(false));
  };
  return (
    <div class="answers">
      {button && <button type="button" class="offer first" disabled={said} onClick={say("yes")}>{button}</button>}
      <button type="button" class="offer" disabled={said} onClick={say("later")}>{button ? "Not now" : "OK"}</button>
      {may_end && <button type="button" class="offer last" disabled={said} onClick={say("never")}>Don't show this again</button>}
    </div>
  );
};

/** A few words beside the floating orb (13.1). A click opens the main window. */
const Nudge = () => {
  const state = useApp();
  const text = state?.nudge ?? state?.hint?.text;
  // A reminder can come while something is still offered on the page Talk. Then the bubble says the reminder, and the buttons stay there.
  const [hint, outcome] = [state?.hint?.text === text ? state?.hint : undefined, state?.outcome];
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The words are measured in their own font, which may still be loading.
    void document.fonts.load("14px Outfit").then(() => {
      const size = box.current?.getBoundingClientRect();
      if (size) void sizeNudge(Math.ceil(size.width) + 2 * SOFT, Math.ceil(size.height) + 2 * SOFT);
    });
  }, [text, hint?.id, outcome?.id, outcome?.open?.ref, outcome?.can_undo]);
  return text ? (
    <div ref={box} class={`nudge${hint ? ` asks${hint.warns ? " warns" : ""}` : outcome ? " came" : ""}`}>
      <button type="button" class="words" onClick={() => void openMain()}>{hint?.warns && <WarningIcon />}<span role="status">{text}</span></button>
      {hint ? <Answers key={hint.id} {...hint} /> : outcome && <Offers key={outcome.id} {...outcome} />}
    </div>
  ) : null;
};

render(<Nudge />, document.getElementById("root")!);
