/** Recordings of the test sentences: checking a take, keeping it, and moving all of them as a zip. */
import { strToU8, unzipSync, zipSync } from "fflate";
import { decodeWav, encodeWav } from "../src/audio/pcm.ts";
import { findSpeech } from "../src/audio/speech.ts";
import type { Clip } from "../src/client/driver.ts";
import { INPUT_FORMAT, type RecordingInfo, type RecordingLabel, type RecordingSet } from "../src/contract.ts";
import type { SpeechModel } from "./audio/speech-model.ts";

/** The lab server keeps recordings, and so does the stand-alone recorder in the browser. */
export interface RecordingStore {
  list(): Promise<RecordingInfo[]>;
  read(set: RecordingSet, id: string): Promise<Uint8Array>;
  save(set: RecordingSet, id: string, wav: Uint8Array, label: RecordingLabel): Promise<void>;
}

const RATE = INPUT_FORMAT.sampleRate;
/** Automatic gain lifts ordinary speech far above this. */
const TOO_QUIET_DB = -30;
/** The quietest moment of a take. It was below -50 dB in 99 good takes from a quiet room, and -35 dB with music. */
const NOISY_ROOM_DB = -45;
/**
 * Sound that was too loud for the microphone has flat tops: much of it lies just below the loudest
 * sample, however quiet the browser made it afterwards. Clean speech stays under 0.2%, and the
 * first words after switching on under 1.5%, until the automatic gain has settled.
 */
const FLAT = 0.95;
const TOO_LOUD_SHARE = 0.02;
/** Speech this close to either end of the take has probably lost a piece. */
const EDGE_MS = 100;

export interface Take {
  label: RecordingLabel;
  /** What is wrong with it and what to do, or null for a good take. */
  problem: string | null;
}

/**
 * Finds the speech in a take. Loudness gives the exact moment, but takes a slammed door for speech,
 * so it only searches where the model heard a voice. With music in the background loudness says
 * nothing, and the model alone decides. `say` is the sentence that was to be read, if it is known.
 */
export async function checkTake(
  id: string, set: RecordingSet, samples: Int16Array, model: SpeechModel | null, recorded_at: string, say?: string,
): Promise<Take> {
  const whole = findSpeech(samples, RATE);
  const duration = Math.round((samples.length * 1000) / RATE);
  const heard = await model?.find(samples);
  let span = whole;
  if (heard) {
    const from = Math.max(0, heard.start_ms - 200);
    const near = samples.subarray((from * RATE) / 1000, ((heard.end_ms + 200) * RATE) / 1000);
    const exact = findSpeech(near, RATE);
    span =
      set === "clean" && exact.found
        ? { ...exact, start_ms: from + exact.start_ms, end_ms: from + exact.end_ms }
        : { ...heard, peak_db: exact.peak_db, noise_db: whole.noise_db, found: true };
  }
  const label: RecordingLabel = {
    id,
    duration_ms: duration,
    speech_start_ms: Math.round(span.start_ms),
    speech_end_ms: Math.round(span.end_ms),
    peak_db: Math.round(span.peak_db * 10) / 10,
    noise_db: Math.round(whole.noise_db * 10) / 10,
    recorded_at,
    labelled_by: heard && set === "noise" ? "silero" : "level",
  };
  const found = model ? Boolean(heard) : whole.found;
  // Without the model, music hides where the voice starts and ends.
  const edges = model !== null || set === "clean";
  const problem = !found ? NOTHING : (background(set, label, say) ?? fault(samples, label, edges));
  return { label, problem };
}

const NOTHING = "I did not hear any speech. Check that this is the right microphone and that it is not muted.";

/** Music with singing in it sounds like somebody speaking. */
function background(set: RecordingSet, label: RecordingLabel, say: string | undefined): string | null {
  if (set === "clean" && label.noise_db > NOISY_ROOM_DB) return "There was music or noise in the background. This round needs a quiet room.";
  const longest = say === undefined ? Infinity : 3_000 + 1_000 * say.split(/\s+/).length;
  if (label.speech_end_ms - label.speech_start_ms <= longest) return null;
  return "That was much longer than the sentence. If music is on, its singing was taken for your voice: choose music without singing, or a fan.";
}

