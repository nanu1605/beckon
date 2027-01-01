// The light around the bar and the card, as numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { brightness, type Moment, opening } from "../src/light/glow.ts";
import { outline, type Piece } from "../src/light/outline.ts";

const BAR = outline(16.5, 16.5, 759, 75, 37.5);
const CARD = outline(16.5, 16.5, 399, 372, 19.5);
/** Where a piece begins and ends on the canvas. */
const ends = (piece: Piece): { x: number; y: number }[] => {
  const points: { x: number; y: number }[] = [];
  piece.draw({ beginPath() {}, arc(x: number, y: number, r: number, from: number, to: number) { points.push(...[from, to].map((angle) => ({ x: x + r * Math.cos(angle), y: y + r * Math.sin(angle) }))); } } as unknown as CanvasRenderingContext2D);
  return [points[0]!, points.at(-1)!];
};
const AT_REST: Moment = { time: 3, open: 10, unfolds: true, folds: 0, awake: 1, share: { idle: 1, listening: 0, working: 0, speaking: 0 }, heard: () => 0, still: 0, charge: 0, flash: 0 };

test("the edge is one line: each piece goes on where the last one ends, and its places go around once", () => {
  for (const pieces of [BAR, CARD]) {
    for (const [i, piece] of pieces.entries()) {
      const next = pieces[(i + 1) % 4]!;
      const [end, begin] = [ends(piece)[1]!, ends(next)[0]!];
      assert.ok(Math.hypot(end.x - begin.x, end.y - begin.y) < 1e-6, `the end of piece ${i}`);
      assert.ok(Math.abs(piece.stops.at(-1)!.place - next.stops[0]!.place) < 1e-6);
      assert.ok(Math.abs(piece.stops[0]!.at) < 1e-6 && Math.abs(piece.stops.at(-1)!.at - 1) < 1e-6);
      for (const [a, b] of piece.stops.slice(1).map((stop, j) => [piece.stops[j]!, stop] as const)) assert.ok(b.at > a.at, `in order, on piece ${i}`);
    }
    const steps = pieces.flatMap(({ stops }) => stops.slice(1).map((stop, j) => (stop.place - stops[j]!.place + 1) % 1));
    assert.ok(Math.abs(steps.reduce((a, b) => a + b) - 1) < 1e-6, "once around");
    assert.ok(Math.max(...steps) < 0.02, "and nowhere a large step");
  }
});

test("the line begins in the middle of the left side, where the orb is, and the other end of the bar is half of it away", () => {
  const places = BAR[3]!.stops.map(({ place }) => Math.min(place, 1 - place));
  assert.ok(Math.min(...places) < 0.005);
  assert.ok(BAR[1]!.stops.some(({ place }) => Math.abs(place - 0.5) < 0.005));
});

test("the light is never brighter than it may be, and a sound runs to the orb or away from it", () => {
  const all = Array.from({ length: 200 }, (_, i) => i / 200);
  const most = (moment: Partial<Moment>): number => Math.max(...all.map((place) => brightness(place, 0, { ...AT_REST, ...moment })));
  const where = (moment: Partial<Moment>): number => all.reduce((best, place) => (brightness(place, 0, { ...AT_REST, ...moment }) > brightness(best, 0, { ...AT_REST, ...moment }) ? place : best));
  for (const time of [0, 0.1, 0.5, 2, 7.1, 100]) for (const charge of [0, 0.5, 1]) assert.ok(most({ time, open: time, charge, flash: 1 }) <= 1.25);
  // A short sound that was 0.1 seconds ago, and the same one a little later.
  const sound = (ago: number) => (asked: number): number => (Math.abs(asked - ago) < 0.02 ? 1 : 0);
  const away = (place: number): number => 2 * Math.min(place, 1 - place);
  const speaking = { share: { idle: 0, listening: 0, working: 0, speaking: 1 } };
  const listening = { share: { idle: 0, listening: 1, working: 0, speaking: 0 } };
  assert.ok(away(where({ ...speaking, heard: sound(0.1) })) < away(where({ ...speaking, heard: sound(0.5) })), "what the assistant says leaves the orb");
  assert.ok(away(where({ ...listening, heard: sound(0.1) })) > away(where({ ...listening, heard: sound(0.5) })), "what the user says comes to it");
});

test("a light that sleeps is the same everywhere, and at any time, so nobody has to draw it again", () => {
  const all = Array.from({ length: 50 }, (_, i) => brightness(i / 50, 0, { ...AT_REST, awake: 0, time: i, open: 30 + i }));
  assert.ok(Math.max(...all) - Math.min(...all) < 1e-6);
});

test("while nobody speaks yet, a light runs to the orb, and it is fainter than a voice", () => {
  const all = Array.from({ length: 200 }, (_, i) => i / 200);
  const away = (place: number): number => 2 * Math.min(place, 1 - place);
  const silent = (time: number): Moment => ({ ...AT_REST, time, still: 1, share: { idle: 0, listening: 1, working: 0, speaking: 0 } });
  const head = (time: number): number => away(all.reduce((best, place) => (brightness(place, 0, silent(time)) > brightness(best, 0, silent(time)) ? place : best)));
  const way = [0.3, 0.6, 0.9, 1.2].map(head);
  assert.ok(way.every((at, i) => i === 0 || at < way[i - 1]!), `it comes closer: ${way.join(", ")}`);
  assert.ok(Math.max(...all.map((place) => brightness(place, 0, silent(0.7)))) < 0.65);
});

test("opening begins quickly, ends slowly, and stays open", () => {
  assert.deepEqual([opening(0), opening(1), opening(5), opening(-1)], [0, 1, 1, 0]);
  assert.ok(opening(0.5) > 0.8);
});
