import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { messageOf, type Preferences, setPreference } from "./bridge.ts";
import { WarningIcon } from "./icons.tsx";

/** What went wrong, or what to know. Amber and a sign, and never red (15.2). */
export const Note = ({ children }: { children: ComponentChildren }) => <p class="note" role="alert"><WarningIcon /><span>{children}</span></p>;

export const Keys = ({ keys }: { keys: string[] }) => (
  <span class="keys">{keys.flatMap((key, i) => [...(i ? [<span key={`plus-${i}`}>+</span>] : []), <kbd key={key} class="key">{key}</kbd>])}</span>
);

/** Runs one request at a time, and keeps what went wrong for the user. Says whether it has worked. */
export const useRequest = () => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  // The second of two quick clicks comes before the page is drawn anew.
  const runs = useRef(false);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (runs.current) return false;
    runs.current = true;
    setBusy(true);
    setProblem(undefined);
    try { await work(); return true; } catch (error) { setProblem(messageOf(error)); return false; } finally { runs.current = false; setBusy(false); }
  };
  return { busy, problem, run, clear: () => setProblem(undefined) };
};

/** Sends one change after another, so that none gets lost. What was chosen is shown at once, also while the server takes its time. */
export const useChanges = (known: Preferences) => {
  const [chosen, setChosen] = useState<Partial<Preferences>>({});
  /** Which change did not work, so that the message can stand beside it. */
  const [failed, setFailed] = useState<{ key: keyof Preferences; text: string }>();
  const last = useRef(Promise.resolve());
  const change = <K extends keyof Preferences>(key: K, value: Preferences[K]): void => {
    setFailed(undefined);
    setChosen((now) => ({ ...now, [key]: value }));
    last.current = last.current.then(() => setPreference(key, value)).catch((error: unknown) => setFailed({ key, text: messageOf(error) })).then(() => {
      // From now on the program's own word counts, unless something else was chosen meanwhile.
      setChosen(({ [key]: mine, ...others }) => (mine === value ? (others as Partial<Preferences>) : { ...others, [key]: mine } as Partial<Preferences>));
    });
  };
  return { shown: { ...known, ...chosen }, failed, change };
};
export type Changes = ReturnType<typeof useChanges>;

/** What the time is, again and again, as long as one sees the page. */
export const useNow = (every: number): Date => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const look = (): void => { if (!document.hidden) setNow(new Date()); };
    const timer = setInterval(look, every);
    look();
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [every]);
  return now;
};

export interface Choice { value: string; text: string }

/** A setting: its name, a short line of help if it needs one, and on the right what one can do. */
const Words = ({ title, help }: { title: string; help?: ComponentChildren }) => <span class="words"><span>{title}</span>{help && <small>{help}</small>}</span>;

/** One setting with a few values to choose from. */
export const Choose = ({ title, help, value, choices, onChoose }: { title: string; help?: string | undefined; value: string; choices: Choice[]; onChoose: (value: string) => void }) => (
  <label class="row">
    <Words title={title} help={help} />
    <select class="choose" aria-label={title} value={value} onChange={(event) => onChoose(event.currentTarget.value)}>
      {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.text}</option>)}
    </select>
  </label>
);

export const Switch = ({ title, help, on, off = false, onChange }: { title: string; help?: string | undefined; on: boolean; off?: boolean; onChange: (on: boolean) => void }) => (
  // The second click of a double click hits what has come to this place meanwhile.
  <label class={`row${off ? " off" : ""}`} onClick={(event) => { if (event.detail > 1) event.preventDefault(); }}><Words title={title} help={help} /><input type="checkbox" role="switch" aria-label={title} class="switch" checked={on} disabled={off} onChange={(event) => onChange(event.currentTarget.checked)} /></label>
);

/** Something that one can do, such as to sign out. */
export const Act = ({ title, help, children }: { title: string; help?: ComponentChildren; children: ComponentChildren }) => <div class="row"><Words title={title} help={help} />{children}</div>;

