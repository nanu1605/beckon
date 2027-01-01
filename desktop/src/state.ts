import { useEffect, useState } from "preact/hooks";
import { type AppEvent, type AppState, type Mode, watch } from "./bridge.ts";

// The menu of the browser has nothing to offer here, except where one types.
addEventListener("contextmenu", (event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); });

let loudness = 0;
/** How loud it is now, from 0 to 1. The orb asks for it with every picture, so that nothing else has to be drawn anew. */
export const level = (): number => loudness;

/** Whether a longer task is being done. One that is paused or waits for an answer is not. */
export const isAtWork = ({ online, task }: AppState): boolean => online && (task?.state === "running" || task?.state === "needs_approval");
/** What the orb shows: the conversation, and while nobody talks, whether a task is being done (11.4). */
export const modeOf = (state: AppState): Mode => (state.talking.mode === "idle" && !state.talking.live && isAtWork(state) ? "working" : state.talking.mode);

/** The state of the app, which the program sends whenever it changes. Until it comes, there is nothing to show. */
export const useApp = (onEvent?: (event: AppEvent) => void): AppState | undefined => {
  const [state, setState] = useState<AppState>();
  useEffect(() => watch((event) => {
    if (event.kind === "level") {
      loudness = event.level;
      return;
    }
    if (event.kind === "state") {
      document.documentElement.dataset["character"] = event.state.account?.character ?? "sterling";
      document.documentElement.classList.toggle("solid", !event.state.glass);
      document.documentElement.classList.toggle("no-graphics", !event.state.graphics);
      setState(event.state);
    }
    onEvent?.(event);
  }), []);
  return state;
};
