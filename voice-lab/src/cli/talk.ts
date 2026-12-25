/** What the commands that talk to a model have in common: the settings, one session, and the result file. */
import { setTimeout as sleep } from "node:timers/promises";
import type { ParseArgsConfig } from "node:util";
import { LabDriver, type Clip, type DriverEvent } from "../client/driver.ts";
import type { CandidateStatus, Character, ProviderError, RunFile, SetupReply, TurnDetection, TurnRecord } from "../contract.ts";
import { toInr } from "../cost.ts";
import { inr, table } from "../limits.ts";
import { seconds } from "../report.ts";
import { runId } from "../run-id.ts";
import type { CandidateSummary, Stat } from "../summary.ts";
import { Problem, type Lab } from "./lab.ts";

export const TALK_OPTIONS = {
  candidate: { type: "string" },
  character: { type: "string", default: "sterling" },
  voice: { type: "string" },
  mode: { type: "string", default: "hands-free" },
  turns: { type: "string", default: "client" },
  silence: { type: "string" },
  from: { type: "string", default: "server" },
  relay: { type: "string" },
} as const satisfies NonNullable<ParseArgsConfig["options"]>;

export const TALK_USAGE = `  --candidate <name>   which voice model: qwen-realtime, gemini-live, backup-chain or mock (or A, B, C)
  --character <name>   sterling, or vesper. Without it: sterling
  --voice <name>       one of the model's voices. Without it: the usual one for the character
  --mode <name>        hands-free, or push-to-talk. Without it: hands-free
  --turns <name>       who decides that you have finished: client, or provider. Without it: client
  --silence <ms>       how long hands-free waits after your last sound. Without it: the lab's setting
  --from <place>       where this command runs: server, or pc. Without it: server
  --relay <address>    where the lab is. Without it: http://localhost:8787`;

export interface Choice {
  candidate: CandidateStatus;
  character: Character;
  voice: string;
  mode: RunFile["mode"];
  turns: TurnDetection;
  silence_ms: number;
  address: string;
  from: RunFile["measured_from"];
}

export function oneOf<T extends string>(option: string, value: string, choices: readonly T[]): T {
  const found = choices.find((choice) => choice === value);
  if (!found) throw new Problem(`${option} must be one of: ${choices.join(", ")}.`);
  return found;
}

export function wholeNumber(option: string, value: string, least: number, most: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < least || number > most) throw new Problem(`${option} must be a whole number from ${least} to ${most}.`);
  return number;
}

type Values = { [name in keyof typeof TALK_OPTIONS]?: string | undefined };

/** Checks everything before a session is opened, because an open session costs money. */
export function readChoice(values: Values, setup: SetupReply): Choice {
  const names = setup.candidates.map((c) => c.id).join(", ");
  const wanted = values.candidate;
  if (!wanted) throw new Problem(`Say which voice model to use: --candidate with one of ${names}.`);
  const candidate = setup.candidates.find((c) => c.id === wanted || c.letter === wanted.toUpperCase());
  if (!candidate) throw new Problem(`There is no voice model "${wanted}". Use one of: ${names}.`);
  if (!candidate.ready) throw new Problem(`${candidate.name} cannot be used yet. Set ${candidate.missing.join(" and ")} on the server, then start the lab again.`);

  const character = oneOf("--character", values.character ?? "sterling", ["sterling", "vesper"]);
  const mode = oneOf("--mode", values.mode ?? "hands-free", ["hands-free", "push-to-talk"]);
  const turns = oneOf("--turns", values.turns ?? "client", ["client", "provider"]);
  if (mode === "push-to-talk" && turns === "provider") throw new Problem("With push-to-talk the app always ends the turn, so leave out --turns provider.");
  return {
    candidate,
    character,
    voice: oneOf("--voice", values.voice ?? candidate.default_voice[character], candidate.voices.map((v) => v.id)),
    mode,
    turns,
    silence_ms: mode === "push-to-talk" ? 0 : values.silence === undefined ? setup.defaults.silence_ms : wholeNumber("--silence", values.silence, 0, 10_000),
    address: setup.defaults.address,
    from: oneOf("--from", values.from ?? "server", ["server", "pc", "test"]),
  };
}

/** The relay or the model refused to start a session. */
export class NotOpened extends Problem {
  readonly error: ProviderError;

  constructor(error: ProviderError) {
    super(error.message);
    this.error = error;
  }
}

/** No later attempt can succeed until a person has put the key or the credit right. */
export const isHopeless = (error: ProviderError): boolean => error.kind === "auth" || error.kind === "quota";

/** One session with a model, at the pace of a person. */
export class Talk {
  readonly #driver: LabDriver;
  readonly #choice: Choice;
  #fault: ProviderError | null = null;
  #closedReason = "";

  private constructor(lab: Lab, choice: Choice) {
    this.#choice = choice;
    this.#driver = new LabDriver({ openSocket: () => lab.openSocket(), onEvent: (event) => this.#follow(event) });
  }

