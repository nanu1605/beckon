/**
 * Whether anybody can see this page. The browser knows when its window is minimised. That another window covers it completely, or that
 * Windows is locked, only the program knows. Then nothing is drawn and nothing is looked up (13.10).
 */
const root = document.documentElement;
const hears = new Set<() => void>();
let told = false;

export const isSeen = (): boolean => !document.hidden && !root.classList.contains("covered");
const settle = (covered: boolean): void => {
  if (root.classList.contains("covered") === covered) return;
  root.classList.toggle("covered", covered);
  for (const hear of [...hears]) hear();
};
/** What the program says. It looks every two seconds. */
export const setCovered = (on: boolean): void => {
  if (on === told) return;
  told = on;
  settle(on);
};
/** `hear` is called whenever it is another way round. Returns how to end that. */
export const onSeen = (hear: () => void): (() => void) => {
  hears.add(hear);
  return () => { hears.delete(hear); };
};
document.addEventListener("visibilitychange", () => { for (const hear of [...hears]) hear(); });
// Whoever comes back with the mouse or the keyboard sees it sooner than the program notices.
for (const sign of ["pointermove", "pointerdown", "keydown", "focus"]) addEventListener(sign, () => settle(false), { passive: true });