/** A few values beside each other, of which one counts. A light glides to the one that was chosen. */
export const Pills = <T extends string>({ title, name, value, choices, onChoose }: { title: string; name: string; value: T | undefined; choices: { value: T; text: string }[]; onChoose: (value: T) => void }) => {
  const box = useRef<HTMLDivElement>(null);
  const glider = useGlider(box, "label.chosen", value);
  return (
    <div ref={box} class="pills" role="radiogroup" aria-label={title}>
      <span ref={glider} class="glider" aria-hidden="true" />
      {choices.map((choice) => (
        <label key={choice.value} class={choice.value === value ? "chosen" : undefined}>
          <input type="radio" name={name} value={choice.value} checked={choice.value === value} onChange={() => onChoose(choice.value)} />{choice.text}
        </label>
      ))}
    </div>
  );
};

/**
 * A light that lies behind the chosen one of several, and glides to the next. Only its place and its size change, by `transform`, so that the
 * graphics card can do it alone. The first time it is simply there.
 */
export const useGlider = (box: { current: HTMLElement | null }, chosen: string, which: unknown) => {
  const glider = useRef<HTMLSpanElement>(null);
  const had = useRef(false);
  useLayoutEffect(() => {
    const around = box.current!;
    const put = (glides: boolean): void => {
      const [light, one] = [glider.current, around.querySelector<HTMLElement>(chosen)];
      if (!light) return;
      light.hidden = !one;
      if (!one) { had.current = false; return; }
      light.classList.toggle("glides", glides && had.current);
      // It has its new size at once, because only the way there is to be seen.
      light.style.width = `${one.offsetWidth}px`;
      light.style.height = `${one.offsetHeight}px`;
      light.style.transform = `translate(${one.offsetLeft}px, ${one.offsetTop}px)`;
      had.current = true;
    };
    put(true);
    // The first time, it only says how large the box is now.
    let first = true;
    const size = new ResizeObserver(() => { if (first) first = false; else put(false); });
    size.observe(around);
    return () => size.disconnect();
  }, [which]);
  return glider;
};

/** Nobody can go on with the keyboard from here. For a moment, the focus is still on a button that can't be seen or pressed any more. */
export const isLost = (): boolean => { const one = document.activeElement; return !one || one === document.body || !one.checkVisibility() || one.matches(":disabled"); };

/**
 * A second question before something is gone for good. The dialog of the browser keeps the focus in it, closes with Escape, and gives the focus
 * back to where it was. If that has gone with the rest, the name of the page or of the group gets it.
 */
export const Sure = ({ title, children, yes, onYes, onClose }: { title: string; children: ComponentChildren; yes: string; onYes: () => Promise<unknown>; onClose: () => void }) => {
  const box = useRef<HTMLDialogElement>(null);
  const { busy, problem, run } = useRequest();
  useLayoutEffect(() => { box.current!.showModal(); }, []);
  const end = (): void => {
    box.current?.close();
    setTimeout(() => { if (isLost()) document.querySelector<HTMLElement>("main :is(h1, h2)[tabindex]")?.focus(); });
  };
  return (
    <dialog
      ref={box} class="sure" aria-labelledby="sure" onClose={onClose}
      // While it is being done, nobody can take it back any more.
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      // The second press of a double click, with which somebody has opened it, lands here as well.
      onMouseDown={(event) => { if (event.detail < 2 && event.target === event.currentTarget && !busy) box.current!.close(); }}
    >
      <div>
        <h2 id="sure">{title}</h2>
        <p>{children}</p>
        {problem && <Note>{problem}</Note>}
        <div class="actions">
          <button type="button" class="button" disabled={busy} onClick={() => box.current!.close()}>Cancel</button>
          <button
            type="button" class="button main" disabled={busy}
            // Whoever clicks twice by habit has not read the question.
            onClick={(event) => { if (event.detail < 2) void run(onYes).then((worked) => { if (worked) end(); }); }}
          >{yes}</button>
        </div>
      </div>
    </dialog>
  );
};
