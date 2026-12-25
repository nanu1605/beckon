import { levelDb } from "../../src/audio/pcm.ts";
import { INPUT_FORMAT } from "../../src/contract.ts";
import type { Assets } from "../assets.ts";
import type { MicMessage } from "./mic-worklet.ts";

/** Hands over 20 ms at a time. `at` is when the last sample was taken, on performance.now(). */
export type OnFrame = (samples: Int16Array, at: number) => void;

export class Microphone {
  /** What Windows calls it, so that the owner can see whether it is the right one. */
  readonly name: string;
  /** Called when the microphone is unplugged or switched off in Windows. */
  onlost: (() => void) | null = null;
  #level = -100;
  readonly #track: MediaStreamTrack;
  readonly #context: AudioContext;

  private constructor(track: MediaStreamTrack, context: AudioContext) {
    this.#track = track;
    this.#context = context;
    this.name = track.label || "Microphone";
    track.onended = (): void => this.onlost?.();
  }

  /** Must be called from a click or a key press, or the browser keeps the sound switched off. */
  static async open(assets: Assets, onFrame: OnFrame): Promise<Microphone> {
    const stream = await listen();
    // The browser changes the rate to 16 kHz itself when the context asks for it.
    const context = new AudioContext({ sampleRate: INPUT_FORMAT.sampleRate });
    await context.audioWorklet.addModule(assets.worklet("mic-worklet.js"));
    const node = new AudioWorkletNode(context, "mic", { numberOfOutputs: 0 });
    try {
      context.createMediaStreamSource(stream).connect(node);
    } catch (error) {
      // Firefox cannot change the rate of a microphone.
      throw new Error("This browser cannot record in the way the lab needs. Open this page in Chrome or Edge.", { cause: error });
    }
    const mic = new Microphone(stream.getAudioTracks()[0]!, context);

    // A busy page gets a frame late, but the audio clock is never late. The smallest delay seen is
    // the true one. It creeps up a little so that it follows two clocks that drift apart.
    let delay = Infinity;
    node.port.onmessage = ({ data }: MessageEvent<MicMessage>): void => {
      const taken = data.time * 1000;
      delay = Math.min(delay + 0.002, performance.now() - taken);
      mic.#level = Math.max(levelDb(data.samples), mic.#level - 1.5);
      onFrame(data.samples, taken + delay);
    };
    return mic;
  }

  /** Loudness now, in decibels below full scale. Falls slowly, so that a meter is easy to read. */
  get level(): number {
    return this.#level;
  }

  close(): void {
    this.#track.onended = null;
    this.#track.stop();
    void this.#context.close();
  }
}

async function listen(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (error) {
    throw new Error(explain((error as DOMException).name), { cause: error });
  }
}

function explain(name: string): string {
  switch (name) {
    case "NotAllowedError":
      return "The microphone is blocked. Click the icon to the left of the web address and allow the microphone. If it is allowed there, open Windows Settings, Privacy and security, Microphone, and switch on access for desktop apps. Then try again.";
    case "NotFoundError":
      return "No microphone was found. Plug one in, then try again.";
    case "NotReadableError":
      return "Another program is holding the microphone. Close calls and recorders, then try again.";
    default:
      return `The microphone could not be opened (${name}). Unplug it and plug it in again, then try again.`;
  }
}