  /** With a test id, the pretend PC gives that command's prepared answers. */
  static async open(lab: Lab, choice: Choice, test_id?: string): Promise<Talk> {
    const talk = new Talk(lab, choice);
    const { candidate, character, voice, turns, silence_ms, address } = choice;
    try {
      await talk.#driver.open({ candidate: candidate.id, character, voice, turns, silence_ms, address, ...(test_id === undefined ? {} : { test_id }) });
      return talk;
    } catch (error) {
      throw new NotOpened(talk.#fault ?? { kind: "network", code: "not_opened", message: (error as Error).message, fatal: true });
    }
  }

  /** Why the session ended by itself, or null while it is alive. */
  get lost(): ProviderError | null {
    if (!this.#driver.closed) return null;
    return this.#fault?.fatal ? this.#fault : { kind: "network", code: "closed", message: this.#closedReason, fatal: true };
  }

  /**
   * Plays a recording and returns the finished turn. With `talkOverAfterMs` the reply is talked over
   * once that much of it has been heard.
   */
  say(clip: Clip, test_id: string, talkOverAfterMs?: number): Promise<TurnRecord> {
    const { mode, silence_ms, turns } = this.#choice;
    const talkOver = talkOverAfterMs === undefined ? {} : { interrupt_after_ms: talkOverAfterMs };
    return this.#driver.speak({ test_id, attempt: 1, clip, mode, silence_ms, turns, ...talkOver });
  }

  /** Lets the reply play to its end, as it would for a person, and then a pause. */
  async listen(record: TurnRecord, pauseMs: number, signal: AbortSignal): Promise<void> {
    await sleep(this.#driver.playingMs + pauseMs, undefined, { signal }).catch(() => {});
    if (this.lost && !record.errors.some((e) => e.fatal)) record.errors.push(this.lost);
  }

  close(): void {
    this.#driver.close();
  }

  #follow(event: DriverEvent): void {
    if (event.type === "error") this.#fault = event.error;
    else if (event.type === "closed") this.#closedReason = event.reason;
  }
}

/** The result of a turn that never started, because the session did not open. */
export const failedTurn = (test_id: string, error: ProviderError): TurnRecord => ({
  test_id,
  attempt: 1,
  heard: "",
  said: "",
  calls: [],
  timings: {
    silence_wait_ms: null, reply_ms: null, reply_after_end_ms: null, tool_call_ms: null, tool_call_after_end_ms: null,
    model_stop_ms: null, playback_stop_ms: null,
  },
  user_seconds: 0,
  assistant_seconds: 0,
  usage: [],
  cost_usd: 0,
  connect_ms: null,
  errors: [error],
  verdict: null,
});

/** An empty result file. */
export function newRun(choice: Choice, about: Pick<RunFile, "kind" | "script" | "recordings" | "together">, name: string = about.kind): RunFile {
  const startedAt = new Date();
  const started_at = startedAt.toISOString();
  const { candidate, voice, character, turns, mode, silence_ms, from } = choice;
  return {
    version: 1,
    id: runId(startedAt, name, candidate.id),
    ...about,
    candidate: candidate.id,
    model: candidate.model,
    voice,
    character,
    turns,
    mode,
    silence_ms,
    measured_from: from,
    started_at,
    ended_at: started_at,
    records: [],
  };
}

export function addTurn(run: RunFile, record: TurnRecord): void {
  run.records.push(record);
  run.ended_at = new Date().toISOString();
}

/** What a run has cost so far, for the person who watches the budget. */
export const money = (run: RunFile, setup: SetupReply): string =>
  inr(toInr(run.records.reduce((sum, r) => sum + r.cost_usd, 0), setup.prices));

/** How quickly the model answered in one run. */
export function timesTable({ reply, command, model_stop }: CandidateSummary, mode: RunFile["mode"]): string {
  const way = mode === "push-to-talk" ? "push_to_talk" : "hands_free";
  const row = (name: string, { n, median, p95 }: Stat): string[] => [name, String(n), seconds(median), seconds(p95)];
  return table(["Time", "Turns", "Median", "95%"], [
    row("First sound, from the last word", reply[way]),
    ...(reply.answer ? [row("The answer itself, after ready-made first words", reply.answer[way])] : []),
    ...(way === "hands_free" ? [row("First sound, when nothing had to be done", reply.only_talk)] : []),
    row("First sound, from the end of the turn", reply.after_end),
    row("First tool call, from the last word", command[way]),
    row("First tool call, from the end of the turn", command.after_end),
    ...(model_stop.n > 0 ? [row("Until the model stopped", model_stop)] : []),
  ]);
}

/** One turn in one line: ids, times, money and errors, but nothing that was said (spec 5.5). */
export function turnLine(record: TurnRecord, setup: SetupReply, width: number): string {
  const { verdict, timings, errors } = record;
  const result = verdict ? (!verdict.pass ? "wrong" : verdict.needs_ear ? "your ear" : "right") : errors.length > 0 ? "error" : "done";
  const cells = [
    record.test_id.padEnd(width), result.padEnd(8), `reply ${seconds(timings.reply_ms).padEnd(7)}`, `call ${seconds(timings.tool_call_ms).padEnd(7)}`,
    ...(timings.model_stop_ms === null ? [] : [`stopped ${seconds(timings.model_stop_ms)}`]),
    inr(toInr(record.cost_usd, setup.prices), 3),
  ];
  const why = verdict?.reasons.length ? verdict.reasons : errors.map((e) => `${e.kind}: ${e.message}`);
  return [`  ${cells.join("  ")}`, ...why.map((reason) => `      ${reason}`)].join("\n");
}
