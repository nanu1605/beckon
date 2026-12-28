import { Ajv } from "ajv";
import type { Character } from "../../../shared/generated/typescript/protocol.ts";
import type { FirstWords } from "./first-words.ts";

/**
 * How the voice is set up. It stands in the database, so the owner can change a model, a host, a voice or a time without a new
 * version (5.4). All times are milliseconds.
 */
export interface VoiceSettings {
  /** The company that speaks, and the one that takes over when it fails (8.7). Null for none. */
  main: string;
  reserve: string | null;
  companies: { openrouter: OpenRouterModels & Voices; together: TogetherModels & Voices };
  chain: Omit<ChainSettings, keyof Voices>;
  switching: SwitchSettings;
}

/** The name of each character's voice, as the company knows it. After a "~" comes another one for Hindi. */
interface Voices { voices: Record<Character, string> }

/** A list of hosts names all that may be asked. Another one may cost more, or keep what it is sent. */
export interface OpenRouterModels {
  /** `again` is asked when the first one brings nothing or fails. It is another model, because this one has a single host. */
  hear: Ears & { again?: Ears };
  /** `hosts` are asked in this order, and the second try begins with the next one. */
  think: { model: string; hosts?: string[]; effort?: string };
  /** `hindi_host` can blend two voices into one, which Hindi needs, and is quick. `host` is cheap, and speaks the English that nobody waits for. Each helps the other out. */
  speak: { model: string; host: string; hindi_host: string };
}
interface Ears {
  model: string;
  hosts?: string[];
  language?: string;
  /** Words and names that commands often hold. Without them, "What's on my screen?" was heard as "What's a nice green?". Only Azure takes them. */
  phrases?: string[];
}

export interface TogetherModels {
  /** `language` is "auto" or two letters. Without it, everything is taken for English. `hint` is an example of how the words are to be written. */
  hear: { model: string; language: string; hint: string };
  think: { model: string };
  speak: { model: string };
}

/** How the three steps work together. All but the voices is the same for every company. */
export interface ChainSettings extends Voices {
  /** The words are written down after a pause this long, in case the user has finished. */
  hear_after_ms: number;
  /** Spoken once beforehand, and played while the answer is being made. "{address}" stands for the form of address. An empty list says nothing. */
  first_words: FirstWords;
  /** What is said when the model claims for the second time to have done something that was not done (7.6). */
  not_done: { english: string; hindi: string };
  // An action with several uses names those that count: "reminders:create,cancel".
  /** Actions with nothing to report but that they have worked. The model writes that sentence at once, together with the call. */
  say_when_done: string[];
  /** Actions that find something out, which takes a moment. The user hears so at once. */
  looks_up: string[];
  patience: {
    connect_ms: number;
    hear: StepPatience;
    /** Until the first word. */
    think: StepPatience;
    /** Until the first sound. */
    speak: StepPatience;
    /** An answer that has begun may pause for this long. */
    silent_ms: number;
  };
  /** Hearing and speaking are only asked for in a health check when they have not worked for this long. They cost more than thinking. */
  trust_ms: number;
}

export interface StepPatience {
  /** When nothing has come by then, it is asked once more in parallel, and the first answer counts. */
  again_after_ms: number;
  /** When nothing has come by then either, the turn fails. */
  give_up_after_ms: number;
}

/** When the reserve takes over, and when it stops (8.7). */
export interface SwitchSettings {
  failures_in_a_row: number;
  /** An answer that begins later than this after the user's last word is slow. */
  slow_answer_ms: number;
  slow_in_a_row: number;
  check_ms: number;
  /** While the reserve speaks, the main one is asked this often. */
  retry_main_ms: number;
  /** It speaks again when it has been healthy for this long. */
  healthy_for_ms: number;
}

const TEXT = { type: "string", minLength: 1 };
const TEXTS = { type: "array", items: TEXT, minItems: 1 };
const NAME = { type: "string", pattern: "^[a-z][a-z0-9_-]{0,39}$" };
const MS = { type: "integer", minimum: 1, maximum: 3_600_000 };
const COUNT = { type: "integer", minimum: 1, maximum: 100 };
/** Every part is needed, unless its name is among the optional ones. Nothing else may be there. */
const parts = (properties: Record<string, object>, optional: string[] = []): object =>
  ({ type: "object", properties, required: Object.keys(properties).filter((name) => !optional.includes(name)), additionalProperties: false });
