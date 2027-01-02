import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Found, Next, Sources } from "../answer.tsx";
import { ask, closeQuickBar, help, type Help, hideQuickBar, messageOf, mute, sizeQuickBar, tellTyping } from "../bridge.ts";
import { isCalm } from "../calm.ts";
import { MicIcon, MicOffIcon } from "../icons.tsx";
import { Light, Tip } from "../light/light.tsx";
import { colourOf } from "../light/shine.ts";
import { ACCENT, NAME as STATE, OrbView } from "../orb/orb.tsx";
import { level, useApp } from "../state.ts";
import { CHARACTER as NAME, HELPS, OFFLINE } from "../words.ts";

/** An answer stays for six seconds after it was spoken, and then fades (13.2, 15.7). One to read stays as long as it would have taken to listen to it, too. */
const STAYS_MS = 6_000;
const READING_MS = 60;
const FADE_MS = 300;
/** Nobody waits so long between the shortcut and the next letter without the page having heard that the bar is open. */
const LATE_MS = 800;
/** So long the bar needs to fold into its orb when it closes. The program waits for it (`FOLDS`). */
const FOLDS_MS = 160;
/** Half of its height, so that its ends are round (15.4). */
const ROUNDED = 38;
const COLOUR = { sterling: colourOf(ACCENT.sterling), vesper: colourOf(ACCENT.vesper) };

/** What the user is saying. If the words are too long for the field, they come out of a mist on the left. */
const Caption = ({ children }: { children: string }) => {
  const box = useRef<HTMLParagraphElement>(null);
  const [isLong, setIsLong] = useState(false);
  useLayoutEffect(() => setIsLong((box.current!.firstElementChild as HTMLElement).offsetWidth > box.current!.clientWidth + 1), [children]);
  return <p ref={box} class={`caption${isLong ? " long" : ""}`} aria-live="polite"><span>{children}</span></p>;
};

