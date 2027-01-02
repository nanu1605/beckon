import { useEffect, useRef } from "preact/hooks";
import { useCalm } from "../calm.ts";
import { held } from "./light.tsx";
import { outline, type Piece } from "./outline.ts";
import { type Colour, colourOf, hot, shiner } from "./shine.ts";

/** What the button does: nothing, it is held, it was held long enough but the key is still down, or the user has allowed it. */
export type Phase = "rest" | "now" | "full" | "done";

const AMBER = colourOf("#FFD166");
/** The sparks fly as far as this beyond the button. */
const AROUND = 40;
/** What was filled flows back when the button is let go too early. */
const BACK_MS = 240;
const FLASH_MS = 420;
const SPARKS_A_SECOND = 130;
const rgba = ([r, g, b]: Colour, alpha: number): string => `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;

interface Spark { x: number; y: number; dx: number; dy: number; age: number; life: number; size: number }

/**
 * What one sees of holding: a bright wave fills the button, sparks leave it, and the light around the card climbs with it. Whether the
 * button was held long enough is decided elsewhere (`Hold`), so nothing that is drawn here can allow anything.
 */
export const Charge = ({ phase, lasts }: { phase: Phase; lasts: number }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef(phase);
  const wake = useRef<() => void>(() => undefined);
  now.current = phase;
  const calm = useCalm();

  useEffect(() => {
    const element = canvas.current!;
    const button = element.parentElement!;
    const words = button.querySelector<HTMLElement>(".says")!;
    const context = element.getContext("2d");
    if (!context || calm) return undefined;
    const shine = shiner();
    let sparks: Spark[] = [];
    let pieces: Piece[] = [];
    let size = { width: 0, height: 0, dense: 0 };
    let filled = 0;
    let flash = 0;
    let was: Phase = "rest";
    let begun = 0;
    let last = 0;
    let owed = 0;
    let frame = 0;

    const draw = (at: number): void => {
      const passed = Math.min(0.05, Math.max(0, at - last) / 1_000);
      last = at;
      const does = now.current;
      if (does !== was) {
        if (does === "now") begun = at;
        if (does === "done") flash = 1;
        was = does;
      }
      filled = does === "now" ? Math.min(1, (at - begun) / lasts) : does === "rest" ? Math.max(0, filled - (passed * 1_000) / BACK_MS) : 1;
      flash = Math.max(0, flash - (passed * 1_000) / FLASH_MS);
      held.charge = filled;
      held.flash = flash ** 2;

      const [width, height, dense, begins] = [button.offsetWidth, button.offsetHeight, devicePixelRatio, words.offsetLeft];
      const edge = filled * (width + 8) - 4;
      button.style.setProperty("--filled", filled.toFixed(4));
      // The words take the other colour exactly where the wave is.
      button.style.setProperty("--reached", `${(edge - begins).toFixed(1)}px`);
      if (size.width !== width || size.height !== height || size.dense !== dense) {
        size = { width, height, dense };
        element.width = Math.round((width + 2 * AROUND) * dense);
        element.height = Math.round((height + 2 * AROUND) * dense);
        pieces = outline(0.75, 0.75, width - 1.5, height - 1.5, height / 2);
      }
      context.setTransform(dense, 0, 0, dense, AROUND * dense, AROUND * dense);
      context.clearRect(-AROUND, -AROUND, width + 2 * AROUND, height + 2 * AROUND);

      const time = at / 1_000;
      // Also when it flows back, it is a wave.
      const lively = does === "now" ? 1 : does === "rest" ? 0.6 : 0;
      const wave = (y: number): number => edge + lively * (3.4 * Math.sin(y * 0.14 + time * 13) + 1.6 * Math.sin(y * 0.27 - time * 9));
      if (filled > 0) {
        context.save();
        context.beginPath();
        context.roundRect(0, 0, width, height, height / 2);
        context.clip();
        context.beginPath();
        context.moveTo(0, 0);
        for (let y = 0; y <= height; y += 1) context.lineTo(wave(y), y);
        context.lineTo(0, height);
        context.closePath();
        const body = context.createLinearGradient(Math.min(0, edge - width), 0, edge, 0);
        body.addColorStop(0, "#F2B33D");
        body.addColorStop(0.72, "#FFD166");
        body.addColorStop(1, lively ? "#FFE7AE" : "#FFDE8C");
        context.fillStyle = body;
        context.fill();
        context.clip();
        // Streaks of light run through what is filled, towards its edge.
        context.globalCompositeOperation = "lighter";
        for (let i = 0; i < 7; i += 1) {
          const [y, long] = [((i * 0.618 + 0.13) % 1) * height, 26 + ((i * 37) % 30)];
          const x = ((time * (150 + ((i * 53) % 90)) + i * 71) % (width + long)) - long;
          const streak = context.createLinearGradient(x, 0, x + long, 0);
          streak.addColorStop(0, "rgba(255,255,255,0)");
          streak.addColorStop(1, "rgba(255,255,255,0.2)");
          context.fillStyle = streak;
          context.fillRect(x, y, long, 1.5);
        }
        context.restore();

        // The edge glows ahead of itself, but one has to be able to read the words there.
        if (lively) {
          context.save();
          context.beginPath();
          context.roundRect(0, 0, width, height, height / 2);
          context.clip();
          context.globalCompositeOperation = "lighter";
          const ahead = context.createLinearGradient(edge, 0, edge + 46, 0);
          ahead.addColorStop(0, rgba(AMBER, 0.26 * lively));
          ahead.addColorStop(1, rgba(AMBER, 0));
          context.fillStyle = ahead;
          context.fillRect(edge, 0, 46, height);
          // The crest of the wave
          context.beginPath();
          for (let y = 0; y <= height; y += 1) context.lineTo(wave(y), y);
          for (const [wide, strong] of [[9, 0.25], [4, 0.45], [1.6, 0.9]] as const) {
            context.lineWidth = wide;
            context.strokeStyle = rgba(hot(AMBER, 0.75), strong * lively);
            context.stroke();
          }
          context.restore();
        }
      }

      context.globalCompositeOperation = "lighter";
      if (filled > 0 || flash > 0) shine(context, { left: -AROUND, top: -AROUND, width: width + 2 * AROUND, height: height + 2 * AROUND }, pieces, AMBER, () => Math.min(1, 0.35 * Math.min(1, filled * 6) + 0.4 * filled + 0.5 * flash));
      if (does === "now") {
        owed += SPARKS_A_SECOND * passed * (0.4 + filled);
        for (; owed >= 1; owed -= 1) {
          const y = height * (0.1 + 0.8 * Math.random());
          sparks.push({ x: wave(y), y, dx: 40 + 150 * Math.random(), dy: (Math.random() - 0.5) * 150, age: 0, life: 0.2 + 0.4 * Math.random(), size: 0.7 + 1.3 * Math.random() });
        }
      }
      sparks = sparks.filter((one) => one.age < one.life);
      context.lineCap = "round";
      for (const one of sparks) {
        one.age += passed;
        one.x += one.dx * passed;
        one.y += one.dy * passed;
        one.dx *= 1 - 1.6 * passed;
        const left = Math.max(0, 1 - one.age / one.life);
        context.strokeStyle = rgba(hot(AMBER, 0.5 * left), left);
        context.lineWidth = one.size * (0.5 + 0.5 * left);
        context.beginPath();
        context.moveTo(one.x - one.dx * 0.03, one.y - one.dy * 0.03);
        context.lineTo(one.x, one.y);
        context.stroke();
      }
      // It is allowed: two rings leave the button.
      if (flash > 0) {
        for (const late of [0, 0.22]) {
          const gone = (1 - flash - late) / (1 - late);
          if (gone <= 0) continue;
          const wider = AROUND * (1 - (1 - gone) ** 2) * 0.9;
          context.strokeStyle = rgba(hot(AMBER, 0.3), 0.8 * (1 - gone));
          context.lineWidth = 2.5 * (1 - gone) + 0.5;
          context.beginPath();
          context.roundRect(-wider, -wider, width + 2 * wider, height + 2 * wider, height / 2 + wider);
          context.stroke();
        }
        // Not added to what is there: amber would turn green on its way to white.
        context.globalCompositeOperation = "source-over";
        context.fillStyle = `rgba(255,250,235,${(0.9 * flash ** 1.5).toFixed(3)})`;
        context.beginPath();
        context.roundRect(0, 0, width, height, height / 2);
        context.fill();
      }
      context.globalCompositeOperation = "source-over";

      frame = 0;
      // At rest nothing is drawn.
      if (does !== "rest" || filled > 0 || flash > 0 || sparks.length) next();
      else context.clearRect(-AROUND, -AROUND, width + 2 * AROUND, height + 2 * AROUND);
    };
    const next = (): void => { if (!frame) frame = requestAnimationFrame(draw); };
    wake.current = () => { if (!frame) last = performance.now(); next(); };
    return () => {
      cancelAnimationFrame(frame);
      held.charge = held.flash = 0;
      wake.current = () => undefined;
      element.width = 0;
      for (const name of ["--filled", "--reached"]) button.style.removeProperty(name);
    };
  }, [calm]);

  useEffect(() => { if (phase !== "rest") wake.current(); }, [phase]);
  return <canvas ref={canvas} class="charge" aria-hidden="true" />;
};
