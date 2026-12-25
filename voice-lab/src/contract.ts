/**
 * The shapes every part of the voice lab agrees on: the voice provider interface of spec 8.6,
 * the messages between the page and the relay, and the files that hold results.
 *
 * Nothing here runs. Both the browser page and the relay import it.
 */
import type { ActionResult, ParamSchema } from "./content/types.ts";

// ---------------------------------------------------------------------------------------------
// Voice providers (spec 8.6)
// ---------------------------------------------------------------------------------------------

export interface AudioFormat {
  encoding: "pcm16";
  sampleRate: number;
  channels: 1;
}
/** What the page sends: 16 kHz mono, 16-bit, little-endian (spec 8.1). */
export const INPUT_FORMAT: AudioFormat = { encoding: "pcm16", sampleRate: 16_000, channels: 1 };
/** What the page plays. All three candidates speak at 24 kHz, except HeyGen's voices, which the chain converts. */
export const OUTPUT_FORMAT: AudioFormat = { encoding: "pcm16", sampleRate: 24_000, channels: 1 };
/** One frame of microphone audio: 20 ms, 640 bytes at 16 kHz. */
export const FRAME_MS = 20;

export interface ToolDefinition {
  /** With underscores: `app_open`. */
  name: string;
  description: string;
  parameters: ParamSchema;
}

export interface ToolCall {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Set when the model sent arguments that are not valid JSON. `arguments` is then empty. */
  invalidArguments?: string;
}

export type ToolResult = ActionResult;

export type ErrorKind =
  | "auth" | "quota" | "rate_limit" | "timeout" | "network" | "protocol" | "refused" | "other";

export interface ProviderError {
  kind: ErrorKind;
  /** The provider's own code where there is one. */
  code: string;
  /** Plain English. Never contains keys, audio or what was said. */
  message: string;
  /** True when the session cannot go on. */
  fatal: boolean;
}

export interface ProviderHealth {
  ok: boolean;
  detail: string;
}

/** What one billed call to a model used, in the provider's own numbers. */
export interface ProviderUsage {
  /** The key in `prices.json`. */
  model: string;
  /** Tokens. Audio, text and image are counted apart because they are priced apart. */
  input: { text: number; audio: number; image: number; cached_text: number; cached_audio: number };
  output: { text: number; audio: number };
  /** For speech-to-text priced by time. */
  audio_seconds?: number;
  /** For text-to-speech priced by length. */
  characters?: number;
  /** When the provider reports the money itself, it wins over the price table. */
  reported_cost_usd?: number;
  /** True when the provider gave no numbers, for example after a cancelled reply. */
  estimated?: boolean;
}

export type TurnDetection = "client" | "provider";

export interface VoiceSessionOptions {
  /** The rules and the character. */
  instructions: string;
  /** What changes from one conversation to the next: the time, the PC, what is remembered. It comes after the instructions. */
  context?: string;
  /** The provider's own voice id. */
  voice: string;
  tools: ToolDefinition[];
  inputFormat: AudioFormat;
  outputFormat: AudioFormat;
  /** `client`: the app says when the user has finished. `provider`: the model decides. */
  turnDetection: TurnDetection;
  /** With `provider`: how much silence ends a turn, where the provider allows it to be set. */
  silenceMs?: number;
  /** How the assistant addresses the user, for what is spoken beforehand. Empty for no form of address. */
  address?: string;
}

/** For a model that takes its instructions in one piece. */
export const wholePrompt = ({ instructions, context }: Pick<VoiceSessionOptions, "instructions" | "context">): string =>
  context ? `${instructions}\n\n${context}` : instructions;

export interface VoiceProvider {
  id: string;
  /** Fails with an `Error` that also has the fields of a `ProviderError`, or with a plain one. */
  connect(options: VoiceSessionOptions): Promise<VoiceSession>;
  health(): Promise<ProviderHealth>;
}