/** Only the form of address may stand in braces. */
const PHRASE = { type: "string", minLength: 1, pattern: "^([^{}]|\\{address\\})+$" };
const PHRASES = parts(Object.fromEntries(["request", "question", "personal", "talk", "go_on", "look_up", "thanks", "approval"].map((kind) => [kind, { type: "array", items: PHRASE }])));
const STEP = parts({ again_after_ms: MS, give_up_after_ms: MS });
const VOICE = { type: "string", pattern: "^[\\w.-]+(~[\\w.()+-]+)?$" };

const VOICES = parts({ sterling: VOICE, vesper: VOICE });
const EARS = { model: TEXT, hosts: TEXTS, language: { type: "string", pattern: "^[a-z]{2}$" }, phrases: { ...TEXTS, maxItems: 500 } };

const check = new Ajv({ allErrors: true }).compile<VoiceSettings>(parts({
  main: NAME,
  reserve: { ...NAME, type: ["string", "null"] },
  companies: parts({
    openrouter: parts({
      voices: VOICES,
      hear: parts({ ...EARS, again: parts(EARS, ["hosts", "language", "phrases"]) }, ["hosts", "language", "phrases", "again"]),
      think: parts({ model: TEXT, hosts: TEXTS, effort: TEXT }, ["hosts", "effort"]),
      speak: parts({ model: TEXT, host: TEXT, hindi_host: TEXT }),
    }),
    together: parts({ voices: VOICES, hear: parts({ model: TEXT, language: { type: "string", pattern: "^(auto|[a-z]{2})$" }, hint: TEXT }), think: parts({ model: TEXT }), speak: parts({ model: TEXT }) }),
  }),
  chain: parts({
    hear_after_ms: MS,
    first_words: parts({ english: PHRASES, hindi: PHRASES }),
    not_done: parts({ english: PHRASE, hindi: PHRASE }),
    say_when_done: { type: "array", items: TEXT },
    looks_up: { type: "array", items: TEXT },
    patience: parts({ connect_ms: MS, hear: STEP, think: STEP, speak: STEP, silent_ms: MS }),
    trust_ms: MS,
  }),
  switching: parts({ failures_in_a_row: COUNT, slow_answer_ms: MS, slow_in_a_row: COUNT, check_ms: MS, retry_main_ms: MS, healthy_for_ms: MS }),
}));

/** Checks what stands in the database. An error says which part of it is wrong. */
export const readVoiceSettings = (value: unknown): VoiceSettings => {
  const wrong: string[] = [];
  const at = (path: string): string => `voice${path.replaceAll("/", ".")}`;
  if (check(value)) {
    const { main, reserve, companies, chain: { patience } } = value;
    for (const [part, name] of [["main", main], ["reserve", reserve]] as const) if (name !== null && !Object.hasOwn(companies, name)) wrong.push(`voice.${part} is "${name}", which voice.companies does not have`);
    if (main === reserve) wrong.push("voice.reserve is the same company as voice.main");
    for (const step of ["hear", "think", "speak"] as const) if (patience[step].again_after_ms >= patience[step].give_up_after_ms) wrong.push(`voice.chain.patience.${step} gives up before it asks again`);
  } else {
    for (const { instancePath, keyword, params, message } of check.errors ?? []) {
      wrong.push(keyword === "additionalProperties" ? `${at(instancePath)}.${String(params["additionalProperty"])} is not known` : keyword === "required" ? `${at(instancePath)}.${String(params["missingProperty"])} is missing` : `${at(instancePath)} ${message}`);
    }
  }
  if (wrong.length > 0) throw new Error(`The settings of the voice are wrong: ${wrong.join("; ")}`);
  return value as VoiceSettings;
};

/**
 * George and Isabella. For Hindi, each is blended with a voice from India, whose name comes first and so decides the language.
 * With a tenth of it they still sound like themselves. Isabella's त and ठ get clear only from five tenths on, but then she is somebody else.
 */
const GEORGE_AND_ISABELLA = { sterling: "bm_george~hm_omega(1)+bm_george(9)", vesper: "bf_isabella~hf_alpha(1)+bf_isabella(9)" };

/**
 * Tried with all 118 recordings of Phase 0 and with 52 sentences that sound alike, such as "What's the weather in Delhi?". Names came out in
 * their own letters, two sentences no longer in those of Gujarati and Punjabi, and nothing was bent.
 */
