import type { Acting } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";

/** Settings of the whole server, which the owner can change without a new version (5.4). */
export interface Settings {
  min_app_version: string;
  features: Record<string, boolean>;
  device_moves_in_30_days: number;
  /** How a conversation goes on and ends (7.7, 8.3, 8.4). */
  conversation: {
    /** So much silence ends what the user says. */
    silence_ms: number;
    /** So long the microphone stays open after a reply. */
    follow_up_ms: number;
    /** Nobody has said anything for this long: the conversation is put aside, with a summary. */
    cooling_ms: number;
    /** For this long, a new conversation still knows what was said in the last one. */
    remember_hours: number;
    /** When what was said has grown to this many tokens, the older part becomes a summary. */
    history_tokens: number;
    /** Nobody speaks longer than this without a pause. What comes after it is not heard. */
    longest_speech_ms: number;
    /** So long the first greeting of a day waits for the weather and the headline (7.4). What comes later is left out. */
    greeting_waits_ms: number;
  };
  /** Limits for the actions on the PC (10.3). */
  acting: Acting;
  money: {
    inr_for_a_dollar: number;
    /** The day of that rate. */
    checked: string;
    /** What a provider takes on top, for example for paying in. 0.055 is 5.5 percent. */
    fees: Record<string, number>;
    /** What all users together may cost in a day (12.12), and what one of them may. */
    cap_a_day_inr: number;
    cap_a_user_a_day_inr: number;
  };
  /** Which voice speaks, and how. Read by src/voice/settings.ts, which checks it. */
  voice: unknown;
  /** What differs for the models that help with an action. Read by src/actions/helper-settings.ts, which checks it. */
  helpers?: unknown;
  /** What differs for longer tasks. Read by src/tasks/settings.ts, which checks it. */
  tasks?: unknown;
}

/** As the migrations have set them. They count where a row of the table leaves something out, or holds what can't be. */
const STANDARD: Pick<Settings, "conversation" | "money" | "acting"> = {
  conversation: { silence_ms: 600, follow_up_ms: 8_000, cooling_ms: 60_000, remember_hours: 12, history_tokens: 4_000, longest_speech_ms: 60_000, greeting_waits_ms: 3_500 },
  money: { inr_for_a_dollar: 92.86, checked: "2026-12-24", fees: { openrouter: 0.055 }, cap_a_day_inr: 500, cap_a_user_a_day_inr: 100 },
  // No row of the table holds these until the owner changes one.
  acting: { delete_at_most: 200, read_megabytes: 20, read_pages: 50, read_words: 30_000, picture_side: 1_568, large_picture_side: 2_560 },
};
/** Without a last good value, for example right after a new start. */
const SINGLE = { min_app_version: "0.0.0", device_moves_in_30_days: 3 };
/** What the apps take (shared/protocol). Everything else only has to be a whole number. */
const LIMITS: Record<string, [least: number, most: number]> = {
  silence_ms: [100, 5_000], follow_up_ms: [0, 60_000], greeting_waits_ms: [0, 20_000],
  delete_at_most: [1, 10_000], read_megabytes: [1, 200], read_pages: [1, 1_000], read_words: [100, 200_000], picture_side: [400, 8_000], large_picture_side: [400, 8_000],
};
const isWhole = (key: string, value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= (LIMITS[key]?.[0] ?? 1) && (value as number) <= (LIMITS[key]?.[1] ?? Infinity);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const FITS: Record<keyof typeof STANDARD, (key: string, value: unknown) => boolean> = {
  conversation: isWhole,
  acting: isWhole,
  money(key, value) {
    if (key === "checked") return typeof value === "string";
    if (value === 0 && key === "inr_for_a_dollar") return false; // everything would cost nothing
    return key === "fees" ? typeof value === "object" && value !== null && Object.values(value).every(isNumber) : isNumber(value);
  },
};

/**
 * Reads the settings, and keeps them for a short while so that not every request asks the database. A slip in one of them must
 * neither stop the conversations nor switch off the ceilings of money, so `onWrong` hears which ones do not count.
 */
export const createSettings = (database: Database, keepMs = 10_000, onWrong: (which: string) => void = () => {}): (() => Promise<Settings>) => {
  let known: { at: number; settings: Settings } | undefined;
  let told = "";
  return async () => {
    if (known && Date.now() - known.at < keepMs) return known.settings;
    const { rows } = await database.query<{ key: string; value: unknown }>("SELECT key, value FROM settings");
    const settings = Object.fromEntries(rows.map((row) => [row.key, row.value])) as unknown as Settings;
    const wrong: string[] = [];
    for (const row of ["conversation", "money", "acting"] as const) {
      const found: unknown = settings[row] ?? {};
      const isRow = typeof found === "object" && found !== null && !Array.isArray(found);
      const given = (isRow ? found : {}) as Record<string, unknown>;
      if (!isRow) wrong.push(row);
      // A name that nobody knows is a slip as well, and what was meant does not count.
      wrong.push(...Object.keys(given).filter((key) => !Object.hasOwn(STANDARD[row], key)).map((key) => `${row}.${key}`));
      const checked = Object.entries(STANDARD[row]).map(([key, usual]) => {
        if (given[key] === undefined || FITS[row](key, given[key])) return [key, given[key] ?? usual];
        wrong.push(`${row}.${key}`);
        return [key, usual];
      });
      Object.assign(settings, { [row]: Object.fromEntries(checked) as unknown });
    }
    for (const [key, fits] of [["min_app_version", (value: unknown) => typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value)], ["device_moves_in_30_days", (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0]] as const) {
      if (fits(settings[key])) continue;
      wrong.push(key);
      Object.assign(settings, { [key]: known?.settings[key] ?? SINGLE[key] });
    }
    // Every app reads these as yes or no. Anything else would keep all of them offline.
    const switches: unknown = settings.features;
    const isRow = typeof switches === "object" && switches !== null && !Array.isArray(switches);
    if (!isRow) wrong.push("features");
    const all = Object.entries(isRow ? switches : {});
    wrong.push(...all.filter(([, on]) => typeof on !== "boolean").map(([key]) => `features.${key}`));
    settings.features = Object.fromEntries(all.filter(([, on]) => typeof on === "boolean")) as Settings["features"];
    if (wrong.join() !== told) {
      told = wrong.join();
      if (told) onWrong(wrong.join(", "));
    }
    known = { at: Date.now(), settings };
    return settings;
  };
};
