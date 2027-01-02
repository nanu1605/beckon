import type { Orb } from "./geometry.ts";

const SIZE = 440;
const CENTRE = SIZE / 2;
export const IVORY = "#F4F1E8";

const withAlpha = (hex: string, alpha: number): string => `${hex}${Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, "0")}`;

const MUTED = "#B9C6BC";
const AMBER = "#FFD166";

/** How far the ring and the bars lean towards the mouse, on the drawing. The bars lie in front of the ring, so they lean further. */
export interface Lean { x: number; y: number }
const UPRIGHT: Lean = { x: 0, y: 0 };
const RING_LEANS = 0.55;

/** Draws the orb over the whole canvas. With a muted microphone, its bars are grey and crossed out. */
export const paint = (canvas: HTMLCanvasElement, orb: Orb, accent: string, muted = false, lean = UPRIGHT): void => {
  const context = canvas.getContext("2d");
  if (!context) return;
  const size = canvas.width;
  context.setTransform(size / SIZE, 0, 0, size / SIZE, 0, 0);
  context.clearRect(0, 0, SIZE, SIZE);
  context.lineCap = "round";

  const halo = context.createRadialGradient(CENTRE, CENTRE, 0, CENTRE, CENTRE, CENTRE);
  halo.addColorStop(0, withAlpha(accent, orb.halo.centre));
  halo.addColorStop(0.48, withAlpha(accent, orb.halo.middle));
  halo.addColorStop(0.78, withAlpha(accent, 0));
  context.fillStyle = halo;
  context.beginPath();
  context.arc(CENTRE, CENTRE, CENTRE, 0, Math.PI * 2);
  context.fill();

  context.strokeStyle = accent;
  for (const { angle, from, to, twist, opacity, width } of orb.marks) {
    if (opacity <= 0) continue;
    context.globalAlpha = opacity;
    context.lineWidth = width;
    context.beginPath();
    context.moveTo(CENTRE + Math.cos(angle) * from, CENTRE + Math.sin(angle) * from);
    const end = angle + twist;
    if (twist) {
      const middle = from + (to - from) * 0.7;
      context.quadraticCurveTo(CENTRE + Math.cos(angle) * middle, CENTRE + Math.sin(angle) * middle, CENTRE + Math.cos(end) * to, CENTRE + Math.sin(end) * to);
    } else {
      context.lineTo(CENTRE + Math.cos(end) * to, CENTRE + Math.sin(end) * to);
    }
    context.stroke();
  }
  for (const { radius, from, length, opacity, width } of orb.arcs) {
    if (opacity <= 0) continue;
    context.globalAlpha = opacity;
    context.lineWidth = width;
    context.beginPath();
    context.arc(CENTRE, CENTRE, radius, from, from + length);
    context.stroke();
  }
  context.globalAlpha = 1;

  const [ringX, ringY] = [CENTRE + lean.x * RING_LEANS, CENTRE + lean.y * RING_LEANS];
  context.strokeStyle = IVORY;
  context.lineWidth = orb.ring.width;
  context.beginPath();
  context.arc(ringX, ringY, orb.ring.radius, orb.ring.from, orb.ring.from + orb.ring.length);
  context.stroke();

  context.fillStyle = muted ? MUTED : accent;
  for (const { x, y, width, height } of orb.bars) {
    context.beginPath();
    context.roundRect(x + lean.x, y + lean.y, width, height, width / 2);
    context.fill();
  }
  if (!muted) return;
  const reach = orb.ring.radius * 0.56;
  context.strokeStyle = AMBER;
  context.lineWidth = orb.ring.width * 0.8;
  context.beginPath();
  context.moveTo(ringX - reach, ringY - reach);
  context.lineTo(ringX + reach, ringY + reach);
  context.stroke();
};
