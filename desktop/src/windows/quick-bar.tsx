import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { ask, closeQuickBar, messageOf, sizeQuickBar } from "../bridge.ts";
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
  const [opened, setOpened] = useState(0);
  const isOpen = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);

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
        setOpened((times) => times + 1);
        break;
      case "closed":
        isOpen.current = false;
        setHeld(false);
        show(undefined);
        break;
      case "answer":
        // Who has closed the bar does not want to see the answer any more.
        if (isOpen.current) show(event.text);
        break;
    }
  });

  // One can type at once, whenever the bar opens. What was typed before a click elsewhere is still there, and marked.
  useLayoutEffect(() => { input.current?.focus(); input.current?.select(); }, [opened, state !== undefined]);

  // The answer stays while the mouse is on it or something is typed. Then it fades, and the bar goes with it.
  const typing = text !== "";
  useEffect(() => {
    if (answer === undefined || held || typing) return undefined;
    const stays = STAYS_MS + answer.length * READING_MS;
    const timers = [setTimeout(() => setLeaving(true), stays), setTimeout(() => void closeQuickBar(), stays + FADE_MS)];
    return () => { timers.forEach(clearTimeout); setLeaving(false); };
  }, [answer, held, typing]);

  const online = state?.online;
  useEffect(() => { if (waiting && online === false) show(OFFLINE); }, [online]);

  // The window is exactly as high as what it shows, so that a click beside it goes to the program below.
  useLayoutEffect(() => {
    if (state && root.current) void sizeQuickBar(Math.ceil(root.current.getBoundingClientRect().height));
  }, [state !== undefined, answer, opened]);

  if (!state) return null;
  const character = state.account?.character ?? "sterling";

  return (
    <main
      ref={root}
      class="quick"
      onKeyDown={(event) => { if (event.key === "Escape") { setText(""); void closeQuickBar(); } }}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
    >
      <form
        key={opened}
        class="bar"
        onSubmit={(event) => {
          event.preventDefault();
          const words = text.trim();
          if (!words || waiting) return;
          setText("");
          show(undefined);
          setWaiting(true);
          ask(words).catch((error: unknown) => show(messageOf(error)));
        }}
      >
        <OrbView character={character} mode={waiting ? "working" : "idle"} size={56} mini />
        <input
          ref={input}
          aria-label={`Ask ${NAME[character]}`}
          placeholder={`Ask ${NAME[character]}, or type`}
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
