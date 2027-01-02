import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { useCalm } from "../calm.ts";
import type { Mode } from "../orb/geometry.ts";
import { atTheTip, brightness, type Moment } from "./glow.ts";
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
/** Where Windows draws without a graphics card, half of the pictures have to be enough. Everywhere else, the light moves with every picture that the screen can show. */
const HALF_MS = 30;
/** The bar opens without this light, and has one at its end meanwhile (`Tip`). So nothing is drawn here until it is nearly open. */
const WAITS_MS = 220;
/** If nothing happens for so long, the light goes to sleep, because it would cost power for nobody (13.10). Then it only looks now and then. */
const AWAKE_S = 20;
const FALLS_ASLEEP_S = 1.5;
const ASLEEP_MS = 60;
/** How quickly it takes the colour of the other character. The orb needs about as long for that. */
const COLOURS_S = 0.18;
/** With high contrast, there is no light either. */
const isPlain = (): boolean => matchMedia("(forced-colors: active)").matches;

interface Props {
  /** How round the corners are. */
  rounded: number;
  colour: Colour;
  mode?: Mode;
  /** It can be seen. */
  on: boolean;
  /** Where the orb is, and the light begins. */
  home: "left" | "bottom right";
  level?: () => number;
  /** Whenever this changes, the light begins anew, and runs around the card once more. One that sleeps wakes up. */
  round?: string;
}

/** The edge of something with so much room around it. Its line lies in the middle of the border, which is one pixel wide. A window that has just been made has no room for it yet. */
const around = (width: number, height: number, rounded: number): Piece[] => {
  const at = REACH + 0.5;
  const [wide, high] = [width - 2 * at, height - 2 * at];
  return wide <= 0 || high <= 0 ? [] : outline(at, at, wide, high, rounded - 0.5);
};

/**
 * A light that runs around the edge of the bar or of the card. It is drawn in code like the orb, because it follows the real sound. Its
 * canvas lies over the edge and reaches beyond it. Where nothing may move, there is only the thin line that the edge has anyway.
 */
export const Light = ({ rounded, colour, mode = "idle", on, home, level, round }: Props) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ colour, mode, level });
  now.current = { colour, mode, level };
  const calm = useCalm();

  useEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d");
    if (!on || calm || !context || isPlain()) return undefined;
    const shine = shiner();
    const opened = performance.now();
    let last = opened;
    let pieces: Piece[] = [];
    let size = { width: 0, height: 0, dense: 0 };
    let start = 0;
    let asleep = false;
    let still = 1;
    let frame = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;
    /** When something happened last. */
    let busy = opened;
    /** The colour that it has now. On the way to another one, it is in between. */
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

    const inBar = home === "left";
    const measure = (): void => {
      const { clientWidth: width, clientHeight: height } = element;
      const dense = devicePixelRatio;
      if (size.width === width && size.height === height && size.dense === dense) return;
      size = { width, height, dense };
      element.width = Math.round(width * dense);
      element.height = Math.round(height * dense);
      pieces = around(width, height, rounded);
      // The line begins in the middle of the left side. The right side ends in the middle of the corner at the bottom.
      start = inBar || !pieces.length ? 0 : pieces[1]!.stops.at(-1)!.place;
    };

    const draw = (at: number): void => {
      const { mode: to, level: loudness, colour: paint } = now.current;
      if (to !== "idle" || held.charge || held.flash || paint !== painted) busy = at;
      const awake = Math.min(1, Math.max(0, 1 - ((at - busy) / 1_000 - AWAKE_S) / FALLS_ASLEEP_S));
      // Its last picture, which has no moving light any more, stays.
      if (awake === 0 && asleep && element.clientWidth === size.width && element.clientHeight === size.height) { rest = setTimeout(() => { frame = requestAnimationFrame(draw); }, ASLEEP_MS); return; }
      asleep = awake === 0;
      frame = requestAnimationFrame(draw);
      if (at - last < HALF_MS && document.documentElement.classList.contains("no-graphics")) return;
      const passed = Math.min(0.1, Math.max(0, at - last) / 1_000);
      last = at;
      const step = 1 - Math.exp(-passed / CHANGE_S);
      if (paint !== painted) {
        const near = painted.map((part, i) => part + (paint[i]! - part) * (1 - Math.exp(-passed / COLOURS_S))) as unknown as Colour;
        painted = near.every((part, i) => Math.abs(part - paint[i]!) < 1) ? paint : near;
      }
      for (const one of MODES) share[one] += ((one === to ? 1 : 0) - share[one]) * step;
      sounds = [{ at: at / 1_000, level: to === "listening" || to === "speaking" ? (loudness?.() ?? 0) : 0 }, ...sounds.filter((one) => one.at > at / 1_000 - REMEMBERED_S)];
      still += ((sounds[0]!.level < SILENCE ? 1 : 0) - still) * (1 - Math.exp(-passed / SILENT_S));
      const time = (at - opened) / 1_000;
      measure();
      context.setTransform(size.dense, 0, 0, size.dense, 0, 0);
      context.clearRect(0, 0, size.width, size.height);
      const moment: Moment = { time, open: inBar ? Infinity : time, awake, share, heard, still, charge: held.charge, flash: held.flash };
      shine(context, { left: 0, top: 0, width: size.width, height: size.height }, pieces, painted, (place) => brightness(place, start, moment));
    };
    const begin = (): void => { frame = requestAnimationFrame(draw); };
    if (inBar) rest = setTimeout(begin, WAITS_MS);
    else begin();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(rest);
      context.clearRect(0, 0, element.width, element.height);
    };
  }, [on, calm, rounded, home, round]);

  return <canvas ref={canvas} class="light" aria-hidden="true" />;
};

/** So much of the bar the light at its end covers. Further away from the end, there is nothing of it. */
const TIP = 320;

/**
 * The light at the end of the bar while it opens and closes. It is drawn once, and then only moved, by the style. So the graphics card can do
 * that alone, with as many pictures as the screen can show, whatever the page has to do meanwhile. Its window gets its size, and the scale of
 * its screen, only when the bar opens, and that can reach the page a moment later.
 */
export const Tip = ({ rounded, colour, on }: Pick<Props, "rounded" | "colour" | "on">) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const calm = useCalm();
  useLayoutEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d");
    if (!on || calm || !context || isPlain()) return undefined;
    const bar = element.parentElement!;
    const draw = (): void => {
      const [width, height, dense] = [bar.clientWidth + 2 * REACH, bar.clientHeight + 2 * REACH, devicePixelRatio];
      element.width = Math.round(TIP * dense);
      element.height = Math.round(height * dense);
      context.setTransform(dense, 0, 0, dense, (TIP - width) * dense, 0);
      shiner()(context, { left: width - TIP, top: 0, width: TIP, height }, around(width, height, rounded), colour, (place) => atTheTip(2 * Math.min(place, 1 - place)));
    };
    draw();
    const watcher = new ResizeObserver(draw);
    watcher.observe(bar, { box: "device-pixel-content-box" });
    return () => watcher.disconnect();
  }, [on, calm, rounded, colour]);
  return <canvas ref={canvas} class="tip" aria-hidden="true" />;
};
