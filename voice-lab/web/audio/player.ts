import { samplesToFloat, toSamples } from "../../src/audio/pcm.ts";
import type { Speaker, Stopped } from "../../src/client/live.ts";
import { OUTPUT_FORMAT } from "../../src/contract.ts";
import type { Assets } from "../assets.ts";
import type { FromPlayer, ToPlayer } from "./player-worklet.ts";

/** Plays replies as they arrive. Knows how much was really heard, and can fall silent at once. */
export class Player implements Speaker {
  readonly #context: AudioContext;
  readonly #node: AudioWorkletNode;
  #ended: (() => void) | null = null;
  #stopped: ((what: Stopped) => void) | null = null;

  private constructor(context: AudioContext, node: AudioWorkletNode) {
    this.#context = context;
    this.#node = node;
    node.port.onmessage = ({ data }: MessageEvent<FromPlayer>): void => {
      if (data.type === "stopped") {
        // What the browser has handed to the sound card is still on its way to the speakers.
        const onTheWay = (context.baseLatency + context.outputLatency) * 1000;
        const played = (data.played / OUTPUT_FORMAT.sampleRate) * 1000;
        this.#stopped?.({ heard_ms: Math.max(0, played - onTheWay), silent_at: performance.now() + onTheWay });
      }
      this.#ended?.();
      this.#ended = null;
    };
  }

  /** Must be called from a click or a key press, or the browser keeps the sound switched off. */
  static async open(assets: Assets): Promise<Player> {
    const context = new AudioContext({ sampleRate: OUTPUT_FORMAT.sampleRate, latencyHint: "interactive" });
    await context.audioWorklet.addModule(assets.worklet("player-worklet.js"));
    const node = new AudioWorkletNode(context, "player", { numberOfInputs: 0, outputChannelCount: [1] });
    node.connect(context.destination);
    return new Player(context, node);
  }

  play(bytes: Uint8Array): void {
    this.#send(samplesToFloat(toSamples(bytes)));
  }

  end(): Promise<void> {
    return new Promise((resolve) => {
      this.#ended = resolve;
      this.#send("end");
    });
  }

  stop(): Promise<Stopped> {
    return new Promise((resolve) => {
      this.#stopped = resolve;
      this.#send("stop");
    });
  }

  close(): void {
    void this.#context.close();
  }

  #send(message: ToPlayer): void {
    this.#node.port.postMessage(message, message instanceof Float32Array ? [message.buffer] : []);
  }
}
