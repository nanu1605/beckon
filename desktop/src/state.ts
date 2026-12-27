import { useEffect, useState } from "preact/hooks";
import { type AppEvent, type AppState, watch } from "./bridge.ts";

// The menu of the browser has nothing to offer here, except where one types.
addEventListener("contextmenu", (event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); });

let loudness = 0;
/** How loud it is now, from 0 to 1. The orb asks for it with every picture, so that nothing else has to be drawn anew. */
export const level = (): number => loudness;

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
      setState(event.state);
    }
    onEvent?.(event);
  }), []);
  return state;
};
