/**
 * The ears and the mouth of the test on Windows, beside hands.ps1, its hands and eyes. It starts the tool "room" (room/), which
 * speaks into the app's microphone, brings the echo of the app's loudspeaker there too, and records what the app plays.
 *
 * It has to run before the app listens. Without it, the microphone gives perfect silence, which no real one does.
 *
 * All times are the time of day in ms, as Date.now() gives it, but exact to a fraction. They are those of the app: when its
 * microphone hears something, and when its loudspeaker plays something.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** The lines of driver/lines.inf. install.ps1 makes the first two the standard devices, and the last one is spare. */
export const MICROPHONE = "line A", LOUDSPEAKER = "line B", SPARE = "line C";
/** install.ps1 puts it where every user can start it. */
export const ROOM = "C:\\Users\\Public\\room.exe";

export interface Said { from_ms: number; to_ms: number }
export interface Heard { level_db: number; first_ms: number | null; last_ms: number | null }
export interface Device { name: string; does: "plays" | "records"; standard: boolean; standard_for_calls: boolean; raw: boolean; form: number; id: string }
/** How the room sounds. Without `echo_db`, the microphone does not hear the loudspeaker, as with a headset. Without `noise_db`,
 * it is a quiet room with -70 dB. */
export interface Acoustics { echo_db?: number; delay_ms?: number; tail_ms?: number; noise_db?: number }

export class Room {
  #process: ChildProcess;
  #lines: AsyncIterator<string>;
  #turn: Promise<unknown> = Promise.resolve();

  /** The line that it speaks into, and the one that it hears. */
  constructor(into = MICROPHONE, from = LOUDSPEAKER) {
    this.#process = spawn(ROOM, ["serve", into, from], { stdio: ["pipe", "pipe", "inherit"] });
    this.#lines = createInterface({ input: this.#process.stdout! })[Symbol.asyncIterator]();
  }

  /** The questions run one after the other. */
  #ask<T>(what: string, more: object = {}): Promise<T> {
    const mine = this.#turn.then(async () => {
      this.#process.stdin!.write(`${JSON.stringify({ do: what, ...more })}\n`);
      const { value, done } = await this.#lines.next();
      if (done) throw new Error(`room: ${what}: the tool has ended`);
      const { answer, error } = JSON.parse(value) as { answer: T; error?: string };
      if (error) throw new Error(`room: ${what}: ${error}`);
      return answer;
    });
    this.#turn = mine.catch(() => undefined);
    return mine;
  }

  /** Speaks a WAV file into the microphone, after what is still to be said. The times are those of the first and the last sound. */
  say(file: string, gain_db = 0): Promise<Said> { return this.#ask("say", { file, gain_db }); }
  /** Stops in the middle of a word. */
  hush(): Promise<null> { return this.#ask("hush"); }
  /** The echo comes `delay_ms` after the sound itself, usually 120. The answer says how many are possible at the least. */
  sounds_like(acoustics: Acoustics): Promise<{ least_delay_ms: number }> { return this.#ask("room", acoustics); }
  /** What the app played between two times. With `file`, it is kept as a WAV file. */
  heard(from_ms: number, to_ms: number, file?: string): Promise<Heard> { return this.#ask("heard", { from_ms, to_ms, file }); }
  /** The first sound of the app after this time, or null. */
  sound_after(from_ms: number, within_ms: number): Promise<number | null> { return this.#ask("wait_for_sound", { from_ms, within_ms }); }
  /** When the app fell silent, or null if it did not. A pause between two sentences has to be shorter than `quiet_ms`. */
  silence_after(from_ms: number, quiet_ms: number, within_ms: number): Promise<number | null> { return this.#ask("wait_for_silence", { from_ms, quiet_ms, within_ms }); }
  devices(): Promise<Device[]> { return this.#ask("devices"); }
  /** What programs use when nobody chose a device. Changes it while the app runs, as if a headset had been plugged in. */
  make_standard(does: Device["does"], name: string): Promise<null> { return this.#ask("standard", { does, name }); }

  async close(): Promise<void> {
    await this.#turn;
    this.#process.stdin!.end();
  }
}
