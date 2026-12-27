// Generated from shared/protocol by "npm run generate" in shared/. Do not edit.

import type { Codec } from "./protocol.ts";

/** A piece of sound on the connection between an app and the server (8.2). It is binary: a head of fixed length, and after it the sound. In a number, the highest byte comes first. */
export interface SoundFrame {
  /** The conversation. Its id has to be a UUID. */
  session_id: string;
  /** The turn that it belongs to. */
  turn: number;
  /** Number of the piece within the conversation, counted from 0, for each direction by itself. */
  number: number;
  /** How the sound is packed. */
  codec: Codec;
  /** From the app: nobody speaks in this piece, as far as the app can tell. The user may have finished. */
  quiet?: boolean;
  /** From the server: a few words that were spoken beforehand. The answer itself still follows. */
  first_words?: boolean;
  sound: Uint8Array;
}

const CODECS: Record<Codec, number> = { pcm16: 1, opus: 2 };

/** Fails if the id of the conversation is no UUID. */
export const packSound = (frame: SoundFrame): Uint8Array => {
  const id = frame.session_id.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(id)) throw new Error("A conversation with sound needs a UUID as its id");
  const bytes = new Uint8Array(28 + frame.sound.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = 1;
  bytes[1] = CODECS[frame.codec];
  bytes[2] = (frame.quiet ? 1 : 0) | (frame.first_words ? 2 : 0);
  for (let i = 0; i < 16; i++) bytes[4 + i] = Number.parseInt(id.slice(2 * i, 2 * i + 2), 16);
  view.setUint32(20, frame.turn);
  view.setUint32(24, frame.number);
  bytes.set(frame.sound, 28);
  return bytes;
};

/** Undefined if this is no piece of sound, or one of a kind that this version does not know. */
export const readSound = (bytes: Uint8Array): SoundFrame | undefined => {
  if (bytes.length <= 28 || bytes[0] !== 1) return undefined;
  const codec = (Object.keys(CODECS) as Codec[]).find((name) => CODECS[name] === bytes[1]);
  if (!codec) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const hex = Array.from(bytes.subarray(4, 20), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const flags = bytes[2]!;
  return {
    session_id: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-"),
    turn: view.getUint32(20), number: view.getUint32(24), codec,
    ...(flags & 1 ? { quiet: true } : {}),
    ...(flags & 2 ? { first_words: true } : {}),
    sound: bytes.subarray(28),
  };
};
