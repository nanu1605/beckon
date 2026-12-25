/**
 * Everything the lab keeps, as plain files in one folder:
 *
 *   recordings/<clean|noise>/<id>.wav and <id>.json   the spoken commands and where the speech is
 *   runs/<id>.json                                    results
 *   ratings.json                                      the owner's marks
 *   clips/<id>.wav and <id>.json                      replies worth keeping
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Zip, ZipPassThrough } from "fflate";
import { decodeWav, type Wav } from "../audio/pcm.ts";
import { INPUT_FORMAT } from "../contract.ts";
import type { Character, ClipInfo, Rating, RecordingInfo, RecordingLabel, RecordingSet, RunFile, RunInfo } from "../contract.ts";
import { endingError } from "../score.ts";
import { HttpError } from "./http.ts";

/** Results and clips are named like this, so that no name can lead out of the folder. */
export const FILE_ID = "[A-Za-z0-9][A-Za-z0-9._-]{0,119}";
const isFileId = (id: unknown): boolean => typeof id === "string" && new RegExp(`^${FILE_ID}$`).test(id);

const SETS: readonly RecordingSet[] = ["clean", "noise"];

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const allText = (fields: Fields, names: readonly string[]): boolean => names.every((name) => typeof fields[name] === "string");
const isCharacter = (value: unknown): value is Character => value === "sterling" || value === "vesper";

/** What comes in is checked before it is kept, because one bad file would break every list that reads it. */
function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw new HttpError(400, message);
}

