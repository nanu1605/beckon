import { useEffect, useRef } from "preact/hooks";
import type { Character } from "../../../shared/generated/typescript/protocol.ts";
import { isCalm, useCalm } from "../calm.ts";
import { type Colour, colourOf } from "../light/shine.ts";
import { mix, type Mode, type Orb, orbAt, type Shape, spread } from "./geometry.ts";
import { type Lean, paint } from "./paint.ts";

export const ACCENT: Record<Character, string> = { sterling: "#2FE0A0", vesper: "#FFB48A" };
const COLOUR: Record<Character, Colour> = { sterling: colourOf(ACCENT.sterling), vesper: colourOf(ACCENT.vesper) };
const SHAPE: Record<Character, Shape> = { sterling: "ticks", vesper: "petals" };
export const NAME: Record<Mode, string> = { idle: "Ready", listening: "Listening", working: "Working", speaking: "Speaking" };

/** How long one state takes to become the next, and one character the other (15.6). */
const CHANGE_MS = 250;
const MORPH_MS = 600;
/**
 * At rest the orb moves so slowly that few pictures are enough. In between, the page sleeps. The small orb is always there and
 * moves by less than half a pixel from one of its five pictures a second to the next. More of them would need more than 1% of a
 * processor without a graphics card (13.10).
 */
const REST_MS = { small: 200, large: 76 };
/** A task can take ten minutes, and nobody watches the orb meanwhile. */
const BESIDE_MS = 45;
/** Under reduced motion it stands still, and only looks now and then whether the screen has changed. */
const STILL_MS = 1_000;
/** So far the orb leans towards the mouse at most, on a drawing of 440, and how far away the mouse is then. */
const LEANS = 13;
const LEANS_AT_PX = 420;
/** How quickly it follows, and what nobody sees any more. */
const FOLLOWS_S = 0.16;
const UPRIGHT = 0.05;