export interface VoiceSessionEvents {
  /** The assistant's speech, in `outputFormat`. */
  audio: [frame: Uint8Array];
  /**
   * `text` is the whole transcript of the current sentence or turn so far, not the newest piece.
   * `final` is true once, when it will not change again. What the user said can come after
   * `turn-end`, because some providers write it down in a step of its own.
   */
  "user-transcript": [text: string, final: boolean];
  "assistant-transcript": [text: string, final: boolean];
  /** Fired as soon as the arguments are complete, before the model's reply has ended. */
  "tool-call": [call: ToolCall];
  /** The assistant has finished and is not waiting for a tool result. Also after an interruption. */
  "turn-end": [];
  /**
   * Once for every billed call to a model, so at least twice in a turn with a tool call. Only Google
   * adds up the whole turn. It can come after `turn-end`.
   */
  usage: [usage: ProviderUsage];
  error: [error: ProviderError];
  /**
   * Added for the voice test: the model has said that it stopped the reply that was cancelled. `turn-end`
   * follows. It comes alone when the model says nothing.
   */
  interrupted: [];
  /** Added for the voice test: the sound that comes next was spoken beforehand and lasts this long. The answer itself follows it. */
  "first-words": [ms: number];
  /** Added for the voice test: the provider ended the session. */
  closed: [reason: string];
}

export interface VoiceSession {
  sendAudio(frame: Uint8Array): void;
  /** With `client` turn detection: the user has finished, answer now. */
  commitUserTurn(): void;
  /** Typed input inside a voice session. */
  sendText(text: string): void;
  sendToolResult(callId: string, result: ToolResult): void;
  /**
   * The user talked over the reply after hearing this much of it. When the reply has already ended,
   * there is nothing to stop, and no event follows.
   */
  cancelReply(heardMs: number): void;
  updateContext(text: string): void;
  close(): Promise<void>;
  on<E extends keyof VoiceSessionEvents>(event: E, cb: (...args: VoiceSessionEvents[E]) => void): void;
}

// ---------------------------------------------------------------------------------------------
// Configuration files
// ---------------------------------------------------------------------------------------------

export type Character = "sterling" | "vesper";

export interface VoiceChoice {
  /** The provider's own id, exactly as it wants it. */
  id: string;
  /** The character it might suit. */
  suits: Character | "either";
  /** What the provider says about it, in a few words. */
  note: string;
  /** For a voice that reads Hindi only in its own script. Without it, the model writes Roman letters (spec 7.3). */
  hindi_script?: "Devanagari";
}

/** `candidates.json`: what is being tested (spec 6.3). */
export interface Candidate {
  /** `qwen-realtime`, `gemini-live`, `backup-chain`, `qwen-direct` or `mock`. */
  id: string;
  /** A, B or C as in spec 6.3. D is A without OpenRouter in between. */
  letter: string;
  name: string;
  /** The model id sent to the provider, and the key in `prices.json`. */
  model: string;
  /** Environment variables that must be set on the relay. */
  needs: string[];
  /** Left out of every list until its variables are set. */
  optional?: boolean;
  voices: VoiceChoice[];
  default_voice: Record<Character, string>;
  /** Settings only this provider understands. */
  options: Record<string, unknown>;
}

/** `prices.json`. Dollars per million tokens unless the name says otherwise. */
export interface ModelPrice {
  input_text?: number;
  input_audio?: number;
  input_image?: number;
  cached_text?: number;
  cached_audio?: number;
  output_text?: number;
  output_audio?: number;
  per_audio_second?: number;
  per_million_characters?: number;
  source: string;
  checked: string;
  /** Free text, for example a price change that is already announced. */
  note?: string;
}
export interface PriceTable {
  usd_inr: { rate: number; date: string; source: string };
  models: Record<string, ModelPrice>;
}

// ---------------------------------------------------------------------------------------------
// Page <-> relay, over one WebSocket at /lab
//
// JSON text messages carry control. Binary messages carry raw audio with no header:
// page to relay in INPUT_FORMAT, relay to page in OUTPUT_FORMAT.
// ---------------------------------------------------------------------------------------------

