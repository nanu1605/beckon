import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type AppState, controlTask, keepTask, openFound, type Task, undoTask } from "./bridge.ts";
import { FileIcon, FolderIcon, UndoIcon, WarningIcon } from "./icons.tsx";

/** So long a button says what it has asked for. A step that is being done comes to its end first. */
const PATIENCE_MS = 12_000;
/** So many things that were made have a button on the card. The first ones matter most. */
const MOST_MADE = 3;
/** So long after something has changed around the buttons, they take nothing. */
const SETTLES_MS = 500;

export const isOver = ({ state }: Task): boolean => state === "done" || state === "stopped" || state === "failed";
/** "Step 3 of 5" */
export const stepOf = ({ current, steps }: Task): string => (steps.length ? `Step ${current} of ${steps.length}` : "");
/** How far the bar is, from 0 to 1. At the last step something is still to be done, so it is full only at the end. */
const shareOf = ({ state, current, steps }: Task): number => (state === "done" ? 1 : steps.length ? Math.min(current, steps.length - 0.5) / steps.length : 0);

const Sign = ({ d, children }: { d?: string; children?: ComponentChildren }) => (
  <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{d && <path class="drawn" d={d} pathLength={100} />}{children}</svg>
);
const Tick = () => <Sign d="m5 12.5 4.5 4.5L19 7.5" />;

/** As long as the mouse or the keyboard is on the card, one that has ended stays. */
export const useKept = () => {
  const on = useRef({ mouse: false, keyboard: false, told: false });
  const say = (change: { mouse?: boolean; keyboard?: boolean }): void => {
    Object.assign(on.current, change);
    const now = on.current.mouse || on.current.keyboard;
    if (now === on.current.told) return;
    on.current.told = now;
    void keepTask(now);
  };
  // What goes from under the mouse does not say that the mouse has left it.
  useEffect(() => () => say({ mouse: false, keyboard: false }), []);
  return {
    // Also if the card has come to where the mouse is.
    onPointerEnter: () => say({ mouse: true }),
    onPointerMove: () => say({ mouse: true }),
    onPointerLeave: () => say({ mouse: false }),
    onFocusIn: (event: FocusEvent) => say({ keyboard: (event.target as Element).matches(":focus-visible") }),
    onFocusOut: () => say({ keyboard: false }),
  };
};

/** How far it is. Light flows through what is done and flares up at its end, as long as somebody works. */
const Progress = ({ task, works }: { task: Task; works: boolean }) => (
  <div
    class={`progress${works ? " works" : ""}${task.steps.length ? "" : " plans"}`} style={{ "--done": shareOf(task), "--steps": task.steps.length || 1 }}
    role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={task.steps.length} aria-valuenow={task.current} aria-valuetext={task.state === "done" ? "Done" : stepOf(task) || "Making a plan"}
  >
    <div class="track"><div class="fill"><div class="flow" /></div></div>
    <div class="head" />
  </div>
);

/**
 * Where the buttons of a task lie, another one can have been a moment ago: Cancel of a question, or Stop in place of Undo. Whoever clicks twice
 * by habit has not meant them with the second click. `about` is what makes them others, and says whether a question stands beside them.
 */
const useSettled = (box: RefObject<HTMLElement | null>, about: string) => {
  const changed = useRef(0);
  const early = useRef(false);
  const top = useRef<number>(undefined);
  const stir = (): void => { changed.current = performance.now(); };
  const isSettled = (): boolean => performance.now() - changed.current > SETTLES_MS;
  useLayoutEffect(stir, [about]);
  useLayoutEffect(() => {
    const now = box.current?.getBoundingClientRect().top;
    if (now !== top.current) stir();
    top.current = now;
  });
  // The small card stands on the orb. When its window gets lower, everything in it moves down.
  useEffect(() => { addEventListener("resize", stir); return () => removeEventListener("resize", stir); }, []);
  return {
    onPointerDown: () => { early.current = !isSettled(); },
    /** Whether a press counts. One with the keyboard has no number. */
    counts: ({ detail }: MouseEvent): boolean => detail <= 1 && isSettled() && !(detail === 1 && early.current),
  };
};

