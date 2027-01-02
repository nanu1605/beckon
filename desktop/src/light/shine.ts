import type { Piece } from "./outline.ts";

export type Colour = readonly [number, number, number];
/** From the colours of the design (15.2). */
export const colourOf = (hex: string): Colour => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Colour;
const rgba = ([r, g, b]: Colour, alpha: number): string => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.min(1, alpha).toFixed(3)})`;
/** The middle of a bright light is nearly white. */
export const hot = ([r, g, b]: Colour, k: number): Colour => [r, g, b].map((part) => Math.round(part + (255 - part) * k)) as unknown as Colour;

/** So far the light reaches on both sides of the line. The windows have that much room around what they show (`place::EDGE`). */
export const REACH = 16;
/** The room around the bubble and the chip, for their soft shadow (`place::SOFT`). */
export const SOFT = 8;
/** A soft light is several lines on top of each other, each wider and weaker than the last one: half its width, and how much it adds. */
const LAYERS = ((): { half: number; adds: number }[] => {
  const halves = Array.from({ length: 11 }, (_, i) => 1.5 + i * 1.4);
  const left = (away: number): number => 0.52 * (Math.exp(-away / 5.5) - Math.exp(-REACH / 5.5));
  return halves.map((half, i) => ({ half, adds: left(half - 0.7) - (i === halves.length - 1 ? 0 : left(half + 0.7)) }));
})();
const LINE = 1.5;
/** So many dots for each pixel of the design are enough for the soft part. Made larger, its steps melt into each other. */
const COARSE = 0.5;

/** The part of the drawing that the canvas shows. */
export interface View { left: number; top: number; width: number; height: number }

/** Makes what draws the light on an edge. `bright` says how bright a place is. */
export const shiner = (): ((context: CanvasRenderingContext2D, view: View, pieces: Piece[], colour: Colour, bright: (place: number) => number) => void) => {
  const soft = document.createElement("canvas").getContext("2d");
  return (context, { left, top, width, height }, pieces, colour, bright) => {
    if (!pieces.length) return;
    const lines = pieces.map((piece) => {
      const all = piece.stops.map(({ at, place }) => ({ at: Math.min(1, Math.max(0, at)), b: bright(place) }));
      return { piece, ramp(on: CanvasRenderingContext2D, paint: Colour, strength: (b: number) => number): CanvasGradient {
        const gradient = on.createLinearGradient(piece.from.x, piece.from.y, piece.to.x, piece.to.y);
        for (const { at, b } of all) gradient.addColorStop(at, rgba(paint, strength(b)));
        return gradient;
      } };
    });
    context.save();
    // Light adds up. So no seam can be seen where two pieces meet.
    context.globalCompositeOperation = "lighter";
    if (soft) {
      const [wide, high] = [Math.ceil(width * COARSE), Math.ceil(height * COARSE)];
      if (soft.canvas.width !== wide || soft.canvas.height !== high) [soft.canvas.width, soft.canvas.height] = [wide, high];
      soft.setTransform(1, 0, 0, 1, 0, 0);
      soft.clearRect(0, 0, wide, high);
      soft.setTransform(COARSE, 0, 0, COARSE, -left * COARSE, -top * COARSE);
      soft.globalCompositeOperation = "lighter";
      for (const { piece, ramp } of lines) {
        piece.draw(soft);
        // One colour for all widths: how much each of them adds is a matter of the canvas.
        soft.strokeStyle = ramp(soft, colour, (b) => Math.min(1, b * b * 0.8));
        for (const { half, adds } of LAYERS) {
          soft.globalAlpha = Math.min(1, adds / 0.8);
          soft.lineWidth = half * 2;
          soft.stroke();
        }
      }
      soft.globalAlpha = 1;
      context.imageSmoothingQuality = "high";
      context.drawImage(soft.canvas, left, top, wide / COARSE, high / COARSE);
    }
    const white = hot(colour, 0.55);
    for (const { piece, ramp } of lines) {
      piece.draw(context);
      context.lineWidth = LINE;
      context.strokeStyle = ramp(context, colour, (b) => b * 0.8);
      context.stroke();
      context.strokeStyle = ramp(context, white, (b) => Math.max(0, b - 0.45) * 1.3);
      context.stroke();
    }
    context.restore();
  };
};