export interface OpenMessage {
  type: "open";
  candidate: string;
  character: Character;
  voice: string;
  turns: TurnDetection;
  silence_ms: number;
  /** How the assistant addresses the user. Empty for none. */
  address: string;
  /** With the id of a command, the pretend actions give its prepared answers. */
  test_id?: string;
}
export type ClientMessage =
  | OpenMessage
  /** The user has started a turn. Audio frames follow. With the id of a command, its prepared answers count from here on. */
  | { type: "speech.start"; test_id?: string }
  /** The user has finished. Only with `client` turn detection. */
  | { type: "speech.end" }
  /** The user talked over the assistant. The page has already stopped its own playback. */
  | { type: "interrupt"; heard_ms: number }
  | { type: "text"; text: string }
  | { type: "close" };

export type RelayMessage =
  | { type: "ready"; candidate: string; model: string; voice: string; connect_ms: number }
  | { type: "caption"; who: "user" | "assistant"; text: string; final: boolean }
  /** Sent the moment the relay has the call, so the page can time it. */
  | { type: "tool.call"; call_id: string; action: string; args: Record<string, unknown> }
  | { type: "tool.result"; call_id: string; action: string; result: ActionResult; took_ms: number }
  | { type: "usage"; usage: ProviderUsage; cost_usd: number }
  | { type: "interrupted" }
  /** The next sound was spoken beforehand and lasts this long. The answer itself follows it. */
  | { type: "first.words"; ms: number }
  /** Ends the one turn that is running. After an interruption, the next turn has to wait for it. */
  | { type: "turn.end" }
  | { type: "error"; error: ProviderError }
  | { type: "closed"; reason: string };

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

/**
 * All times are in milliseconds on the clock of the machine running the page or the batch runner.
 * "Last sound" is when the user really stopped speaking. "End" is when the app decided so and told
 * the model. Both are kept because the spec does not say which one its targets start from.
 */
export interface TurnTimings {
  /** Last sound to end: the silence wait. 0 for push-to-talk. */
  silence_wait_ms: number | null;
  /** Last sound to the first moment of the reply that can be heard at the PC. */
  reply_ms: number | null;
  /** End to that moment: network and model only. */
  reply_after_end_ms: number | null;
  /** Last sound to the first moment of the answer itself, when ready-made words came before it. Left out otherwise. */
  answer_ms?: number | null;
  /** Last sound to the first tool call at the PC. */
  tool_call_ms: number | null;
  tool_call_after_end_ms: number | null;
  /**
   * The model is told that the user talks over it, to its word that it has stopped. Null when it did
   * not say so, or had nothing to stop: no sound had come yet, or the whole reply was here already.
   */
  model_stop_ms: number | null;
  /** The user's first sound over the assistant, to silence from the speakers. Live talk only. */
  playback_stop_ms: number | null;
}

export interface MadeCall {
  action: string;
  args: Record<string, unknown>;
  /** Last sound to this call. */
  at_ms: number;
  result_code: string;
}

export interface Verdict {
  pass: boolean;
  /** Short reasons, empty when it passed. */
  reasons: string[];
  /** Chit-chat that called a tool. */
  false_action: boolean;
  /** The words need a person to judge them, for example whether a refusal was polite and true. */
  needs_ear: boolean;
}

export interface TurnRecord {
  /** The command id, or the line number of a scripted session. */
  test_id: string;
  attempt: number;
  /** What the model understood. */
  heard: string;
  /** What the assistant said. */
  said: string;
  calls: MadeCall[];
  timings: TurnTimings;
  user_seconds: number;
  /** Without ready-made words, which cost nothing. */
  assistant_seconds: number;
  usage: ProviderUsage[];
  cost_usd: number;
  connect_ms: number | null;
  errors: ProviderError[];
  verdict: Verdict | null;
}

