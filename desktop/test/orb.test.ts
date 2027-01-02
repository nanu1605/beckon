import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { type Mode, mix, orbAt, type Shape, spread } from "../src/orb/geometry.ts";

/** The drawing code of the design file itself, so that the orb is compared with the original and not with a copy. */
interface Design { ticks: { d: string; o: string; w: number }[]; arcs: { d: string; o: number; w: number }[]; ringD: string; ringW: number; bars: Record<"x" | "y" | "w" | "h" | "r", string>[]; halo: string }
const source = /<script type="text\/x-dc"[^>]*>([\s\S]*?)<\/script>/.exec(readFileSync(new URL("../../docs/design/source/Orb.dc.html", import.meta.url), "utf8"))![1]!;
const design = (mode: string, shape: string, detail: string, t: number): Design =>
  runInNewContext(`${source}; const orb = new Component(); orb.props = props; orb.state = { t }; orb.renderVals()`, {
    DCLogic: class {}, props: { mode, shape, detail, accent: "#2FE0A0" }, t, Math, Date,
  }) as Design;

/** The made-up loudness of the design file. The product uses the real one. */
const loudness = (mode: Mode, t: number): number => {
  const wave = (x: number) => Math.max(0, Math.sin(x * 8.3)) * (0.55 + 0.45 * Math.sin(x * 2.1 + 1));
  return mode === "speaking" ? wave(t * 1.1 + 2) : mode === "listening" ? wave(t) * 0.95 : 0;
};
const MODES: [Mode, string][] = [["idle", "idle"], ["listening", "listen"], ["working", "work"], ["speaking", "speak"]];
const SHAPES: [Shape, string][] = [["ticks", "tick"], ["petals", "petal"]];
const point = (radius: number, angle: number): string => `${(220 + Math.cos(angle) * radius).toFixed(1)} ${(220 + Math.sin(angle) * radius).toFixed(1)}`;

test("the orb is the one of the design, in every state and at every moment", () => {
  for (const [mode, modeName] of MODES) for (const [shape, shapeName] of SHAPES) for (const mini of [false, true]) for (const time of [0, 0.37, 1.3, 7.77, 123.456]) {
    const orb = orbAt({ mode, shape, mini, time, level: loudness(mode, time), microphone: mode === "listening" });
    const wanted = design(modeName, shapeName, mini ? "mini" : "full", time);
    const where = `${mode} ${shape} ${mini ? "mini" : "full"} ${time}`;
    assert.deepEqual(orb.marks.map(({ angle, from, to, twist, opacity, width }) => ({
      d: twist ? `M${point(from, angle)} Q${point(from + (to - from) * 0.7, angle)} ${point(to, angle + twist)}` : `M${point(from, angle)} L${point(to, angle)}`, o: opacity.toFixed(2), w: width,
    })), [...wanted.ticks].map((tick) => ({ ...tick })), where);
    // The design has nothing on the small orb that says that the microphone is open while nobody speaks. The product has a ring (17.7).
    if (mini && mode === "listening") assert.deepEqual(orb.arcs.map(({ radius, length }) => [radius, length]), [[192, Math.PI * 2]]);
    else assert.deepEqual(orb.arcs.filter((arc) => arc.opacity > 0).map(({ radius, from, length, opacity, width }) => ({ d: `M${point(radius, from)} A${radius} ${radius} 0 ${length > Math.PI ? 1 : 0} 1 ${point(radius, from + length)}`, o: opacity, w: width })), [...wanted.arcs].map((arc) => ({ ...arc })), where);
    assert.equal(`M${point(orb.ring.radius, orb.ring.from)} A${orb.ring.radius.toFixed(1)} ${orb.ring.radius.toFixed(1)} 0 1 1 ${point(orb.ring.radius, orb.ring.from + orb.ring.length)}`, wanted.ringD, where);
    assert.equal(orb.ring.width, wanted.ringW);
    assert.deepEqual(orb.bars.map(({ x, y, width, height }) => ({ x: x.toFixed(1), y: y.toFixed(1), w: width.toFixed(1), h: height.toFixed(1), r: (width / 2).toFixed(1) })), [...wanted.bars].map((bar) => ({ ...bar })), where);
    const alpha = (value: number) => Math.round(value * 255).toString(16).padStart(2, "0");
    assert.equal(`radial-gradient(closest-side, #2FE0A0${alpha(orb.halo.centre)} 0%, #2FE0A0${alpha(orb.halo.middle)} 48%, #2FE0A000 78%)`, wanted.halo, where);
  }
});

test("one state glides into the next without a jump", () => {
  const moment = { shape: "ticks", mini: false, time: 3, level: 0.6 } as const;
  const [a, b] = [orbAt({ ...moment, mode: "idle" }), orbAt({ ...moment, mode: "listening" })];
  assert.deepEqual(mix(a, b, 0), a);
  const end = mix(a, b, 1);
  assert.ok(Math.abs(end.marks[7]!.to - b.marks[7]!.to) < 1e-9 && Math.abs(end.bars[1]!.height - b.bars[1]!.height) < 1e-9);
  const middle = mix(a, b, 0.5);
  assert.ok(middle.marks[0]!.from > a.marks[0]!.from && middle.marks[0]!.from < b.marks[0]!.from);
});

test("the small orb shows in every state whether the microphone is open", () => {
  for (const mode of ["listening", "working", "speaking"] as const) for (const level of [0, 0.8]) {
    const seen = (microphone: boolean): number => orbAt({ mode, shape: "ticks", mini: true, time: 1, level, microphone }).arcs[0]!.opacity;
    assert.equal(seen(false), 0, mode);
    assert.ok(seen(true) >= 0.45, mode);
    if (mode !== "listening") assert.equal(seen(true), 0.45, "it does not move with the assistant's voice");
  }
});

test("ticks become petals and petals ticks: every mark has a near one to go to, and at the end nothing is there twice", () => {
  const moment = { mode: "idle", mini: false, time: 3, level: 0 } as const;
  const [ticks, petals] = [orbAt({ ...moment, shape: "ticks" }), orbAt({ ...moment, shape: "petals" })];
  const spreadOut = spread(petals);
  assert.equal(spread(ticks), ticks);
  assert.equal(spreadOut.marks.length, 72);
  assert.deepEqual(spreadOut.marks.filter(({ opacity }) => opacity > 0), petals.marks, "what one sees are the petals of the design");
  const step = (Math.PI * 2) / 54;
  for (const [i, mark] of ticks.marks.entries()) assert.ok(Math.abs(mark.angle - spreadOut.marks[i]!.angle) <= step / 2 + 1e-9, `mark ${i}`);
  // Half way, a mark is half as curved, and none is further away than it ever was.
  const half = mix(ticks, spreadOut, 0.5);
  assert.ok(half.marks.every(({ twist }) => Math.abs(twist - 0.07) < 1e-9));
  const mini = orbAt({ ...moment, mini: true, shape: "petals" });
  assert.equal(spread(mini), mini, "the small orb has no marks");
});
