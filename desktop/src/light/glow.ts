import type { Mode } from "../orb/geometry.ts";

/** How bright the edge is in each place, from 0 to 1 (and a little more where a light meets another one). */
export interface Moment {
  /** Seconds. */
  time: number;
  /** Seconds since the bar or the card has opened. */
  open: number;
  /** The bar unfolds with the light at its end, so the light is there all the time. Around the card it runs (`opening`). */
  unfolds: boolean;
  /** The bar folds into its orb again, and the light at its end comes back: from 0 to 1. */
  folds: number;
  /** At rest, the light goes out after a while: how much of it is left, from 1 to 0. */
  awake: number;
  /** How much of each state can be seen. One goes over into the next. */
  share: Record<Mode, number>;
  /** How loud it was so many seconds ago, from 0 to 1. */
  heard: (ago: number) => number;
  /** It listens, and nobody says anything: from 0 to 1. */
  still: number;
  /** How far a button is held, from 0 to 1. The light climbs with it. */
  charge: number;
  /** What is left of the flash after that, from 1 to 0. */
  flash: number;
}

/** So long the bar takes to unfold (`unfolds` in the style), and the light to get around the card. */
const OPENS_S = 0.4;
/** It begins quickly and ends slowly: how far it is at a part of that time, both from 0 to 1. The style does the same sum (`--folded`). */
export const opening = (part: number): number => 1 - (1 - Math.min(1, Math.max(0, part))) ** 3;
/** And so quickly it goes out there. */
const FADES_S = 0.16;
/** So long a sound takes from the orb to the other end of the bar. */
const TRAVELS_S = 0.6;
const REST_LAP_S = 7;
const WORK_LAP_S = 1.7;
/** While nobody speaks yet, a faint light runs to the orb once in this time, so that one sees that it listens. */
const CALL_S = 1.5;

/** A light with a tail. `behind` is how far its head is ahead of this place, as a part of the whole line, and `nose` how soft its front is. */
const comet = (behind: number, tail: number, nose = 0.004): number => Math.max(Math.exp(-(((1 - behind) / nose) ** 2)), Math.exp(-behind / tail));
const turn = (x: number): number => x - Math.floor(x);

/** `place` is on the line of `outline`, and `home` is where the orb is: everything begins there and goes both ways. */
export const brightness = (place: number, home: number, { time, open, unfolds, folds, awake, share, heard, still, charge, flash }: Moment): number => {
  const from = turn(place - home);
  /** How far away from the orb, from 0 to 1. */
  const away = 2 * Math.min(from, 1 - from);
  // When it opens, a light leaves the orb in both directions, and the two meet at the other end.
  const front = unfolds ? 1 : opening(open / OPENS_S);
  const opens = 1.15 * Math.exp(-(((away - front) / (unfolds ? 0.16 : 0.07)) ** 2)) * Math.max(folds, Math.exp(-Math.max(0, open - OPENS_S) / FADES_S));
  const lit = Math.min(1, Math.max(0, (front * 1.15 - away) * 7));
  // At rest it has a soft front too, so that it drifts like a reflection and does not creep like a bar that loads.
  const rests = 0.16 + 0.55 * awake * comet(turn(time / REST_LAP_S - from), 0.09, 0.03);
  const works = 0.14 + 0.95 * comet(turn(time / WORK_LAP_S - from), 0.1) + 0.95 * comet(turn(time / WORK_LAP_S + 0.5 - from), 0.1);
  // What the user says runs towards the orb, and what the assistant says comes out of it, like the marks around the large orb (15.6).
  const listens = 0.2 + 0.4 * still * comet(turn(time / CALL_S - (1 - away)), 0.24, 0.07) + 0.95 * heard((1 - away) * TRAVELS_S) ** 0.8;
  const speaks = 0.2 + 0.95 * heard(away * TRAVELS_S) ** 0.8;
  const state = share.idle * rests + share.working * works + share.listening * listens + share.speaking * speaks;
  const climbs = charge > 0 ? Math.min(1, Math.max(0, (charge - away) * 12)) * (0.55 + 0.35 * charge) + 0.5 * Math.exp(-(((away - charge) / 0.05) ** 2)) : 0;
  return Math.min(1.25, lit * state + opens + climbs + flash);
};