function fault(samples: Int16Array, label: RecordingLabel, edges: boolean): string | null {
  const speech = samples.subarray((label.speech_start_ms * RATE) / 1000, (label.speech_end_ms * RATE) / 1000);
  const loudest = speech.reduce((most, s) => Math.max(most, Math.abs(s)), 0);
  const flat = speech.reduce((n, s) => (Math.abs(s) >= FLAT * loudest ? n + 1 : n), 0);
  if (label.peak_db < TOO_QUIET_DB) return "That was too quiet. Come closer to the microphone, or speak up a little.";
  if (flat > speech.length * TOO_LOUD_SHARE) return "That was too loud, so it sounds distorted. Move back a little, or speak more softly.";
  if (edges && label.speech_start_ms < EDGE_MS) return "The beginning was cut off. Press Space first, then start to speak.";
  if (edges && label.duration_ms - label.speech_end_ms < EDGE_MS) return "The end was cut off. Wait a moment after the last word before you stop.";
  return null;
}

/** With noise in the background, only the model can say where the speech is. */
const isExact = (set: RecordingSet, label: RecordingLabel | null): label is RecordingLabel =>
  label !== null && (set === "clean" || label.labelled_by === "silero");

/** A recording that cannot be played into a model, whatever is tried. */
export class NoSpeech extends Error {}

/** The model is large, so it is only fetched when a recording needs it. */
export type LoadModel = () => Promise<SpeechModel>;

/** For a recording that has no label yet, or one that is not exact. */
async function labelAgain(id: string, set: RecordingSet, samples: Int16Array, load: LoadModel, old: RecordingLabel | null): Promise<RecordingLabel> {
  const model = await load().catch(() => null);
  if (set === "noise" && !model) throw new Error("Speech detection could not be loaded, and a recording with noise needs it. Reload the page and try again.");
  const { label, problem } = await checkTake(id, set, samples, model, old?.recorded_at ?? new Date().toISOString());
  if (problem === NOTHING) throw new NoSpeech("No speech was found in it. Record it again.");
  return label;
}

/** A recording ready to be played into a model. */
export async function loadClip(store: RecordingStore, info: RecordingInfo, load: LoadModel): Promise<Clip> {
  const wav = await store.read(info.set, info.id);
  const { samples } = decodeWav(wav);
  if (!isExact(info.set, info.label)) {
    info.label = await labelAgain(info.id, info.set, samples, load, info.label);
    await store.save(info.set, info.id, wav, info.label);
  }
  return { samples, speech_start_ms: info.label.speech_start_ms, speech_end_ms: info.label.speech_end_ms };
}

export async function exportZip(store: RecordingStore): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const { set, id, label } of await store.list()) {
    files[`${set}/${id}.wav`] = await store.read(set, id);
    if (label) files[`${set}/${id}.json`] = strToU8(JSON.stringify(label));
  }
  // Speech hardly shrinks in a zip, so it is packed without trying.
  return zipSync(files, { level: 0 });
}

export interface Import {
  recordings: { set: RecordingSet; id: string; wav: Uint8Array; label: RecordingLabel }[];
  /** What was left out, and why. */
  problems: string[];
}

/** Reads a zip made by `exportZip`. `known` holds the sentences of commands.yaml by their id. */
export async function readZip(bytes: Uint8Array, known: ReadonlyMap<string, string>, load: LoadModel): Promise<Import> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error("This file could not be opened as a zip. Choose the file that the recorder downloaded.");
  }
  const result: Import = { recordings: [], problems: [] };
  for (const [name, wav] of Object.entries(files)) {
    // The backup of the whole lab keeps them one folder deeper.
    const [, folder, id] = /^(?:recordings\/)?(clean|noise)\/([a-z0-9-]+)\.wav$/.exec(name) ?? [];
    if (!folder || !id) continue;
    const set = folder as RecordingSet;
    const say = known.get(id);
    if (say === undefined) {
      result.problems.push(`“${id}” is not in the list of sentences any more.`);
      continue;
    }
    try {
      const { samples, rate } = decodeWav(wav);
      if (rate !== RATE) throw new Error(`It has ${rate} samples a second and not ${RATE}.`);
      const old = readLabel(files[name.replace(/wav$/, "json")], id);
      const label = isExact(set, old) ? old : await labelAgain(id, set, samples, load, old);
      result.recordings.push({ set, id, wav: encodeWav(samples, RATE), label });
    } catch (error) {
      result.problems.push(`“${say}” ${(error as Error).message}`);
    }
  }
  if (result.recordings.length + result.problems.length === 0) throw new Error("There are no recordings in this zip. Choose the file that the recorder downloaded.");
  return result;
}

function readLabel(bytes: Uint8Array | undefined, id: string): RecordingLabel | null {
  try {
    const label = JSON.parse(new TextDecoder().decode(bytes)) as RecordingLabel;
    return label.id === id && [label.duration_ms, label.speech_start_ms, label.speech_end_ms].every(Number.isFinite) ? label : null;
  } catch {
    return null;
  }
}
