/** Counts something for each user, and says when it was too often in one minute. It forgets everybody who has been quiet. */
export class PerMinute {
  readonly #most: number;
  readonly #counts = new Map<string, number>();
  #since = performance.now();

  constructor(most: number) { this.#most = most; }

  allows(userId: string): boolean {
    if (performance.now() - this.#since > 60_000) [this.#since] = [performance.now(), this.#counts.clear()];
    const count = (this.#counts.get(userId) ?? 0) + 1;
    this.#counts.set(userId, count);
    return count <= this.#most;
  }
}