const ease = (k: number): number => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const between = ([r, g, b]: Colour, to: Colour, k: number): Colour => [r + (to[0] - r) * k, g + (to[1] - g) * k, b + (to[2] - b) * k];
const hexOf = (colour: Colour): string => `#${colour.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;

interface Props {
  character: Character;
  mode?: Mode;
  size: number;
  mini?: boolean;
  /** The microphone is switched off. */
  muted?: boolean;
  /** The microphone is open. */
  microphone?: boolean;
  /** How loud it is, from 0 to 1. Asked for every picture. */
  level?: () => number;
  /** What it shows goes on for long, and nobody waits for it. */
  beside?: boolean;
  /** Its ring and its bars lean towards the mouse (15.6). */
  follows?: boolean;
}

export const OrbView = ({ character, mode = "idle", size, mini = false, muted = false, microphone = false, level, beside = false, follows = false }: Props) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  // The drawing goes on while the properties change, so it reads them from here.
  const now = useRef({ mode, character, size, level, muted, microphone, beside });
  now.current = { mode, character, size, level, muted, microphone, beside };
  const wake = useRef<() => void>(() => undefined);
  /** Where the orb leans to, in parts of the furthest: both from -1 to 1. */
  const wanted = useRef<Lean>({ x: 0, y: 0 });
  const calm = useCalm();

  useEffect(() => {
    const element = canvas.current!;
    const started = performance.now();
    let from: { orb: Orb; colour: Colour } | undefined;
    let shown: { orb: Orb; colour: Colour } | undefined;
    let { mode: to, microphone: open, character: who } = now.current;
    /** When the last change began, and how long it takes. */
    let [changedAt, lasts] = [-Infinity, CHANGE_MS];
    let lean: Lean = { x: 0, y: 0 };
    let last = started;
    let frame = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;

    const draw = (at: number): void => {
      const pixels = Math.round(now.current.size * devicePixelRatio);
      // A new canvas is 300 wide and 150 high, and so wide is the large orb as well.
      if (element.width !== pixels || element.height !== pixels) element.width = element.height = pixels;
      const { mode: does, character: is, level: loudness, muted: silent, microphone: opens } = now.current;
      const still = isCalm();
      if (does !== to || opens !== open || is !== who) {
        // Who changes the character and then speaks at once sees both changes end together.
        const left = at - changedAt >= 0 ? Math.max(0, lasts - (at - changedAt)) : 0;
        lasts = is !== who ? (still ? CHANGE_MS : MORPH_MS) : Math.max(CHANGE_MS, left);
        from = shown;
        [to, open, who, changedAt] = [does, opens, is, at];
      }
      // A clock that is set back must not turn the orb inside out.
      const since = at - changedAt;
      const progress = from && since >= 0 && since < lasts ? since / lasts : 1;
      // Under reduced motion the orb stands still, and only fades from one state to the next (13.12).
      const moment = { shape: SHAPE[who], mini, time: still ? 1.3 : (at - started) / 1000, level: still ? 0.8 : (loudness?.() ?? 0) };
      const target = { orb: spread(orbAt({ ...moment, mode: to, microphone: open })), colour: COLOUR[who] };
      shown = progress < 1 && from ? { orb: mix(from.orb, target.orb, ease(progress)), colour: between(from.colour, target.colour, ease(progress)) } : target;

      // At rest, the last picture can be long ago. What begins to move then begins softly all the same.
      const passed = Math.min(0.034, Math.max(0, at - last) / 1_000);
      last = at;
      const goal = still ? { x: 0, y: 0 } : { x: wanted.current.x * LEANS, y: wanted.current.y * LEANS };
      const closer = still ? 1 : 1 - Math.exp(-passed / FOLLOWS_S);
      lean = { x: lean.x + (goal.x - lean.x) * closer, y: lean.y + (goal.y - lean.y) * closer };
      const leans = Math.hypot(goal.x - lean.x, goal.y - lean.y) > UPRIGHT;

      paint(element, shown.orb, hexOf(shown.colour), silent, lean);
      if (to === "idle" && progress === 1 && !leans) rest = setTimeout(next, still ? STILL_MS : mini ? REST_MS.small : REST_MS.large);
      else if (now.current.beside && progress === 1 && !leans) rest = setTimeout(next, still ? STILL_MS : BESIDE_MS);
      else next();
    };

    // Nothing is drawn while the window is hidden.
    const next = (): void => {
      clearTimeout(rest);
      cancelAnimationFrame(frame);
      if (!document.hidden) frame = requestAnimationFrame(draw);
    };
    wake.current = next;
    document.addEventListener("visibilitychange", next);
    next();
    return () => {
      document.removeEventListener("visibilitychange", next);
      clearTimeout(rest);
      cancelAnimationFrame(frame);
      // Nobody may wake it any more, or it would go on drawing where nobody sees it.
      wake.current = () => undefined;
    };
  }, [mini]);

  // What changes is shown at once.
  useEffect(() => wake.current(), [mode, character, size, muted, microphone, calm]);

  useEffect(() => {
    if (!follows || calm) return undefined;
    const leanTo = (x: number, y: number): void => { wanted.current = { x, y }; wake.current(); };
    const move = (event: PointerEvent): void => {
      // A finger points at nothing when it is not there.
      if (event.pointerType === "touch") return;
      const { left, top, width, height } = canvas.current!.getBoundingClientRect();
      const [x, y] = [(event.clientX - left - width / 2) / LEANS_AT_PX, (event.clientY - top - height / 2) / LEANS_AT_PX];
      const far = Math.max(1, Math.hypot(x, y));
      leanTo(x / far, y / far);
    };
    const leave = (): void => leanTo(0, 0);
    addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      leave();
    };
  }, [follows, calm]);

  return <canvas ref={canvas} class="orb" role="img" aria-label={muted && mode === "idle" ? "Microphone muted" : NAME[mode]} style={{ width: `${size}px`, height: `${size}px` }} />;
};
