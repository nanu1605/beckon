import type { TestCommand } from "./content/types.ts";
import type { TurnRecord, Verdict } from "./contract.ts";

/** Judges one finished command against what was expected. Runs in the page and in Node. */
export function scoreTurn(_command: TestCommand, _record: Pick<TurnRecord, "calls" | "said" | "errors">): Verdict {
  throw new Error("Not built yet.");
}