export type RunKind = "commands" | "cost" | "soak" | "talk";
export type RecordingSet = "clean" | "noise";

export interface RunFile {
  version: 1;
  id: string;
  kind: RunKind;
  /** For cost runs: `commands`, `chat` or `long` (the three scripted sessions of spec 6.5). */
  script?: string;
  candidate: string;
  model: string;
  voice: string;
  character: Character;
  turns: TurnDetection;
  /** `hands-free` waits for silence; `push-to-talk` ends the turn at the last sound. */
  mode: "hands-free" | "push-to-talk";
  silence_ms: number;
  /** How many commands of the test set shared one conversation. Left out when each had its own. */
  together?: number;
  recordings: RecordingSet | "synthetic" | "live";
  /** Where the clock was: on the owner's PC, on the server, or an automatic test. */
  measured_from: "pc" | "server" | "test";
  started_at: string;
  ended_at: string;
  records: TurnRecord[];
}

/** One rating by the owner, 1 to 5 (spec 6.5). */
export interface Rating {
  at: string;
  candidate: string;
  voice: string;
  character: Character;
  /** `understanding` and `natural` together make the Hinglish score. `voice` rates the voice itself. */
  question: "understanding" | "natural" | "voice";
  score: 1 | 2 | 3 | 4 | 5;
  note: string;
}

/** Kept beside each recording as `<id>.json`. */
export interface RecordingLabel {
  id: string;
  duration_ms: number;
  speech_start_ms: number;
  speech_end_ms: number;
  /** Loudest sample and background level, in decibels below full scale. */
  peak_db: number;
  noise_db: number;
  recorded_at: string;
  labelled_by: "level" | "silero";
}

// ---------------------------------------------------------------------------------------------
// HTTP, under /api. JSON unless noted. Everything except login and health needs the login cookie.
// Every refusal is { error }, with words for the owner.
//
//   GET    /api/health                      { ok: true }
//   POST   /api/login                       { password } -> 204, or 401, or 429 after repeated failures
//   POST   /api/logout                      204
//   GET    /api/setup                       SetupReply
//   GET    /api/recordings                  RecordingInfo[]
//   GET    /api/recordings/:set/:id.wav     audio/wav
//   PUT    /api/recordings/:set/:id.wav     audio/wav, 16 kHz mono 16-bit, replaces what was there and its label
//   PUT    /api/recordings/:set/:id.json    RecordingLabel
//   DELETE /api/recordings/:set/:id         204
//   GET    /api/runs                        RunInfo[], newest first
//   GET    /api/runs/:id                    RunFile
//   POST   /api/runs                        RunFile -> 201 RunInfo. The same id replaces the old one
//   GET    /api/ratings                     Rating[]
//   POST   /api/ratings                     Rating -> 201
//   GET    /api/clips                       ClipInfo[]
//   POST   /api/clips?candidate=&voice=&character=&said=   audio/wav -> 201 ClipInfo
//   GET    /api/clips/:id.wav               audio/wav
//   GET    /api/backup.zip                  application/zip: everything the lab has stored
// ---------------------------------------------------------------------------------------------

export interface CandidateStatus extends Candidate {
  /** Every variable it needs is set on the relay. Says nothing about whether the key works. */
  ready: boolean;
  missing: string[];
}

export interface SetupReply {
  candidates: CandidateStatus[];
  commands: import("./content/types.ts").CommandSet;
  prices: PriceTable;
  defaults: { silence_ms: number; address: string };
}

export interface RecordingInfo {
  set: RecordingSet;
  id: string;
  /** Null until the recording has been labelled. */
  label: RecordingLabel | null;
}

export type RunInfo = Omit<RunFile, "records"> & { turns_done: number; passed: number; judged: number };

export interface ClipInfo {
  id: string;
  candidate: string;
  voice: string;
  character: Character;
  said: string;
  at: string;
  seconds: number;
}
