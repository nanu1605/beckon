import { useEffect, useState } from "preact/hooks";

/**
 * Whether nothing may move (13.12). It is decided in one place, for the style and for everything that is drawn: the class `calm` on the root
 * element. Before the program has said anything, only the browser knows whether Windows wants it.
 */
const root = document.documentElement;
const browser = matchMedia("(prefers-reduced-motion: reduce)");
const hears = new Set<() => void>();
let told = false;

export const isCalm = (): boolean => root.classList.contains("calm");
const settle = (): void => {
  const now = told || browser.matches;
  if (now === isCalm()) return;
  root.classList.toggle("calm", now);
  for (const hear of [...hears]) hear();
};
/** What the program says: Windows or the user wants it, or a game is on. */
export const setCalm = (on: boolean): void => { told = on; settle(); };
settle();
browser.addEventListener("change", settle);

/** The same for a part of a page that is another one then. */
export const useCalm = (): boolean => {
  const [calm, setIt] = useState(isCalm);
  useEffect(() => {
    const hear = (): void => setIt(isCalm());
    hears.add(hear);
    hear();
    return () => { hears.delete(hear); };
  }, []);
  return calm;
};
