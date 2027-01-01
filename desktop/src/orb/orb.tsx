import { useEffect, useRef } from "preact/hooks";
import type { Character } from "../../../shared/generated/typescript/protocol.ts";
import { mix, type Mode, type Orb, orbAt, type Shape } from "./geometry.ts";
import { paint } from "./paint.ts";

export const ACCENT: Record<Character, string> = { sterling: "#2FE0A0", vesper: "#FFB48A" };
const SHAPE: Record<Character, Shape> = { sterling: "ticks", vesper: "petals" };
export const NAME: Record<Mode, string> = { idle: "Ready", listening: "Listening", working: "Working", speaking: "Speaking" };

/** How long one state takes to become the next (15.6). */
const CHANGE_MS = 250;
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

const ease = (k: number): number => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);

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
}

export const OrbView = ({ character, mode = "idle", size, mini = false, muted = false, microphone = false, level, beside = false }: Props) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  // The drawing goes on while the properties change, so it reads them from here.
  const now = useRef({ mode, character, level, muted, microphone, beside });
  now.current = { mode, character, level, muted, microphone, beside };
  const wake = useRef<() => void>(() => undefined);

  useEffect(() => {
    const element = canvas.current!;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const started = performance.now();
    let from: Orb | undefined;
    let shown: Orb | undefined;
    let { mode: to, microphone: open } = now.current;
    let changedAt = -Infinity;
    let frame = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;

    const draw = (at: number): void => {
      const pixels = Math.round(size * devicePixelRatio);
      if (element.width !== pixels) element.width = element.height = pixels;
      const { mode: wanted, character: who, level: loudness, muted: silent, microphone: opens } = now.current;
      if (wanted !== to || opens !== open) {
        from = shown;
        [to, open, changedAt] = [wanted, opens, at];
      }
      // A clock that is set back must not turn the orb inside out.
      const since = at - changedAt;
      const progress = since >= 0 && since < CHANGE_MS ? since / CHANGE_MS : 1;
      // Under reduced motion the orb stands still, and only fades from one state to the next (13.12).
      const moment = { shape: SHAPE[who], mini, time: still.matches ? 1.3 : (at - started) / 1000, level: still.matches ? 0.8 : (loudness?.() ?? 0) };
      const target = orbAt({ ...moment, mode: to, microphone: open });
      shown = progress < 1 && from?.marks.length === target.marks.length ? mix(from, target, ease(progress)) : target;
      paint(element, shown, ACCENT[who], silent);
      if (to === "idle" && progress === 1) rest = setTimeout(next, still.matches ? STILL_MS : mini ? REST_MS.small : REST_MS.large);
      else if (now.current.beside && progress === 1) rest = setTimeout(next, still.matches ? STILL_MS : BESIDE_MS);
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
    };
  }, [size, mini]);

  // What changes is shown at once.
  useEffect(() => wake.current(), [mode, character, muted, microphone]);

  return <canvas ref={canvas} class="orb" role="img" aria-label={muted && mode === "idle" ? "Microphone muted" : NAME[mode]} style={{ width: `${size}px`, height: `${size}px` }} />;
};
