import type { Log } from "../lib/log.ts";
import type { UsageBook } from "../usage/usage.ts";
import { readVoiceSettings, STANDARD_VOICE, type VoiceSettings } from "./settings.ts";
import { type Company, createProvider, createVoices, type Switch, type Voices } from "./voices.ts";
import type { VoiceProvider } from "./provider.ts";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The standard, with what the owner has changed. A list takes the place of the whole list. */
export const withChanges = (standard: unknown, changes: unknown): unknown => {
  if (!isObject(standard) || !isObject(changes)) return changes === undefined ? standard : changes;
  return Object.fromEntries([...new Set([...Object.keys(standard), ...Object.keys(changes)])].map((key) => [key, withChanges(standard[key], changes[key])]));
};

export interface StartParts {
  /** What differs from the standard: the row "voice" in the table of settings. */
  changes: unknown;
  keys: Partial<Record<Company, string>>;
  log: Log;
  usage: Pick<UsageBook, "writeCost">;
  onSwitch?: (change: Switch) => void;
  /** The changes in the database are wrong, and what is wrong with them. The voice then speaks with the standard settings. */
  onWrongSettings?: (what: string) => void;
  onDown?: (provider: string, because: string, silent: boolean) => void;
  /** Other addresses than those of the companies. Only the tests have some. */
  addresses?: Partial<Record<Company, string>>;
}

/** A slip in the settings must not keep the whole server from starting. */
const settingsWith = (changes: unknown, onWrong: (what: string) => void): VoiceSettings => {
  try {
    return readVoiceSettings(withChanges(STANDARD_VOICE, changes));
  } catch (error) {
    onWrong((error as Error).message);
    return STANDARD_VOICE;
  }
};

/** Puts together the voices that this server has keys for (8.6, 8.7). Without a key for the main one, nobody can speak. */
export const startVoices = ({ changes, keys, log, usage, onSwitch, onDown, onWrongSettings, addresses = {} }: StartParts): Voices | undefined => {
  const settings = settingsWith(changes, (what) => {
    log.error({}, "voice.settings_wrong");
    onWrongSettings?.(what);
  });
  const provider = (company: string): VoiceProvider | undefined => {
    const [name, key] = [company as Company, keys[company as Company]];
    if (!key) return undefined;
    const url = addresses[name];
    return createProvider(name, settings, { key, ...(url ? { url } : {}) }, {
      log, spent: (used) => void usage.writeCost(undefined, undefined, "service", company, used).catch((err: unknown) => log.error({ err }, "usage.not_written")),
    });
  };
  const main = provider(settings.main);
  if (!main) {
    log.warn({}, "voice.no_key");
    return undefined;
  }
  const voices = createVoices({ main, reserve: settings.reserve ? provider(settings.reserve) : undefined, settings, log, ...(onSwitch ? { onSwitch } : {}), ...(onDown ? { onDown } : {}) });
  voices.start();
  return voices;
};