function readWav(bytes: Uint8Array): Wav {
  try {
    return decodeWav(bytes);
  } catch (error) {
    // A file that is cut short fails inside the reader with a message only a programmer understands.
    const known = error instanceof Error && !(error instanceof RangeError);
    throw new HttpError(400, known ? error.message : "This WAV file is damaged. Record it again.");
  }
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Null when there is no such file. */
async function read(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  const bytes = await read(path);
  return bytes === null ? null : (JSON.parse(bytes.toString("utf8")) as T);
}

/** Written beside the target and then renamed, so that a stop in the middle never leaves half a file. */
async function write(path: string, data: Uint8Array | string): Promise<void> {
  const unfinished = `${path}.${randomUUID()}.tmp`;
  try {
    // Only this user may read them: the server is shared, and these are recordings of a person.
    await writeFile(unfinished, data, { mode: 0o600 });
    await rename(unfinished, path);
  } catch (error) {
    await rm(unfinished, { force: true });
    throw error;
  }
}

function runInfo({ records, ...run }: RunFile): RunInfo {
  return {
    ...run,
    turns_done: records.length,
    passed: records.filter((r) => r.verdict?.pass).length,
    judged: records.filter((r) => r.verdict && !endingError(r)).length,
  };
}

export class Store {
  readonly #dir: string;
  #lastRating: Promise<unknown> = Promise.resolve();

  private constructor(dir: string) {
    this.#dir = dir;
  }

  static async open(dir: string): Promise<Store> {
    for (const part of [...SETS.map((set) => join("recordings", set)), "runs", "clips"]) {
      await mkdir(join(dir, part), { recursive: true, mode: 0o700 });
    }
    return new Store(dir);
  }

  // -- Recordings -----------------------------------------------------------------------------

  async recordings(): Promise<RecordingInfo[]> {
    const lists = SETS.map(async (set) => {
      const ids = await this.#ids(join("recordings", set), ".wav");
      return Promise.all(
        ids.map(async (id) => ({ set, id, label: await readJson<RecordingLabel>(this.#recording(set, id, "json")) })),
      );
    });
    return (await Promise.all(lists)).flat();
  }

  recording(set: string, id: string): Promise<Buffer | null> {
    return read(this.#recording(set, id, "wav"));
  }

  async saveRecording(set: string, id: string, bytes: Uint8Array): Promise<void> {
    const { rate, samples } = readWav(bytes);
    check(rate === INPUT_FORMAT.sampleRate, `Recordings must be 16 kHz. This one is ${rate / 1000} kHz.`);
    check(samples.length > 0, "This recording is empty. Record it again.");
    // The old label says where the speech was in the old recording. It goes first: a recording without
    // a label gets a new one, but a wrong label would quietly spoil the times.
    await rm(this.#recording(set, id, "json"), { force: true });
    await write(this.#recording(set, id, "wav"), bytes);
  }

  async saveLabel(set: string, id: string, label: unknown): Promise<void> {
    const numbers = ["duration_ms", "speech_start_ms", "speech_end_ms", "peak_db", "noise_db"];
    check(
      isFields(label) && label.id === id && numbers.every((name) => Number.isFinite(label[name])) &&
        allText(label, ["recorded_at"]) && (label.labelled_by === "level" || label.labelled_by === "silero"),
      "This is not a complete label for that recording.",
    );
    if ((await this.recording(set, id)) === null) throw new HttpError(404, "There is no recording to label. Record it first.");
    await write(this.#recording(set, id, "json"), JSON.stringify(label));
  }

  async deleteRecording(set: string, id: string): Promise<void> {
    await rm(this.#recording(set, id, "wav"), { force: true });
    await rm(this.#recording(set, id, "json"), { force: true });
  }

  #recording(set: string, id: string, ending: "wav" | "json"): string {
    return join(this.#dir, "recordings", set, `${id}.${ending}`);
  }

  // -- Results --------------------------------------------------------------------------------

  async runs(): Promise<RunInfo[]> {
    const ids = await this.#ids("runs", ".json");
    const runs = await Promise.all(ids.map((id) => this.run(id)));
    return runs
      .filter((run) => run !== null)
      .map(runInfo)
      .sort((a, b) => b.started_at.localeCompare(a.started_at));
  }

  run(id: string): Promise<RunFile | null> {
    return readJson<RunFile>(join(this.#dir, "runs", `${id}.json`));
  }

  /** A result with the same id replaces the old one: that is how marks given by ear are added later. */
  async saveRun(input: unknown): Promise<RunInfo> {
    const text = [
      "id", "kind", "candidate", "model", "voice", "character", "turns", "mode", "recordings", "measured_from", "started_at", "ended_at",
    ];
    check(
      isFields(input) && input.version === 1 && allText(input, text) && Array.isArray(input.records) && input.records.every(isFields),
      "This is not a complete result file of the voice lab.",
    );
    check(isFileId(input.id), "The id of a result may hold only letters, digits, dots, dashes and underscores.");
    const run = input as unknown as RunFile;
    await write(join(this.#dir, "runs", `${run.id}.json`), JSON.stringify(run));
    return runInfo(run);
  }

  // -- Ratings and clips ----------------------------------------------------------------------

  async ratings(): Promise<Rating[]> {
    return (await readJson<Rating[]>(join(this.#dir, "ratings.json"))) ?? [];
  }

  async addRating(input: unknown): Promise<Rating> {
    check(
      isFields(input) && allText(input, ["at", "candidate", "voice", "note"]) && isCharacter(input.character) &&
        ["understanding", "natural", "voice"].includes(input.question as string) && [1, 2, 3, 4, 5].includes(input.score as number),
      "This is not a complete rating. It needs a voice, a question and a score from 1 to 5.",
    );
    const rating = input as unknown as Rating;
    // One after the other: two ratings at the same moment would otherwise overwrite each other.
    const saved = this.#lastRating.then(async () => {
      const all = [...(await this.ratings()), rating];
      await write(join(this.#dir, "ratings.json"), JSON.stringify(all));
    });
    this.#lastRating = saved.catch(() => {});
    await saved;
    return rating;
  }

  async clips(): Promise<ClipInfo[]> {
    const ids = await this.#ids("clips", ".json");
    const clips = await Promise.all(ids.map((id) => readJson<ClipInfo>(join(this.#dir, "clips", `${id}.json`))));
    return clips.filter((clip) => clip !== null).sort((a, b) => b.at.localeCompare(a.at));
  }

  clip(id: string): Promise<Buffer | null> {
    return read(join(this.#dir, "clips", `${id}.wav`));
  }

  async addClip(about: { candidate: string; voice: string; character: string; said: string }, at: Date, bytes: Uint8Array): Promise<ClipInfo> {
    const { samples, rate } = readWav(bytes);
    check(samples.length > 0, "This clip is empty.");
    check(isCharacter(about.character), "A clip belongs to Sterling or to Vesper.");
    const stamp = at.toISOString().slice(0, 19).replaceAll(/[-:]/g, "").replace("T", "-");
    const clip: ClipInfo = {
      id: `${about.candidate}-${stamp}-${randomUUID().slice(0, 4)}`,
      candidate: about.candidate,
      voice: about.voice,
      character: about.character,
      said: about.said,
      at: at.toISOString(),
      seconds: Math.round((samples.length / rate) * 100) / 100,
    };
    // The sound first: the list goes by the description, and must never name a clip that is not there.
    await write(join(this.#dir, "clips", `${clip.id}.wav`), bytes);
    await write(join(this.#dir, "clips", `${clip.id}.json`), JSON.stringify(clip));
    return clip;
  }

  // -- Backup ---------------------------------------------------------------------------------

  /** A zip of everything, made file by file so that it never has to fit in memory. */
  async *backup(): AsyncGenerator<Uint8Array> {
    const names = (await readdir(this.#dir, { recursive: true })).filter((name) => /\.(wav|json)$/.test(name)).sort();
    let ready: Uint8Array[] = [];
    const zip = new Zip((error, part) => {
      if (error) throw error;
      ready.push(part);
    });
    for (const name of names) {
      const bytes = await read(join(this.#dir, name));
      if (bytes === null) continue; // Deleted since the list was made.
      const entry = new ZipPassThrough(name.replaceAll("\\", "/"));
      zip.add(entry);
      entry.push(bytes, true);
      yield* ready;
      ready = [];
    }
    zip.end();
    yield* ready;
  }

  async #ids(folder: string, ending: string): Promise<string[]> {
    const names = await readdir(join(this.#dir, folder));
    return names.filter((name) => name.endsWith(ending)).map((name) => name.slice(0, -ending.length)).sort();
  }
}
