/**
 * Notices speech with the Silero model (spec 8.3). It is fed the way the official Python wrapper
 * does it: 512 samples at a time with the last 64 samples of the window before in front.
 */
import * as ort from "onnxruntime-web/wasm";
import type { Watcher, WatcherEvents } from "../../src/client/live.ts";
import { INPUT_FORMAT } from "../../src/contract.ts";
import type { Assets } from "../assets.ts";

const RATE = INPUT_FORMAT.sampleRate;
const WINDOW = 512;
const CONTEXT = 64;
const WINDOW_MS = (WINDOW * 1000) / RATE;

/** Speech begins above the first number and goes on until below the second, as in the wrapper. */
const BEGINS = 0.5;
const GOES_ON = 0.35;
/** 96 ms, so that a cough or a key click does not count as speech. */
const WINDOWS_TO_BEGIN = 3;
/** Mean square, -50 dB. Keeps out a voice in the next room, and what echo cancellation leaves of the assistant's own. */
const LOUD_ENOUGH = 1e-5;
/** The model keeps hearing a voice this long after its last sound: the median of 96 test clips. */
const TRAILS_MS = 50;

let loading: Promise<SpeechModel> | undefined;

export class SpeechModel {
  readonly #session: ort.InferenceSession;

  private constructor(session: ort.InferenceSession) {
    this.#session = session;
  }

  /** Loads it once for the whole page. The runtime cannot start a second time after it has failed. */
  static load(assets: Assets): Promise<SpeechModel> {
    return (loading ??= SpeechModel.#start(assets));
  }

  static async #start(assets: Assets): Promise<SpeechModel> {
    const [runtime, model] = await Promise.all([
      assets.bytes("ort-wasm-simd-threaded.wasm"),
      assets.bytes("silero_vad_16k_op15.onnx"),
    ]);
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = runtime;
    return new SpeechModel(await ort.InferenceSession.create(model));
  }

  /** Follows live sound. Speech is over after `silence_ms` without any. */
  watch(silence_ms: number, events: WatcherEvents): SpeechWatcher {
    return new SpeechWatcher(this.#session, silence_ms, events);
  }

  /** The first and last sound of speech in a whole recording, or null when nobody speaks. */
  async find(samples: Int16Array): Promise<{ start_ms: number; end_ms: number } | null> {
    let start: number | null = null;
    const watcher = this.watch(200, { onStart: (at) => (start ??= at), onEnd: () => {} });
    watcher.push(samples, (samples.length * 1000) / RATE);
    await watcher.settled();
    return start === null ? null : { start_ms: start, end_ms: watcher.lastSoundAt };
  }
}

export class SpeechWatcher implements Watcher {
  readonly #session: ort.InferenceSession;
  readonly #silence: number;
  readonly #events: WatcherEvents;
  readonly #input = new Float32Array(CONTEXT + WINDOW);
  #filled = CONTEXT;
  #state: ort.Tensor = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
  /** The model remembers the window before, so windows are judged strictly one after the other. */
  #queue: Promise<void> = Promise.resolve();
  #inARow = 0;
  #speaking = false;
  lastSoundAt = 0;

  constructor(session: ort.InferenceSession, silence_ms: number, events: WatcherEvents) {
    this.#session = session;
    this.#silence = silence_ms;
    this.#events = events;
  }

  /** `at` is the time of the last sample. Every time given back is on the same clock. */
  push(samples: Int16Array, at: number): void {
    for (const [i, sample] of samples.entries()) {
      this.#input[this.#filled++] = sample / 0x8000;
      if (this.#filled < this.#input.length) continue;
      const input = this.#input.slice();
      const end = at - ((samples.length - 1 - i) * 1000) / RATE;
      this.#queue = this.#queue.then(() => this.#judge(input, end));
      this.#input.copyWithin(0, WINDOW);
      this.#filled = CONTEXT;
    }
  }

  /** Whoever is speaking now counts as starting again. */
  reset(): void {
    this.#speaking = false;
    this.#inARow = 0;
  }

  /** Resolves when everything pushed so far has been judged. */
  settled(): Promise<void> {
    return this.#queue;
  }

  async #judge(input: Float32Array, end: number): Promise<void> {
    const { output, stateN } = await this.#session.run({
      input: new ort.Tensor("float32", input, [1, input.length]),
      state: this.#state,
      sr: new ort.Tensor("int64", [BigInt(RATE)], []),
    });
    this.#state = stateN!;
    const probability = output!.data[0] as number;
    const loudness = input.subarray(CONTEXT).reduce((sum, v) => sum + v * v, 0) / WINDOW;
    const speech = this.#speaking ? probability >= GOES_ON : probability >= BEGINS && loudness >= LOUD_ENOUGH;
    this.#inARow = speech ? this.#inARow + 1 : 0;
    if (this.#speaking) {
      if (speech) this.lastSoundAt = end - TRAILS_MS;
      else if (end - this.lastSoundAt >= this.#silence) {
        this.#speaking = false;
        this.#events.onEnd(this.lastSoundAt);
      }
    } else if (this.#inARow >= WINDOWS_TO_BEGIN) {
      this.#speaking = true;
      this.lastSoundAt = end - TRAILS_MS;
      this.#events.onStart(end - WINDOWS_TO_BEGIN * WINDOW_MS);
    }
  }
}
