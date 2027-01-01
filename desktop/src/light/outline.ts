/**
 * The edge of the bar or of the card as one line, along which light runs. It begins in the middle of the left side and goes clockwise.
 * A canvas can change a colour only along a straight line, so the edge comes in four pieces, one for each side, torn in the middle of the
 * corners. Each place on a piece has a place on the whole line, from 0 to 1.
 */
export interface Stop {
  /** Where it is on its piece, from 0 to 1, along the side. */
  at: number;
  /** Where it is on the whole line, from 0 to 1. */
  place: number;
}
export interface Piece {
  /** The straight line from one end of the piece to the other, along which its colour changes. */
  from: { x: number; y: number };
  to: { x: number; y: number };
  stops: Stop[];
  draw(context: CanvasRenderingContext2D): void;
}

/** A colour about every so many pixels. In between, the canvas mixes them. */
const STEP = 12;
const HALF = Math.PI / 4;

export const outline = (left: number, top: number, width: number, height: number, rounded: number): Piece[] => {
  const r = Math.max(0, Math.min(rounded, width / 2, height / 2));
  const [wide, high, arc] = [width - 2 * r, height - 2 * r, (r * Math.PI) / 2];
  const whole = 2 * wide + 2 * high + 4 * arc;
  const [right, bottom] = [left + width, top + height];
  /** Each side goes clockwise: where its first corner has its centre, in which direction it looks, how long it is, and how far along the line that corner begins. */
  const sides = [
    { x: left + r, y: top + r, facing: -Math.PI / 2, long: wide, begins: high / 2 },
    { x: right - r, y: top + r, facing: 0, long: high, begins: high / 2 + arc + wide },
    { x: right - r, y: bottom - r, facing: Math.PI / 2, long: wide, begins: high / 2 + 2 * arc + wide + high },
    { x: left + r, y: bottom - r, facing: Math.PI, long: high, begins: high / 2 + 3 * arc + 2 * wide + high },
  ];
  return sides.map(({ x, y, facing, long, begins }) => {
    // Along the side, seen from its first corner.
    const along = { x: Math.cos(facing + Math.PI / 2), y: Math.sin(facing + Math.PI / 2) };
    const reach = r * Math.sin(HALF);
    const end = { x: x + along.x * long, y: y + along.y * long };
    const length = long + 2 * reach;
    const stops: Stop[] = [];
    const put = (away: number, distance: number): void => { stops.push({ at: length ? (away + reach) / length : 0, place: (((begins + distance) / whole) % 1 + 1) % 1 }); };
    const turns = Math.max(2, Math.ceil((r * HALF) / STEP));
    for (let i = 0; i < turns; i += 1) { const angle = HALF * (1 - i / turns); put(-r * Math.sin(angle), arc - r * angle); }
    const steps = Math.ceil(long / STEP);
    for (let i = 0; i <= steps; i += 1) { const gone = steps ? (long * i) / steps : 0; put(gone, arc + gone); }
    for (let i = 1; i <= turns; i += 1) { const angle = (HALF * i) / turns; put(long + r * Math.sin(angle), arc + long + r * angle); }
    return {
      from: { x: x - along.x * reach, y: y - along.y * reach },
      to: { x: end.x + along.x * reach, y: end.y + along.y * reach },
      stops,
      draw(context) {
        context.beginPath();
        context.arc(x, y, r, facing - HALF, facing);
        context.arc(end.x, end.y, r, facing, facing + HALF);
      },
    };
  });
};