interface Button { key: string; text: ComponentChildren; look?: string; title?: string; off?: boolean; press: () => void }

/**
 * Pause, or Carry on, and Stop. At the end, what it has made, and Undo, which happen on this PC and need no connection. What comes of a press,
 * the next state says. A button that does nothing now keeps the keyboard, and when its row becomes another one, the first button there gets it.
 */
const Buttons = ({ state: { card, online }, task: { id, state, created, can_undo }, over }: { state: AppState; task: Task; over: boolean }) => {
  const box = useRef<HTMLDivElement>(null);
  const around = useRef<Element | null>(null);
  const [asked, setAsked] = useState<"pause" | "resume" | "stop" | "undo">();
  useEffect(() => setAsked(undefined), [state, online]);
  useEffect(() => {
    if (!asked || asked === "undo") return undefined;
    const timer = setTimeout(() => setAsked(undefined), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [asked]);
  const { onPointerDown, counts } = useSettled(box, `${card?.id} ${state} ${online} ${created.length} ${can_undo}`);
  // Read before the page changes: a button that goes takes the keyboard with it.
  const had = document.hasFocus() && (box.current?.contains(document.activeElement) ?? false);
  useLayoutEffect(() => {
    around.current = box.current?.closest(".task") ?? around.current;
    if (had && !box.current?.contains(document.activeElement)) (box.current ?? around.current)?.querySelector("button")?.focus();
  });

  const wish = (command: "pause" | "resume" | "stop", name: string, doing: string, key: string, look = ""): Button => ({
    // Whoever has pressed Pause can still press Stop.
    key, look, text: asked === command ? doing : name, off: !online || asked === command || asked === "stop",
    press: () => { setAsked(command); void controlTask(id, command); },
  });
  const made = created.slice(0, MOST_MADE);
  const folders = made.filter(({ is_folder }) => is_folder).length;
  const buttons: Button[] = over ? [
    ...made.map(({ ref, name, is_folder }, i): Button => ({
      key: ref, look: i ? "" : " main", title: name, press: () => void openFound(ref),
      text: <>{is_folder ? <FolderIcon /> : <FileIcon />}<span class="name">{!is_folder ? `Open ${name}` : folders > 1 ? `Show ${name}` : "Show the folder"}</span></>,
    })),
    ...(can_undo ? [{ key: "undo", text: <><UndoIcon />Undo</>, off: asked === "undo", press: () => { setAsked("undo"); void undoTask(id); } }] : []),
  ] : [
    // Pause and Carry on are one button, so that the keyboard stays on it.
    ...(state === "paused" ? [wish("resume", "Carry on", "Carrying on", "go", " main")] : state === "waiting_for_answer" ? [] : [wish("pause", "Pause", "Pausing", "go")]),
    wish("stop", "Stop", "Stopping", "stop"),
  ];
  return buttons.length ? (
    <div ref={box} class={`controls${over ? " made" : ""}`} onPointerDown={onPointerDown}>
      {buttons.map(({ key, text, look = "", title, off = false, press }) => (
        <button key={key} type="button" class={`button${look}`} title={title} aria-disabled={off} onClick={(event) => { if (!off && counts(event)) press(); }}>{text}</button>
      ))}
    </div>
  ) : null;
};

/** How the user can answer a question of the task. They say it like everything else. */
const Answering = ({ state }: { state: AppState }) => {
  const { keys } = state.shortcuts.talk;
  return (
    <p class="how">
      Press <span class="keys">{keys.flatMap((key, i) => [...(i ? [<span key={`plus-${i}`}>+</span>] : []), <kbd key={key} class="key">{key}</kbd>])}</span> and {state.can_talk ? "say it" : "type it"}.
    </p>
  );
};

/** What there is to read besides the steps: why it waits, what it asks, or what has come of it. */
const Words = ({ state, task }: { state: AppState; task: Task }) => {
  const { text } = task;
  if (isOver(task)) {
    return (
      <p class={`came ${task.state}`} role="status">
        {task.state === "done" ? <Tick /> : task.state === "failed" ? <WarningIcon /> : <Sign><rect x="5.5" y="5.5" width="13" height="13" rx="3" /></Sign>}
        <span>{text ?? { done: "Done.", stopped: "Stopped.", failed: "This did not work." }[task.state as "done"]}</span>
      </p>
    );
  }
  // Only one that is at work goes on when the connection is back soon. After a minute, the server lets it pause and asks.
  const offline = "No connection.";
  if (task.state === "waiting_for_answer") {
    return <div class="asked"><p role="status">{text ?? "I need an answer before I can go on."}</p>{state.online ? <Answering state={state} /> : <p class="how">{offline}</p>}</div>;
  }
  if (task.state === "paused") return <p class="why" role="status">{text ?? "Nothing happens until you carry on."}{state.online ? "" : ` ${offline}`}</p>;
  if (!state.online) return <p class="why" role="status">Waiting for the connection.</p>;
  // How far a long step is, such as "Reading pages, 3 of 5 so far". The question for an approval stands below, and would only be read twice.
  return task.state === "running" && text ? <p key={text} class="why">{text}</p> : null;
};

/** The task on the small card: the step that it is at, and how far it is (16.5). */
export const SmallTask = ({ state, task, children }: { state: AppState; task: Task; children?: ComponentChildren }) => {
  const works = state.online && task.state === "running";
  const label = task.steps[task.current - 1]?.label ?? "Making a plan";
  const over = isOver(task);
  return (
    <section class={`task ${state.online || over ? task.state : "offline"}`} aria-label={task.title}>
      <header><h1>{task.title}</h1>{children}</header>
      {over ? <Words state={state} task={task} /> : (
        <div class="now">
          <span key={label} class="step" role="status">{label}</span>
          <span class="count">{task.state === "paused" ? `Paused${task.steps.length ? ` at step ${task.current} of ${task.steps.length}` : ""}` : stepOf(task)}</span>
        </div>
      )}
      <Progress task={task} works={works} />
      {!over && <Words state={state} task={task} />}
      <Buttons state={state} task={task} over={over} />
    </section>
  );
};

const SAID = { done: "Done", running: "Now", needs_approval: "Needs your approval", waiting: "Later", skipped: "Left out", failed: "Did not work" };

/** The task in the main window, with all its steps (16.2). */
export const FullTask = ({ state, task }: { state: AppState; task: Task }) => {
  const over = isOver(task);
  return (
    <section class={`task full ${state.online || over ? task.state : "offline"}`} aria-label={task.title}>
      <h2>{task.title}</h2>
      <ol class="steps">
        {task.steps.map(({ number, label, state: how }, i) => (
          <li key={number} class={`is-${how}`} aria-current={!over && i === task.current - 1 ? "step" : undefined}>
            <span key={how} class="sign">
              {how === "done" ? <Tick />
                : how === "failed" ? <Sign d="m7 7 10 10M17 7 7 17" />
                : how === "skipped" ? <Sign d="M7 12h10" />
                : how === "needs_approval" ? <Sign><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" /></Sign>
                : how === "running" && !over ? <span class={task.state === "running" && state.online ? "spins" : undefined}><Sign><circle cx="12" cy="12" r="8" stroke-opacity="0.25" /><path d="M12 4a8 8 0 0 1 8 8" /></Sign></span>
                : <Sign><circle cx="12" cy="12" r="8" /></Sign>}
            </span>
            <span><span class="unseen">{SAID[how]}: </span><span key={label} class="label">{label}</span></span>
          </li>
        ))}
      </ol>
      <Words state={state} task={task} />
      <Buttons state={state} task={task} over={over} />
    </section>
  );
};
