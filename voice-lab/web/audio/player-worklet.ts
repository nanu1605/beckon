/** Runs on the browser's audio thread: plays the assistant's voice and counts what was played. */
import { OUTPUT_FORMAT } from "../../src/contract.ts";

// The browser types leave these out, because they exist only on the audio thread.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, kind: new () => AudioWorkletProcessor): void;

/** A piece of sound, `end` when nothing more is coming, or `stop` for silence at once. */
export type ToPlayer = Float32Array | "end" | "stop";
/** `played` counts the samples of the latest reply that went out to the speakers. */
export interface FromPlayer {
  type: "ended" | "stopped";
  played: number;
}

/** How much to collect before starting, so that a late packet does not make a gap (spec 8.1). */
const CUSHION = OUTPUT_FORMAT.sampleRate * 0.08;

registerProcessor(
  "player",
  class extends AudioWorkletProcessor {
    #queue: Float32Array[] = [];
    /** Samples in the queue that have not been played. */
    #left = 0;
    /** Position in the first piece. */
    #at = 0;
    #played = 0;
    #playing = false;
    /** Everything of this reply has arrived. */
    #complete = false;
    /** The reply is finished or stopped. The count stays until the next one starts. */
    #over = true;

    constructor() {
      super();
      this.port.onmessage = ({ data }: MessageEvent<ToPlayer>): void => {
        if (data === "stop") this.#finish("stopped");
        else if (data === "end") this.#complete = true;
        else {
          if (this.#over) this.#played = 0;
          this.#over = false;
          this.#queue.push(data);
          this.#left += data.length;
        }
      };
    }

    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      if (this.#left >= CUSHION || this.#complete) this.#playing = true;
      if (this.#playing) this.#fill(outputs[0]![0]!);
      if (this.#left === 0) {
        this.#playing = false;
        if (this.#complete) this.#finish("ended");
      }
      return true;
    }

    #fill(out: Float32Array): void {
      let filled = 0;
      while (filled < out.length && this.#queue[0]) {
        const piece = this.#queue[0].subarray(this.#at, this.#at + out.length - filled);
        out.set(piece, filled);
        filled += piece.length;
        this.#at += piece.length;
        if (this.#at === this.#queue[0].length) {
          this.#queue.shift();
          this.#at = 0;
        }
      }
      this.#left -= filled;
      this.#played += filled;
    }

    #finish(type: FromPlayer["type"]): void {
      const message: FromPlayer = { type, played: this.#played };
      this.port.postMessage(message);
      this.#queue = [];
      this.#left = this.#at = 0;
      this.#playing = this.#complete = false;
      this.#over = true;
    }
  },
);
