import { useEffect, useRef } from "preact/hooks";
import type { Mode } from "../orb/geometry.ts";
import { brightness, type Moment, opening } from "./glow.ts";
import { outline, type Piece } from "./outline.ts";
import { type Colour, REACH, shiner } from "./shine.ts";

/** What the button for an approval and the light around its card know of each other: how far it is held, and the flash after that. */
export const held = { charge: 0, flash: 0 };

const MODES: Mode[] = ["idle", "listening", "working", "speaking"];
/** How quickly one state goes over into the next (15.6), and how long a sound is remembered. */
const CHANGE_S = 0.12;
const REMEMBERED_S = 0.7;
/** Quieter than this, nobody speaks. How quickly the light takes it for silence, so that it does not flicker between two words. */
const SILENCE = 0.1;
const SILENT_S = 0.35;
/** At rest the light is slow, and where Windows draws without a graphics card, half of the pictures are enough. */
const CALM_MS = 30;
/** If nothing happens for so long, the light goes to sleep, because it would cost power for nobody (13.10). Then it only looks now and then. */
const AWAKE_S = 20;
const FALLS_ASLEEP_S = 1.5;
const ASLEEP_MS = 60;

interface Props {
  /** How round the corners are. */
  rounded: number;
  colour: Colour;
  mode?: Mode;
  /** It can be seen. */
  on: boolean;
  /** The bar folds into its orb. */
  folds?: boolean;
  /** Where the orb is, and the light begins. The bar, which has it on its left, unfolds from there. */
  home: "left" | "bottom right";
  level?: () => number;
  /** Whenever this changes, the light runs around once more, as when the card has opened. */
  round?: string;
}

/**
 * A light that runs around the edge of the bar or of the card. It is drawn in code like the orb, because it follows the real sound. Its
 * canvas lies over the edge and reaches beyond it. Where nothing may move, there is only the thin line that the edge has anyway.
 */
export const Light = ({ rounded, colour, mode = "idle", on, folds = false, home, level, round }: Props) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ colour, mode, level, folds });
  now.current = { colour, mode, level, folds };

  useEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d");
    if (!on || !context || matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)").matches) return undefined;
    const shine = shiner();
    const opened = performance.now();
    let last = opened;
    let pieces: Piece[] = [];
    let size = { width: 0, height: 0, dense: 0 };
    let start = 0;
    let unfolded = 0;
    let asleep = false;
    let still = 1;
    let frame = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;
    /** When something happened last. */
    let busy = opened;
    let painted = now.current.colour;
    const share: Moment["share"] = { idle: 0, listening: 0, working: 0, speaking: 0, [now.current.mode]: 1 };
    /** The sound of the last moments, the newest first. */
    let sounds: { at: number; level: number }[] = [];
    const heard = (ago: number): number => {
      const at = last / 1_000 - ago;
      for (const [i, one] of sounds.entries()) {
        if (one.at > at) continue;
        const newer = sounds[i - 1];
        return newer ? one.level + (newer.level - one.level) * ((at - one.at) / Math.max(1e-3, newer.at - one.at)) : one.level;
      }
      return 0;
    };

    const unfolds = home === "left";
    const measure = (): void => {
      const { clientWidth: width, clientHeight: height } = element;
      const dense = devicePixelRatio;
      const same = size.width === width && size.height === height && size.dense === dense;
      if (!same) {
        size = { width, height, dense };
        element.width = Math.round(width * dense);
        element.height = Math.round(height * dense);
      }
      // The line lies in the middle of the border, which is one pixel wide. How far the bar has unfolded, the style knows best.
      const at = REACH + 0.5;
      const [wide, high, far] = [width - 2 * at, height - 2 * at, unfolds ? opening(Number(getComputedStyle(element).getPropertyValue("--open"))) : 1];
      if (same && far === unfolded) return;
      unfolded = far;
      // A window that has just been made has no room for it yet.
      if (wide <= 0 || high <= 0) { pieces = []; return; }
      pieces = outline(at, at, unfolds ? high + (wide - high) * far : wide, high, rounded - 0.5);
      // The line begins in the middle of the left side. The right side ends in the middle of the corner at the bottom.
      start = unfolds ? 0 : pieces[1]!.stops.at(-1)!.place;
    };

    const draw = (at: number): void => {
      const { mode: to, level: loudness, colour: paint, folds: goes } = now.current;
      if (to !== "idle" || goes || held.charge || held.flash || paint !== painted) busy = at;
      painted = paint;
      const awake = Math.min(1, Math.max(0, 1 - ((at - busy) / 1_000 - AWAKE_S) / FALLS_ASLEEP_S));
      // Its last picture, which has no moving light any more, stays.
      if (awake === 0 && asleep && element.clientWidth === size.width && element.clientHeight === size.height) { rest = setTimeout(() => { frame = requestAnimationFrame(draw); }, ASLEEP_MS); return; }
      asleep = awake === 0;
      frame = requestAnimationFrame(draw);
      const calm = to === "idle" && !goes && share.idle > 0.99 && at - opened > 1_000 && !held.charge && !held.flash;
      if ((calm || document.documentElement.classList.contains("solid")) && at - last < CALM_MS) return;
      const passed = Math.min(0.1, Math.max(0, at - last) / 1_000);
      last = at;
      const step = 1 - Math.exp(-passed / CHANGE_S);
      for (const one of MODES) share[one] += ((one === to ? 1 : 0) - share[one]) * step;
      sounds = [{ at: at / 1_000, level: to === "listening" || to === "speaking" ? (loudness?.() ?? 0) : 0 }, ...sounds.filter((one) => one.at > at / 1_000 - REMEMBERED_S)];
      still += ((sounds[0]!.level < SILENCE ? 1 : 0) - still) * (1 - Math.exp(-passed / SILENT_S));
      const open = (at - opened) / 1_000;
      measure();
      context.setTransform(size.dense, 0, 0, size.dense, 0, 0);
      context.clearRect(0, 0, size.width, size.height);
      const moment: Moment = { time: open, open, unfolds, folds: goes ? Math.min(1, (1 - unfolded) * 4) : 0, awake, share, heard, still, charge: held.charge, flash: held.flash };
      shine(context, { left: 0, top: 0, width: size.width, height: size.height }, pieces, paint, (place) => brightness(place, start, moment));
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(rest);
      context.clearRect(0, 0, element.width, element.height);
    };
  }, [on, rounded, home, round]);

  return <canvas ref={canvas} class="light" aria-hidden="true" />;
};
