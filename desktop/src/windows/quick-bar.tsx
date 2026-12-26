import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { ask, closeQuickBar, hideQuickBar, messageOf, sizeQuickBar } from "../bridge.ts";
import { OrbView } from "../orb/orb.tsx";
import { useApp } from "../state.ts";

/** An answer stays for six seconds after it has been read, and then fades (13.2, 15.7). Reading takes about as long as listening. */
const STAYS_MS = 6_000;
const READING_MS = 60;
const FADE_MS = 300;
const NAME = { sterling: "Sterling", vesper: "Vesper" };
const OFFLINE = "I'm offline. I'll be back when the connection returns.";

/** The bar that the Talk shortcut opens (13.1, 16.3), with the answer under it. */
const QuickBar = () => {
  const [text, setText] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [answer, setAnswer] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [held, setHeld] = useState(false);
  const [away, setAway] = useState(true);
  const isOpen = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);
  /** The words that were sent last. */
  const sent = useRef("");

  const show = (words: string | undefined): void => {
    setWaiting(false);
    setLeaving(false);
    setAnswer(words);
  };
  const state = useApp((event) => {
    switch (event.kind) {
      case "opened":
        document.documentElement.style.setProperty("--longest", `${event.longest_answer}px`);
        isOpen.current = true;
        setAway(false);
        break;
      case "closed":
        isOpen.current = false;
        setAway(true);
        setHeld(false);
        show(undefined);
        break;
      case "answer":
        // Who has closed the bar does not want to see the answer any more.
        if (isOpen.current) show(event.text);
        // It has arrived after all, although the connection broke off in between, so nobody has to send it again.
        setText((now) => (now === sent.current ? "" : now));
        break;
    }
  });

  // One can type at once, whenever the bar opens. What was typed before a click elsewhere is still there, and marked. That
  // happens when the bar closes, because the first letters can come before the page hears that it is open again.
  useLayoutEffect(() => {
    input.current?.focus();
    if (away) input.current?.select();
  }, [away, state !== undefined]);

  // Windows keeps the last picture of a hidden page, and shows it for a moment when the window comes back. That has to be an
  // empty one. In the first frame it is drawn, and in the second one it has been seen.
  useLayoutEffect(() => {
    if (!away) return undefined;
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => void hideQuickBar()); });
    return () => cancelAnimationFrame(frame);
  }, [away]);

  // Keys count wherever the focus is: a click on the answer or on the hint takes it out of the field.
  useEffect(() => {
    const press = (event: KeyboardEvent): void => {
      if (event.key === "Escape") { setText(""); void closeQuickBar(); } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey) input.current?.focus();
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);

  // The answer stays while the mouse is on it or something is typed. Then it fades, and the bar goes with it.
  const typing = text !== "";
  useEffect(() => {
    if (answer === undefined || held || typing) return undefined;
    const stays = STAYS_MS + answer.length * READING_MS;
    const timers = [setTimeout(() => setLeaving(true), stays), setTimeout(() => void closeQuickBar(), stays + FADE_MS)];
    return () => { timers.forEach(clearTimeout); setLeaving(false); };
  }, [answer, held, typing]);

  /** What could not be sent stands in the field again. */
  const fail = (words: string): void => { show(words); setText((now) => now || sent.current); };
  const online = state?.online;
  useEffect(() => { if (waiting && online === false) fail(OFFLINE); }, [online]);

  // The window is exactly as high as what it shows, so that a click beside it goes to the program below.
  useLayoutEffect(() => {
    if (state && !away && root.current) void sizeQuickBar(Math.ceil(root.current.getBoundingClientRect().height));
  }, [state !== undefined, answer, away]);

  if (!state) return null;
  const character = state.account?.character ?? "sterling";

  return (
    <main
      ref={root}
      class={`quick${away ? " away" : ""}`}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
    >
      <form
        class="bar"
        onSubmit={(event) => {
          event.preventDefault();
          const words = text.trim();
          if (!words || waiting) return;
          sent.current = words;
          setText("");
          show(undefined);
          setWaiting(true);
          ask(words).catch((error: unknown) => fail(messageOf(error)));
        }}
      >
        <OrbView character={character} mode={waiting ? "working" : "idle"} size={56} mini />
        <input
          ref={input}
          aria-label={`Ask ${NAME[character]}`}
          placeholder={waiting ? "Working" : `Ask ${NAME[character]}, or type`}
          value={text}
          maxLength={4000}
          autocomplete="off"
          spellcheck={false}
          onInput={(event) => setText(event.currentTarget.value)}
        />
        <span class="hint">Esc to close</span>
      </form>
      {answer !== undefined && <section class={`answer${leaving ? " leaving" : ""}`} role="status">{answer}</section>}
    </main>
  );
};

render(<QuickBar />, document.getElementById("root")!);
