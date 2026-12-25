/** Small helpers for 16-bit mono audio. They run in the browser and in Node. */

export function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(text, "base64"));
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Bytes to samples. Copies when the bytes do not start on an even address. */
export function toSamples(bytes: Uint8Array): Int16Array {
  const even = bytes.byteLength - (bytes.byteLength % 2);
  if (bytes.byteOffset % 2 === 0) return new Int16Array(bytes.buffer, bytes.byteOffset, even / 2);
  // Not `slice`: on a Node Buffer it copies nothing.
  return new Int16Array(new Uint8Array(bytes.subarray(0, even)).buffer);
}

export function toBytes(samples: Int16Array): Uint8Array {
  return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
}

export function floatToSamples(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const v = Math.max(-1, Math.min(1, input[i]!));
    out[i] = Math.round(v < 0 ? v * 0x8000 : v * 0x7fff);
  }
  return out;
}

export function samplesToFloat(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = input[i]! / 0x8000;
  return out;
}

export const secondsOf = (samples: number, rate: number): number => samples / rate;

/** Loudness of a block in decibels below full scale. Silence is -100. */
export function levelDb(samples: Int16Array, from = 0, to: number = samples.length): number {
  let sum = 0;
  const n = Math.max(1, to - from);
  for (let i = from; i < to; i++) sum += (samples[i]! / 0x8000) ** 2;
  const rms = Math.sqrt(sum / n);
  return rms < 1e-5 ? -100 : 20 * Math.log10(rms);
}

/**
 * Changes the sample rate with a windowed-sinc filter, so that nothing above the new limit folds
 * back into the speech. Meant for whole clips; the page resamples live audio in the browser.
 */
export function resample(input: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return input.slice();
  const ratio = to / from;
  const cut = Math.min(1, ratio) * 0.95;
  const half = Math.ceil(16 / cut);
  const out = new Int16Array(Math.round(input.length * ratio));
  for (let i = 0; i < out.length; i++) {
    const at = i / ratio;
    const first = Math.ceil(at - half);
    const last = Math.floor(at + half);
    let sum = 0;
    let weight = 0;
    for (let j = first; j <= last; j++) {
      const x = at - j;
      const sinc = x === 0 ? cut : Math.sin(Math.PI * x * cut) / (Math.PI * x);
      const w = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / half));
      weight += w;
      sum += w * (input[Math.max(0, Math.min(input.length - 1, j))] ?? 0);
    }
    out[i] = Math.max(-0x8000, Math.min(0x7fff, Math.round(sum / weight)));
  }
  return out;
}

/** A standard WAV file: 16-bit mono. */
export function encodeWav(samples: Int16Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i]!, true);
  return out;
}

export interface Wav {
  samples: Int16Array;
  rate: number;
}

/** Reads a 16-bit mono WAV file. Throws a plain message for anything else. */
export function decodeWav(bytes: Uint8Array): Wav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("This is not a WAV file.");
  let rate = 0;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (tag(at) === "fmt ") {
      const [format, channels, bits] = [view.getUint16(body, true), view.getUint16(body + 2, true), view.getUint16(body + 14, true)];
      if (format !== 1 || channels !== 1 || bits !== 16) throw new Error("The WAV file must be 16-bit mono PCM.");
      rate = view.getUint32(body + 4, true);
    } else if (tag(at) === "data") {
      if (rate === 0) throw new Error("The WAV file has no format block.");
      const end = Math.min(bytes.length, body + size);
      const samples = new Int16Array(Math.floor((end - body) / 2));
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(body + i * 2, true);
      return { samples, rate };
    }
    at = body + size + (size % 2);
  }
  throw new Error("The WAV file has no sound in it.");
}