/** The bar that the Talk shortcut opens (13.1, 16.3): it listens, and one can type in it. The answer stands under it. */
const QuickBar = () => {
  const [text, setText] = useState("");
  const [waiting, setWaiting] = useState(false);
  /** The answer to something typed, or something that the user should know. */
  const [note, setNote] = useState<{ text: string; help?: Help | undefined; failed?: boolean }>();
  const [leaving, setLeaving] = useState(false);
  /** The last answer has faded. */
  const [gone, setGone] = useState(false);
  /** The mouse is on it, or somebody goes through the answer with the keyboard. */
  const [pointed, setPointed] = useState(false);
  const [inside, setInside] = useState(false);
  const held = pointed || inside;
  /** It folds into its orb for a moment when it closes, and then nothing of it can be seen. */
  const [phase, setPhase] = useState<"open" | "folds" | "away">("away");
  const [away, isShut] = [phase === "away", phase !== "open"];
  /** How often it has opened. It can open again while it still folds. */
  const [openings, setOpenings] = useState(0);
  const folding = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isOpen = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);
  /** The words that were sent last, and whether they stand in the field again because that did not work. */
  const sent = useRef("");
  const isBack = useRef(false);
  /** The words in the field now, and those that were left there when the bar was closed. */
  const typed = useRef("");
  const left = useRef("");
  typed.current = text;
  const wasLive = useRef(false);
  /** The program knows that somebody types, so that it closes the microphone. */
  const told = useRef(false);
  /** An answer has been here since the bar opened, and the bar goes with it. After a mere remark, the user may still want to type. */
  const answers = useRef(false);
  /** When the last words of the reply have come. */
  const saidAt = useRef(0);
  /** Keys that were pressed here, and where the mouse was last since the bar opened. */
  const pressed = useRef(new Set<string>());
  const pointer = useRef<{ x: number; y: number } | undefined>(undefined);

  const show = (words: string | undefined, how?: Help | null): void => {
    setWaiting(false);
    setLeaving(false);
    setGone(false);
    setNote(words === undefined ? undefined : { text: words, help: how ?? undefined });
  };
  const state = useApp((event) => {
    switch (event.kind) {
      case "opened":
        document.documentElement.style.setProperty("--longest", `${event.longest_answer}px`);
        isOpen.current = true;
        answers.current = false;
        pressed.current.clear();
        pointer.current = undefined;
        // It was still folding, with its last answer.
        if (folding.current) show(undefined);
        clearTimeout(folding.current);
        folding.current = undefined;
        setPhase("open");
        setOpenings((many) => many + 1);
        break;
      case "closed": {
        isOpen.current = false;
        left.current = typed.current;
        setPointed(false);
        const go = (): void => {
          folding.current = undefined;
          show(undefined);
          setPhase("away");
        };
        clearTimeout(folding.current);
        if (isCalm()) { go(); break; }
        setPhase("folds");
        folding.current = setTimeout(go, FOLDS_MS);
        break;
      }
      case "answer":
        // Who has closed the bar does not want to see the answer any more.
        if (isOpen.current) show(event.text, event.help);
        // It has arrived after all, although the connection broke off in between, so nobody has to send it again. Whoever types the same
        // words once more keeps them.
        if (isBack.current) setText("");
        isBack.current = false;
        break;
      case "state": {
        const { live, mode, hears, says } = event.state.talking;
        // A new conversation has nothing to do with what stood here before, and nobody waits for the answer to something typed
        // any more. This can't wait until the page is drawn: a microphone that fails says so in the next moment, and that has to stay.
        if (live && !wasLive.current) show(undefined);
        wasLive.current = live;
        if (mode === "listening") told.current = false;
        if (says) answers.current = true;
        // Whoever talks has given up what they had typed some time ago.
        if (live && hears) setText((now) => (now === left.current ? "" : now));
        break;
      }
    }
  });
  const { found = [], sources = [], game = false } = state ?? {};
  // While somebody waits for the next answer, those of the last one are no longer meant.
  const suggestions = waiting ? [] : (state?.suggestions ?? []);
  const { mode = "idle", live = false, muted = false, microphone = false, hears = "", says = "" } = state?.talking ?? {};
  /** Without captions, nobody sees what is spoken. The bar stays and goes by it all the same. */
  const captions = state?.preferences.captions ?? true;

  // One can type at once, whenever the bar opens. What was typed before a click elsewhere is still there, and marked. That
  // happens when the bar closes, because the first letters can come before the page hears that it is open again.
  useLayoutEffect(() => {
    input.current?.focus();
    if (isShut) input.current?.select();
  }, [isShut, state !== undefined]);
  // But when another program takes the keyboard in the middle of a word, a letter can arrive just after the bar has closed. If no other one
  // follows and the bar stays closed, it belongs to what was typed before.
  useEffect(() => {
    if (!isShut || !text) return undefined;
    const late = setTimeout(() => input.current?.select(), LATE_MS);
    return () => clearTimeout(late);
  }, [isShut, text]);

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
      // This one counts in any case. When it has closed the bar, its release goes to another window. If it is pressed again within two
      // seconds, the browser takes it for a key that is still held.
      if (event.key === "Escape") { setText(""); void closeQuickBar(true); return; }
      // The shortcut is still held when the bar opens. Whoever lets go of Alt first has the last key repeated here, as if they typed it.
      if (!event.repeat) pressed.current.add(event.code);
      else if (!pressed.current.has(event.code)) { event.preventDefault(); return; }
      // The space bar presses the button that has the focus.
      if (event.key === " " && document.activeElement instanceof HTMLButtonElement) return;
      if (event.key.length === 1 && !event.ctrlKey && !event.altKey) input.current?.focus();
    };
    const release = (event: KeyboardEvent): void => { pressed.current.delete(event.code); };
    addEventListener("keydown", press);
    addEventListener("keyup", release);
    return () => { removeEventListener("keydown", press); removeEventListener("keyup", release); };
  }, []);

  // New words are an answer of their own.
  useEffect(() => { saidAt.current = performance.now(); setGone(false); setLeaving(false); }, [says, found.length, sources.length, suggestions.length]);

  // The answer stays while it is spoken, while the mouse or the focus is on it, and while something is typed. Then it fades. The bar
  // goes with it, unless the microphone is still open.
  const typing = text !== "";
  const answered = !away && !gone && (note !== undefined || says !== "" || found.length > 0 || sources.length > 0 || suggestions.length > 0);
  /** What one can read of it. */
  const reads = captions ? says : "";
  const seen = answered && (note !== undefined || reads !== "" || found.length > 0 || sources.length > 0 || suggestions.length > 0);
  /** What a button copies: the reply, or what was written in its place. */
  const answer = reads || (note && !note.help && !note.failed ? note.text : "");
  const busy = waiting || mode === "working" || mode === "speaking";
  useEffect(() => {
    if (!answered || busy || held || typing) return undefined;
    // Without a loudspeaker, nobody has heard the reply, and it has to be read as well.
    const unread = says.length * READING_MS - (performance.now() - saidAt.current);
    const stays = STAYS_MS + Math.max(0, unread, (note?.text.length ?? 0) * READING_MS);
    const timers = [setTimeout(() => setLeaving(true), stays), setTimeout(() => setGone(true), stays + FADE_MS)];
    return () => { timers.forEach(clearTimeout); setLeaving(false); };
  }, [answered, note, says, busy, held, typing]);
  useEffect(() => { if (gone && answers.current && !live && !busy && !held && !typing && !isShut) void closeQuickBar(); }, [gone, live, busy, held, typing]);

  /** What could not be sent stands in the field again. */
  const fail = (words: string): void => {
    show(words);
    setNote({ text: words, failed: true });
    if (typed.current) return;
    isBack.current = true;
    setText(sent.current);
  };
  const online = state?.online;
  useEffect(() => { if (waiting && online === false) fail(OFFLINE); }, [online]);

  // The window is exactly as high as what it shows, so that a click beside it goes to the program below.
  useLayoutEffect(() => {
    if (state && !away && root.current) void sizeQuickBar(Math.ceil(root.current.getBoundingClientRect().height));
  }, [state !== undefined, seen, note, reads, away, found.length, sources.length, suggestions.length]);

  if (!state) return null;
  const character = state.account?.character ?? "sterling";
  /** What the user is saying stands where one would type. */
  const caption = typing || waiting || !live || !captions ? "" : hears;
  const does = waiting ? "working" : mode;
  const send = (words: string): void => {
    sent.current = words;
    isBack.current = false;
    answers.current = true;
    show(undefined);
    setWaiting(true);
    ask(words).catch((error: unknown) => fail(messageOf(error)));
  };

  return (
    <main
      ref={root}
      class={`quick${phase === "open" ? "" : ` ${phase}`}`}
      onMouseMove={({ screenX: x, screenY: y }) => {
        // The bar can open under a mouse that nobody touches. Only one that moves holds it.
        const last = pointer.current;
        pointer.current = { x, y };
        if (last && (last.x !== x || last.y !== y)) setPointed(true);
      }}
      onMouseLeave={() => setPointed(false)}
      // The window is a little larger than what one sees, for the light around it. A click there is one beside the bar, and closes it.
      onMouseDown={(event) => { if (event.target === event.currentTarget) void closeQuickBar(); }}
    >
      <form
        class="bar"
        onSubmit={(event) => {
          event.preventDefault();
          const words = text.trim();
          if (!words || waiting) return;
          setText("");
          // What could not be sent comes back into the field only if nothing else stands in it.
          typed.current = "";
          send(words);
        }}
      >
        {/* All of this only slides while the bar opens and closes, so that the graphics card can do it alone. The glass comes out of its left
            end, and what stands on it stays where it is. */}
        <span class="shade" aria-hidden="true" />
        <div class="glass"><div class="slides"><div class="pane">
          <div class="said">
            <input
              ref={input}
              aria-label={`Ask ${NAME[character]}`}
              placeholder={caption ? "" : waiting ? "Working" : `Ask ${NAME[character]}, or type`}
              value={text}
              maxLength={4000}
              autocomplete="off"
              spellcheck={false}
              onInput={(event) => {
                const words = event.currentTarget.value;
                isBack.current = false;
                if (words && live && !told.current) {
                  told.current = true;
                  void tellTyping();
                }
                setText(words);
              }}
            />
            {caption && <Caption>{caption}</Caption>}
          </div>
          <span class={`hint${does === "idle" ? "" : " busy"}`}>Esc to close</span>
          {/* Where nothing may move, a word says what the orb shows (15.6). */}
          {does !== "idle" && <span class="hint does" aria-hidden="true">{STATE[does]}</span>}
          {state.can_talk && (
            // It must not take the focus away from the field.
            <button type="button" class={`mic${microphone && !muted ? " open" : ""}`} aria-label="Mute microphone" aria-pressed={muted} onMouseDown={(event) => event.preventDefault()} onClick={() => void mute()}>{muted ? <MicOffIcon /> : <MicIcon />}</button>
          )}
        </div></div></div>
        {/* While a game is on, there is no light (13.7). */}
        <Light rounded={ROUNDED} colour={COLOUR[character]} mode={does} on={!away && !game} home="left" level={level} round={`${openings}`} />
        <span class="rim" aria-hidden="true"><span class="slides"><Tip rounded={ROUNDED} colour={COLOUR[character]} on={!away && !game} /></span></span>
        <OrbView character={character} mode={does} muted={muted} microphone={microphone} level={level} size={56} mini />
        {/* Whoever can't see the orb hears what it shows (13.12). It is there before there is a word in it, or the first one would be missed. */}
        <span class="unseen" aria-live="polite">{away || does === "idle" ? "" : STATE[does]}</span>
      </form>
      {seen && (
        <section
          class={`answer${leaving ? " leaving" : ""}`}
          // A click with the mouse brings the focus here as well. That alone holds nothing: the mouse can be far away by now.
          onFocusIn={(event) => setInside((event.target as Element).matches(":focus-visible"))}
          onFocusOut={() => setInside(false)}
        >
          {reads && <p>{reads}</p>}
          {/* Nobody has to be told what they hear anyway, so only what is typed or remarked is announced. */}
          {note && <div role="status"><p class={reads ? "aside" : undefined}>{note.text}</p></div>}
          {note?.help && <button type="button" class="button main" onClick={() => void help(note.help!)}>{HELPS[note.help]}</button>}
          <Found all={found} />
          <Sources all={sources} />
          <Next all={suggestions} answer={answer} onSay={send} />
        </section>
      )}
    </main>
  );
};

render(<QuickBar />, document.getElementById("root")!);