const OFTEN_SAID = [
  "my screen", "screenshot", "Chrome", "Notepad", "Paint", "Excel", "Word", "PowerPoint", "Outlook", "Gmail", "WhatsApp", "YouTube", "Spotify", "VS Code", "Photoshop", "File Explorer", "Task Manager", "Windows",
  "Downloads", "Documents", "Desktop", "Recycle Bin", "PDF", "PC", "RAM", "Wi-Fi", "Bluetooth", "volume", "brightness", "clipboard", "reminder", "timer", "alarm", "routine",
];

/** What was chosen and measured in Phase 0 and at the beginning of Phase 2 (docs/decisions/0002, 0004 and 0010). */
export const STANDARD_VOICE: VoiceSettings = {
  main: "openrouter",
  reserve: "together",
  companies: {
    openrouter: {
      voices: GEORGE_AND_ISABELLA,
      hear: { model: "microsoft/mai-transcribe-2.5", hosts: ["azure"], phrases: OFTEN_SAID, again: { model: "mistralai/voxtral-small-24b-2507-stt", hosts: ["deepinfra"] } },
      think: { model: "deepseek/deepseek-v4.1-flash", hosts: ["inference-net", "deepinfra", "coreweave"], effort: "none" },
      speak: { model: "hexgrad/kokoro-82m", host: "deepinfra", hindi_host: "together" },
    },
    together: {
      voices: GEORGE_AND_ISABELLA,
      // Without an example of mixed writing, Whisper took short English sentences for Welsh. It holds no order, because it can come back.
      hear: { model: "openai/whisper-large-v3", language: "auto", hint: "हाँ, ठीक है। मैं laptop पर काम कर रहा हूँ, and my phone is on the desk. आज meeting थी, and it went well." },
      think: { model: "deepseek-ai/DeepSeek-V4.1-Flash" },
      speak: { model: "hexgrad/Kokoro-82M" },
    },
  },
  chain: {
    hear_after_ms: 160,
    first_words: {
      english: {
        question: ["One moment, {address}.", "Just a moment, {address}."],
        talk: ["I see, {address}."],
        personal: ["Well, {address}."],
        request: ["Yes, {address}."],
        go_on: ["All right, {address}."],
        look_up: ["I'm checking now."],
        thanks: ["My pleasure, {address}.", "You're welcome, {address}."],
        approval: ["That needs your approval first."],
      },
      hindi: {
        question: ["एक पल, {address}।", "बस एक पल, {address}।"],
        talk: ["अच्छा, {address}।"], // "जी अच्छा" takes an order, and would be wrong after "आज mood बहुत खराब है"
        personal: ["देखिए, {address}।"],
        request: ["जी, {address}।"],
        go_on: ["ठीक है, {address}।"],
        look_up: ["अभी देखते हैं।"],
        thanks: ["कोई बात नहीं, {address}।", "आपका स्वागत है, {address}।"],
        approval: ["इसके लिए पहले आपकी approval चाहिए।"],
      },
    },
    not_done: { english: "I'm afraid I haven't been able to do that, {address}.", hindi: "माफ़ कीजिए {address}, यह मुझसे नहीं हो पाया।" },
    say_when_done: [
      "app.open", "app.close", "app.switch", "app.minimise", "system.volume", "system.media", "system.brightness", "system.bluetooth", "system.lock", "system.screenshot", "files.open",
      "files.new_folder", "create.spreadsheet", "create.document", "create.note", "create.email_draft", "web.open", "type_text", "reminders:create,cancel,snooze", "memory:remember,forget",
      "phone.send_screenshot", "phone.send_file",
    ],
    looks_up: ["files.find", "files.read", "web.live_answer", "screen.explain", "clipboard:read", "pc.status", "pc.slow"],
    patience: {
      connect_ms: 5_000,
      // From as far away as Mumbai, 19 of 20 have begun to answer after 1.05, 0.96 and 0.78 seconds.
      hear: { again_after_ms: 1_000, give_up_after_ms: 8_000 },
      think: { again_after_ms: 1_200, give_up_after_ms: 9_000 },
      speak: { again_after_ms: 1_000, give_up_after_ms: 8_000 },
      silent_ms: 8_000,
    },
    trust_ms: 300_000,
  },
  switching: { failures_in_a_row: 2, slow_answer_ms: 6_000, slow_in_a_row: 3, check_ms: 30_000, retry_main_ms: 120_000, healthy_for_ms: 300_000 },
};
