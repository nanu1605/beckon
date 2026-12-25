import { resample, toBytes, toSamples } from "../../audio/pcm.ts";
import { OUTPUT_FORMAT } from "../../contract.ts";
import { ChainError } from "./openrouter.ts";

/** Longer than the reach of the filter in `resample`, so that the seams between pieces are exact. */
const REACH = 100;

/**
 * Turns the pieces of a speech reply into 24 kHz samples as they arrive. Call it with null at the
 * end. The sample rate is in the reply's header; both voice models here are made for 24 kHz, but
 * OpenRouter does not promise it.
 */
export function soundReader(contentType: string | null): (bytes: Uint8Array | null) => Uint8Array {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const setting = (name: string, usual: number): number => Number(new RegExp(`${name}=(\\d+)`).exec(contentType ?? "")?.[1] ?? usual);
  const to = OUTPUT_FORMAT.sampleRate;
  const from = setting("rate", to);
  if (type !== "audio/pcm" || setting("channels", 1) !== 1 || from < 8000) {
    throw new ChainError("protocol", type || "no_type", "The voice model sent a kind of sound the lab cannot play. Choose another voice.");
  }

  // A piece can end in the middle of a sample. The spare byte belongs to the next piece.
  let spare = new Uint8Array(0);
  const whole = (bytes: Uint8Array): Uint8Array => {
    const all = new Uint8Array(spare.length + bytes.length);
    all.set(spare);
    all.set(bytes, spare.length);
    const even = all.length - (all.length % 2);
    spare = all.slice(even);
    return all.slice(0, even);
  };
  if (from === to) return (bytes) => (bytes ? whole(bytes) : new Uint8Array(0));

  // Converting whole sentences would be simpler, but would hold back the first sound and spoil the
  // very thing the lab measures. So it is done in blocks, each with some sound on either side.
  let gcd = from;
  for (let b = to; b > 0; ) [gcd, b] = [b, gcd % b];
  const step = from / gcd;
  const side = step * Math.ceil(REACH / step);
  let waiting = new Int16Array(side);
  return (bytes) => {
    const more = bytes ? toSamples(whole(bytes)) : new Int16Array(side);
    const all = new Int16Array(waiting.length + more.length);
    all.set(waiting);
    all.set(more, waiting.length);
    let ready = all.length - 2 * side;
    if (bytes) ready -= ready % step;
    if (ready <= 0) {
      waiting = all;
      return new Uint8Array(0);
    }
    waiting = all.slice(ready);
    const out = resample(all.subarray(0, ready + 2 * side), from, to);
    return toBytes(out.slice((side * to) / from, Math.round(((side + ready) * to) / from)));
  };
}
