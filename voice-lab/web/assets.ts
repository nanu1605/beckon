export type AssetName = "silero_vad_16k_op15.onnx" | "ort-wasm-simd-threaded.wasm";
export type WorkletName = "mic-worklet.js" | "player-worklet.js";

/** Where the page gets its own parts: from the lab server, or from inside the recorder file. */
export interface Assets {
  bytes(name: AssetName): Promise<Uint8Array>;
  /** An address for `addModule`. */
  worklet(name: WorkletName): string;
}
