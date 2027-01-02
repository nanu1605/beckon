import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import { sendNow, useStill, Waiting } from "../approval.tsx";
import { type AppState, closeMain, goTo, type Line, type MainPage, maximiseMain, minimiseMain, type Task } from "../bridge.ts";
import { ActivityIcon, CloseIcon, MaximiseIcon, MemoryIcon, MinimiseIcon, RemindersIcon, ResearchIcon, RoutinesIcon, SettingsIcon, TalkIcon } from "../icons.tsx";
import { Light } from "../light/light.tsx";
import { colourOf } from "../light/shine.ts";
import { ACCENT } from "../orb/orb.tsx";
import { Activity } from "../pages/activity.tsx";
import { FirstRun, forgetStep } from "../pages/first-run.tsx";
import { belongsTo } from "../pages/lists.tsx";
import { Memory } from "../pages/memory.tsx";
import { Panel } from "../pages/panel.tsx";
import { Reminders } from "../pages/reminders.tsx";
import { Research } from "../pages/research.tsx";
import { Routines } from "../pages/routines.tsx";
import { Settings } from "../pages/settings.tsx";
import { SignIn } from "../pages/sign-in.tsx";
import { Talk, useTalk } from "../pages/talk.tsx";
import { useGlider, useNow } from "../parts.tsx";
import { useApp } from "../state.ts";
import { FullTask, isOver, SmallTask, useKept } from "../task.tsx";
import { planOf } from "../words.ts";

const COLOUR = { sterling: colourOf(ACCENT.sterling), vesper: colourOf(ACCENT.vesper) };
const PAGES: [MainPage, string, typeof TalkIcon][] = [
  ["talk", "Talk", TalkIcon], ["activity", "Activity", ActivityIcon], ["memory", "Memory", MemoryIcon], ["routines", "Routines", RoutinesIcon], ["reminders", "Reminders", RemindersIcon], ["research", "Research", ResearchIcon],
  ["settings", "Settings", SettingsIcon],
];

