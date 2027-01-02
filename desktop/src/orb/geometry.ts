/**
 * The shape of the orb at one moment, on a drawing of 440 × 440 (spec 15.6 and Appendix F). It holds only numbers, so that
 * one state can glide into the next, and so that a test can compare it with the design.
 */
export type Mode = "idle" | "listening" | "working" | "speaking";
export type Shape = "ticks" | "petals";

export interface Mark { angle: number; from: number; to: number; twist: number; opacity: number; width: number }
export interface Arc { radius: number; from: number; length: number; opacity: number; width: number }
export interface Bar { x: number; y: number; width: number; height: number }

export interface Orb {
  marks: Mark[];
  arcs: Arc[];
  ring: { radius: number; width: number; from: number; length: number };
  bars: Bar[];
  halo: { centre: number; middle: number };
}

export interface Moment {
  mode: Mode;
  shape: Shape;
  /** The floating orb and the one in the quick bar have no marks and thicker lines. */
  mini: boolean;
  /** Seconds since the orb began to move. */
  time: number;
  /** How loud it is, from 0 to 1. Only used while listening and speaking. */
  level: number;
  /** The microphone is open. Only the small orb shows it. */
  microphone?: boolean;
}

const CENTRE = 220;
const TURN = Math.PI * 2;

export const orbAt = ({ mode, shape, mini, time: t, level, microphone = false }: Moment): Orb => {
  const petals = shape === "petals";
  const inward = mode === "listening";
  const amp = mode === "listening" || mode === "speaking" ? level : 0;

  const count = mini ? 0 : petals ? 54 : 72;
  const marks = Array.from({ length: count }, (_, i): Mark => {
    const mirrored = i < count / 2 ? i : count - 1 - i;
    const strength = mode === "idle" ? 0.1 + 0.08 * Math.sin(t * 0.9 + mirrored * 0.35)
      : mode === "working" ? 0.08
      : petals ? amp * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(mirrored * 0.55 - t * 6)))
      : amp * (0.3 + 0.7 * (0.5 + 0.5 * Math.sin(mirrored * 0.9 + t * 11) * Math.sin(mirrored * 0.37 - t * 7)));
    const major = i % 6 === 0;
    const length = (major ? 10 : 6) + strength * (inward ? 16 : 26);
    const from = inward ? 200 : 176;
    return {
      angle: (i / count) * TURN - Math.PI / 2, from, to: inward ? from - length : from + length, twist: petals ? (inward ? -0.14 : 0.14) : 0,
      opacity: Math.min(1, 0.32 + strength * 0.9 + (major ? 0.18 : 0)), width: petals || major ? 3 : 2,
    };
  });

  // The arcs are always there, but only seen while working, so that they can fade in and out.
  const seen = mode === "working" ? 1 : 0;
  // The small orb has no marks, so by the design it would look the same at rest and while it listens. A ring in the colour of the
  // character says that the microphone is open (17.7), also while the assistant speaks. It grows clearer with the user's voice.
  const voice = mode === "listening" ? amp : 0;
  const arcs: Arc[] = mini ? [{ radius: 192, from: 0, length: TURN, opacity: microphone ? 0.45 + 0.55 * voice : 0, width: 12 + 8 * voice }] : [
    { radius: 148, from: t * 1.8, length: 1.6, opacity: 0.95 * seen, width: 4 },
    { radius: 148, from: t * 1.8 + 3.4, length: 0.7, opacity: 0.6 * seen, width: 4 },
    { radius: 161, from: 2 - t * 1.2, length: 2.4, opacity: 0.5 * seen, width: 2.5 },
  ];

  const breath = mode === "idle" ? 1 + 0.02 * Math.sin(t * 1.3) : mode === "speaking" ? 1 + amp * 0.04 : mode === "listening" ? 0.98 + amp * 0.02 : 1;
  const k = mini ? 1.25 : 1;
  const width = 26 * k;
  const gap = 20 * k;
  const resting = mode === "speaking" ? [84, 150, 98] : mode === "listening" ? [60, 110, 70] : [56, 104, 64];
  const bars = resting.map((base, i): Bar => {
    const factor = mode === "idle" ? 1 + 0.1 * Math.sin(t * 1.6 + i * 0.8)
      : mode === "speaking" ? 0.4 + 0.6 * amp * (0.7 + 0.3 * Math.sin(t * 9 + i * 1.7))
      : mode === "listening" ? 0.75 + 0.35 * amp
      : 0.45 + 0.55 * Math.max(0, Math.sin(t * 4 - i * 0.9));
    const height = Math.max(width, base * k * factor);
    return { x: CENTRE - (3 * width + 2 * gap) / 2 + i * (width + gap), y: CENTRE - height / 2 + (i === 1 ? 6 : 0), width, height };
  });

  return {
    marks, arcs, bars,
    ring: { radius: (mini ? 150 : 120) * breath, width: mini ? 28 : 20, from: (247 / 360) * TURN, length: (316 / 360) * TURN },
    halo: { centre: 0.16 + amp * 0.12, middle: 0.07 },
  };
};

const between = (a: number, b: number, k: number): number => a + (b - a) * k;

const blend = <T extends object>(a: T, b: T, k: number): T => Object.fromEntries(Object.keys(a).map((key) => [key, between(a[key as keyof T] as number, b[key as keyof T] as number, k)])) as T;

/** So many places for a mark there are around the large orb: as many as it has ticks. */
const PLACES = 72;
/**
 * The same orb with as many marks as there are places, so that ticks can become petals and petals ticks (15.6). Four ticks make three petals:
 * two of them lie on the same one, and only one of these two can be seen.
 */
export const spread = (orb: Orb): Orb => {
  const count = orb.marks.length;
  if (count === 0 || count === PLACES) return orb;
  const places = Array.from({ length: PLACES }, (_, i) => Math.round((i * count) / PLACES) % count);
  return { ...orb, marks: places.map((place, i) => ({ ...orb.marks[place]!, ...(place === places[i - 1] ? { opacity: 0 } : {}) })) };
};

/** The orb on its way from one state to the next, or from one character to the other: 0 is the first, 1 the second. Both need the same number of marks. */
export const mix = (a: Orb, b: Orb, k: number): Orb => ({
  marks: a.marks.map((mark, i) => blend(mark, b.marks[i]!, k)),
  arcs: a.arcs.map((arc, i) => blend(arc, b.arcs[i]!, k)),
  bars: a.bars.map((bar, i) => blend(bar, b.bars[i]!, k)),
  ring: blend(a.ring, b.ring, k),
  halo: blend(a.halo, b.halo, k),
});
