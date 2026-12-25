/** Runs on the browser's audio thread: cuts the microphone into frames of 20 ms. */
import { floatToSamples } from "../../src/audio/pcm.ts";
import { FRAME_MS, INPUT_FORMAT } from "../../src/contract.ts";

// The browser types leave these out, because they exist only on the audio thread.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, kind: new () => AudioWorkletProcessor): void;
declare const currentTime: number;
declare const sampleRate: number;

export interface MicMessage {
  samples: Int16Array;
  /** When the last sample was taken, in seconds on the audio clock. */
  time: number;
}

registerProcessor(
  "mic",
  class extends AudioWorkletProcessor {
    readonly #frame = new Float32Array((INPUT_FORMAT.sampleRate * FRAME_MS) / 1000);
    #filled = 0;

    process(inputs: Float32Array[][]): boolean {
      const sound = inputs[0]?.[0] ?? [];
      for (const [i, value] of sound.entries()) {
        this.#frame[this.#filled++] = value;
        if (this.#filled < this.#frame.length) continue;
        const samples = floatToSamples(this.#frame);
        const message: MicMessage = { samples, time: currentTime + (i + 1) / sampleRate };
        this.port.postMessage(message, [samples.buffer]);
        this.#filled = 0;
      }
      return true;
    }
  },
);
