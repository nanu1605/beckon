import { type ErrorKind, VoiceFailure } from "./provider.ts";
import { type Ask, failureOf, type Job } from "./services.ts";
import type { StepPatience } from "./settings.ts";

/** One request, and the wait for its first piece. */
export class Try<T> {
  readonly job: Job<T>;
  readonly first: Promise<IteratorResult<T>>;
  readonly since = performance.now();
  /** It has failed, has finished or was broken off. */
  over = false;
  readonly #stop = new AbortController();
  readonly #pieces: AsyncIterator<T>;

  /** `limitMs` is for a request that nobody watches. */
  constructor(ask: (how: Ask) => Job<T>, { again = false, failed = false, limitMs }: { again?: boolean; failed?: boolean; limitMs?: number } = {}) {
    this.job = ask({ again, failed, signal: limitMs === undefined ? this.#stop.signal : AbortSignal.any([this.#stop.signal, AbortSignal.timeout(limitMs)]) });
    this.#pieces = this.job[Symbol.asyncIterator]();
    this.first = this.next();
    this.first.catch(() => {}); // nobody may be waiting for it when it fails
  }

  async next(): Promise<IteratorResult<T>> {
    try {
      const piece = await this.#pieces.next();
      if (piece.done) this.over = true;
      return piece;
    } catch (error) {
      this.over = true;
      throw error;
    }
  }

  /** Reads it to its end, for nobody. */
  async finish(): Promise<void> {
    try { while (!(await this.next()).done); } catch { /* It does not matter any more. */ }
  }

  /** Breaks it off. Its connection closes, and nothing more comes out of it. */
  stop(): void {
    if (this.over) return;
    this.over = true;
    this.#stop.abort();
    this.#pieces.return?.().catch(() => {});
  }
}

/** Where requests are written down until they are over, so that each is counted once. */
export class Book {
  readonly #open = new Set<Job<unknown>>();
  readonly #count: (job: Job<unknown>) => void;

  constructor(count: (job: Job<unknown>) => void) { this.#count = count; }

  open(job: Job<unknown>): void { this.#open.add(job); }

  close(job: Job<unknown>): void { if (this.#open.delete(job)) this.#count(job); }

  /** Somebody else counts it. False if that has been done already. */
  handOver(job: Job<unknown>): boolean { return this.#open.delete(job); }

  /** Counts all that are still running, and says how many there were. */
  closeAll(): number {
    const jobs = [...this.#open];
    for (const job of jobs) this.close(job);
    return jobs.length;
  }
}

export interface Step<T> {
  /** For the failure when nothing comes: "hear", "think" or "speak". */
  name: string;
  ask: (how: Ask) => Job<T>;
  patience: StepPatience;
  /** An answer that has begun may pause for this long. */
  silentMs: number;
  signal: AbortSignal;
  book: Book;
  /** The first try, if it is running already. */
  begun?: Try<T> | undefined;
  /** Takes the one that has lost, and counts it. Without this, it is broken off. */
  onLost?: (one: Try<unknown>) => void;
}

/** With these, another try would end in the same way. */
const FINAL: ReadonlySet<ErrorKind> = new Set(["auth", "quota", "refused"]);

/**
 * Asks, and asks a second time in parallel when nothing has come for a while or the first try has failed. The first piece
 * decides which of the two is used, and nobody ever sees anything of the other one. In Phase 0, all
 * conversations once waited 10 to 20 seconds because one host had fallen silent.
 */
export async function* patiently<T>({ name, ask, patience, silentMs, signal, book, begun, onLost }: Step<T>): AsyncGenerator<T> {
  signal.throwIfAborted();
  const tries: Try<T>[] = [];
  const { promise: chosen, resolve, reject } = Promise.withResolvers<{ one: Try<T>; piece: T }>();
  let decided = false;
  const decide = (how: () => void): void => {
    decided = true;
    how();
  };
  /** Asks once more, unless that has been done. What was begun before the turn was only a guess, and does not count if it has failed. */
  const askAgain = (): boolean => {
    const count = tries.filter((one) => one !== begun || !one.over).length;
    if (count > 1) return false;
    begin(new Try(ask, { again: count > 0, failed: count > 0 && tries.every((one) => one.over) }));
    return true;
  };
  const begin = (one: Try<T>): void => {
    tries.push(one);
    book.open(one.job);
    one.first.then(({ done, value }) => (done ? failed(one, new VoiceFailure("protocol", "empty")) : decide(() => resolve({ one, piece: value }))), (error: unknown) => failed(one, error));
  };
  const failed = (one: Try<T>, error: unknown): void => {
    book.close(one.job);
    if (decided || tries.some((other) => !other.over)) return;
    if (one !== begun && FINAL.has(failureOf(error).kind)) return decide(() => reject(error));
    if (!askAgain()) decide(() => reject(error));
  };

  const second = setTimeout(() => { if (!decided) askAgain(); }, Math.max(0, patience.again_after_ms - (begun ? performance.now() - begun.since : 0)));
  const last = setTimeout(() => decide(() => reject(new VoiceFailure("timeout", name))), patience.give_up_after_ms);
  const stopped = (): void => decide(() => reject(signal.reason));
  signal.addEventListener("abort", stopped, { once: true });
  try {
    begin(begun ?? new Try(ask));
    const { one, piece } = await chosen;
    clearTimeout(second);
    clearTimeout(last);
    for (const other of tries.splice(0)) {
      if (other === one) continue;
      if (onLost && !other.over && book.handOver(other.job)) onLost(other);
      else {
        other.stop();
        book.close(other.job);
      }
    }
    tries.push(one);
    yield piece;
    for (;;) {
      signal.throwIfAborted();
      const next = await within(one.next(), silentMs, name, signal);
      if (next.done) return;
      yield next.value;
    }
  } finally {
    decided = true;
    clearTimeout(second);
    clearTimeout(last);
    signal.removeEventListener("abort", stopped);
    for (const one of tries) {
      one.stop();
      book.close(one.job);
    }
  }
}

/** Waits no longer than this, and not after the turn is over. */
const within = async <T>(work: Promise<T>, ms: number, name: string, signal: AbortSignal): Promise<T> => {
  const { promise: late, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new VoiceFailure("timeout", name)), ms);
  const stopped = (): void => reject(signal.reason);
  signal.addEventListener("abort", stopped, { once: true });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stopped);
  }
};
