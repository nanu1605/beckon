import type { Log } from "../lib/log.ts";
import type { Routine, Routines } from "./routines.ts";

/** A timer cannot wait longer than this, and another server can have changed something meanwhile. */
const LOOK_AGAIN_MS = 60_000;
/** After this, for example when the server was off, a routine would only surprise. */
const LATE_MS = 5 * 60_000;
/** A PC that is not there at the time of a routine mostly comes back in a moment. */
const COMES_BACK_MS = 2_000;

/** Runs the routines at their time (10.3, action 32). */
export class Clock {
  readonly #routines: Routines;
  readonly #run: (routine: Routine, late: boolean) => Promise<void>;
  readonly #isHere: (userId: string) => boolean;
  readonly #log: Log;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  /** `isHere`: the PC of a user is connected to this server. */
  constructor(routines: Routines, isHere: (userId: string) => boolean, run: (routine: Routine, late: boolean) => Promise<void>, log: Log) {
    this.#routines = routines;
    this.#isHere = isHere;
    this.#run = run;
    this.#log = log;
  }

  /** Something has changed, so another one can be the next. */
  look(): Promise<void> {
    return this.#look().catch((err: unknown) => {
      this.#log.error({ err }, "routines.failed");
      this.#wait(LOOK_AGAIN_MS);
    });
  }

  #wait(ms: number): void {
    clearTimeout(this.#timer);
    if (this.#stopped) return;
    this.#timer = setTimeout(() => void this.look(), Math.min(LOOK_AGAIN_MS, Math.max(0, ms)));
    this.#timer.unref();
  }

  async #look(): Promise<void> {
    const { taken, waits } = await this.#routines.take(new Date(), LATE_MS, this.#isHere);
    for (const { routine, late } of taken) {
      void this.#run(routine, late).catch((err: unknown) => this.#log.error({ err }, "routines.failed"));
    }
    const next = await this.#routines.next();
    this.#wait(waits ? COMES_BACK_MS : next ? next.getTime() - Date.now() : LOOK_AGAIN_MS);
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }
}
