import { useEffect, useState } from "preact/hooks";
import { type AppEvent, type AppState, type Mode, watch } from "./bridge.ts";
import { setCalm } from "./calm.ts";
import { setCovered } from "./seen.ts";

// The menu of the browser has nothing to offer here, except where one types.
addEventListener("contextmenu", (event) => { if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) event.preventDefault(); });

let loudness = 0;
/** How loud it is now, from 0 to 1. The orb asks for it with every picture, so that nothing else has to be drawn anew. */
export const level = (): number => loudness;

/** Whether a longer task is being done. One that is paused or waits for an answer is not. */
export const isAtWork = ({ online, task }: AppState): boolean => online && (task?.state === "running" || task?.state === "needs_approval");
/** What the orb shows: the conversation, and while nobody talks, whether a task is being done (11.4). */
export const modeOf = (state: AppState): Mode => (state.talking.mode === "idle" && !state.talking.live && isAtWork(state) ? "working" : state.talking.mode);

/** So long the colour of one character takes to become that of the other (15.6). The orb takes the same time for its marks (`MORPH_MS`). */
const MORPH_MS = 600;
let morphs: ReturnType<typeof setTimeout> | undefined;
/** What the whole page looks like. The first time it is simply so, and later the colour goes over into the other one. */
const dress = ({ account, glass, graphics, calm, game, covered, locked }: AppState): void => {
  const root = document.documentElement;
  const [before, who] = [root.dataset["character"], account?.character ?? "sterling"];
  setCalm(calm || game);
  setCovered(locked || (covered && location.pathname.endsWith("/main.html")));
  if (before && before !== who) {
    clearTimeout(morphs);
    root.classList.add("morphs");
    morphs = setTimeout(() => root.classList.remove("morphs"), MORPH_MS + 50);
  }
  root.dataset["character"] = who;
  root.classList.toggle("solid", !glass);
  root.classList.toggle("no-graphics", !graphics);
  // While a game is on, the bar has no glass and no light (13.7).
  root.classList.toggle("plain", game);
};

/** The state of the app, which the program sends whenever it changes. Until it comes, there is nothing to show. */
export const useApp = (onEvent?: (event: AppEvent) => void): AppState | undefined => {
  const [state, setState] = useState<AppState>();
  useEffect(() => watch((event) => {
    if (event.kind === "level") {
      loudness = event.level;
      return;
    }
    if (event.kind === "state") {
      dress(event.state);
      setState(event.state);
    }
    onEvent?.(event);
  }), []);
  return state;
};