/** All pages (13.4). The light behind the chosen one glides to the next. */
const Rail = ({ page }: { page: MainPage }) => {
  const box = useRef<HTMLElement>(null);
  const glider = useGlider(box, "[aria-current]", page);
  // In a very low window, it scrolls.
  useLayoutEffect(() => { box.current!.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [page]);
  return (
    <nav ref={box} class="rail" aria-label="Pages">
      <span ref={glider} class="glider" aria-hidden="true" />
      {PAGES.map(([name, text, Icon]) => <button key={name} type="button" class={name === "settings" ? "last" : undefined} title={text} aria-current={name === page ? "page" : undefined} onClick={() => void goTo(name)}><Icon /><span>{text}</span></button>)}
    </nav>
  );
};

/** The whole bar moves the window. In the first run there is nothing to do but to go on or to close it (16.4). */
const TitleBar = ({ state, brief }: { state: AppState | undefined; brief: boolean }) => {
  const now = useNow(60_000);
  return (
    <header class="titlebar">
      <img src="wordmark.svg" alt={SHORT_NAME} />
      {state?.account && !brief && <span class="plan">{planOf(state.plan, now)}</span>}
      <div>
        {!brief && <button type="button" aria-label="Minimise" onClick={() => void minimiseMain()}><MinimiseIcon /></button>}
        {!brief && <button type="button" aria-label="Maximise" onClick={() => void maximiseMain()}><MaximiseIcon /></button>}
        <button type="button" aria-label="Close to tray" onClick={() => { sendNow(); void closeMain(); }}><CloseIcon /></button>
      </div>
    </header>
  );
};

/** All steps of a task, on the page Talk (16.2). The mouse on it keeps it there when it is over. */
const Steps = ({ state, task }: { state: AppState; task: Task }) => (
  <div class="lit-card" {...useKept()}>
    <FullTask key={task.id} state={state} task={task} />
    <Light rounded={14} colour={COLOUR[state.account!.character]} on home="bottom right" round={`${task.id} ${isOver(task)}`} />
  </div>
);

const MainWindow = () => {
  const [added, setAdded] = useState<Line>();
  /** How often each of the user's lists has become another one. */
  const [changed, setChanged] = useState({ reminders: 0, memories: 0, routines: 0 });
  const talk = useTalk();
  const state = useStill(useApp((event) => {
    if (event.kind === "activity") setAdded(event.line);
    if (event.kind === "personal") setChanged((now) => ({ ...now, [event.what]: now[event.what] + 1 }));
    talk.hear(event);
  }));
  const user = state?.account?.email;
  belongsTo(user);
  useEffect(() => { talk.clear(); if (state && !user) forgetStep(); }, [state !== undefined, user]);
  const isReady = state !== undefined && state.account !== null && state.set_up;
  const page = state?.page ?? "talk";
  const [card, task] = isReady ? [state.card, state.task] : [null, null];
  const isTalk = page === "talk";
  const asks = useRef<HTMLDivElement>(null);
  // In a low window, the question would begin below its edge.
  useLayoutEffect(() => { asks.current?.scrollIntoView({ block: "nearest" }); }, [card?.id, isTalk]);
  /** What was clicked on another page to be tried: the answer comes on the page Talk. */
  const say = (words: string): void => { void goTo("talk"); talk.send(words); };
  return (
    <div class="window">
      <TitleBar state={state} brief={state !== undefined && state.account !== null && !state.set_up} />
      {state && !state.account && <SignIn signedOut={state.signed_out} />}
      {state?.account && !state.set_up && <FirstRun key={user} state={state} />}
      {isReady && (
        <div class="inside">
          <Rail page={page} />
          <div key={user} class={`stage ${isTalk ? "talks" : "reads"}${card || task ? " busy" : ""}`}>
            {/* What waits for the user stands first, whichever page is open (10.4). Here it is always the same part of the page, also when a task
                comes or goes or another page opens, and the style puts it where it belongs. */}
            <div class="beside-it">
              {card && <div key={card.id} ref={asks} class="waits"><Waiting card={card} /></div>}
              {task && (isTalk ? <Steps key="steps" state={state} task={task} /> : <div key="small" class="small-task"><SmallTask key={task.id} state={state} task={task} /></div>)}
            </div>
            {isTalk ? <Talk key="talk" state={state} talk={talk} />
              : page === "activity" ? <Activity key="activity" added={added} online={state.online} onSay={say} />
              : page === "memory" ? <Memory key="memory" online={state.online} changed={changed.memories} onSay={say} />
              : page === "routines" ? <Routines key="routines" online={state.online} changed={changed.routines} onSay={say} />
              : page === "reminders" ? <Reminders key="reminders" online={state.online} changed={changed.reminders} onSay={say} />
              : page === "research" ? <Research key="research" written={task?.state === "done"} onSay={say} />
              : <Settings key="settings" state={state} />}
            {isTalk && !card && !task && <Panel key="panel" state={state} changed={changed.reminders} onSay={talk.send} />}
          </div>
        </div>
      )}
    </div>
  );
};

/** Where the mouse is on a card or a row, so that its light can follow (`.glows` in the style). */
const useGlow = (): void => useEffect(() => {
  const move = (event: PointerEvent): void => {
    const box = event.target instanceof Element ? event.target.closest<HTMLElement>(".glows") : null;
    if (!box) return;
    const { left, top } = box.getBoundingClientRect();
    box.style.setProperty("--x", `${event.clientX - left}px`);
    box.style.setProperty("--y", `${event.clientY - top}px`);
  };
  addEventListener("pointermove", move, { passive: true });
  return () => removeEventListener("pointermove", move);
}, []);

const Lit = () => { useGlow(); return <MainWindow />; };

render(<Lit />, document.getElementById("root")!);
