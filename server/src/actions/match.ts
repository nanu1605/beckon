import { romanise } from "../lib/romanise.ts";

/**
 * Finds what the user means among things that have a text: "cancel the bank reminder" means "Call the bank". The words can
 * stand in another order, and in Hindi or in Roman letters.
 */

/** Words that say nothing about which one is meant. */
const EMPTY = new Set((
  "the a an my to of for at on in and is about that this it one s reminder reminders timer timers alarm alarms note routine routines please " +
  "wala wali wale ka ki ke ko se mein me hai mera meri mere jo woh wo yeh ye").split(" "));
const wordsOf = (text: string): string[] => romanise(text).normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
/** "birthdays" and "birthday", "meeting" and "meetings". Short words have to be the same. */
const same = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** The words by which one is told from another. `empty` are more words that say nothing where this is asked. */
export const tellingWords = (text: string, empty: string[] = []): string[] => {
  const words = wordsOf(text);
  const some = words.filter((word) => !EMPTY.has(word) && !empty.includes(word));
  return some.length > 0 ? some : words.filter((word) => !EMPTY.has(word));
};

export interface Found<T> {
  /** All the words fit. More than one means that the user has to choose. */
  sure: T[];
  /** Nothing fits as a whole, and these come nearest. Something that comes near is not what was meant, so the user is asked (7.6, rule 4). */
  near: T[];
}

export const find = <T>(asked: string, all: T[], textOf: (one: T) => string, empty: string[] = []): Found<T> => {
  const wanted = tellingWords(asked, empty);
  if (wanted.length === 0) return { sure: [], near: [] };
  const scored = all.map((one) => {
    const has = wordsOf(textOf(one));
    const hits = wanted.filter((word) => has.some((other) => same(word, other))).length;
    // Of two that hold all the words, the one with fewer others is meant.
    return { one, hits: hits / wanted.length, exact: hits === wanted.length && tellingWords(textOf(one), empty).length === wanted.length };
  });
  const whole = scored.filter(({ hits }) => hits === 1);
  const exact = whole.filter((found) => found.exact);
  if (whole.length > 0) return { sure: (exact.length > 0 ? exact : whole).map(({ one }) => one), near: [] };
  const most = Math.max(0, ...scored.map(({ hits }) => hits));
  return { sure: [], near: scored.filter(({ hits }) => hits === most && hits > 0).map(({ one }) => one) };
};

/** For something that only tells, such as "what do you know about my car?": those that fit best. */
export const bestOf = <T>(asked: string, all: T[], textOf: (one: T) => string): T[] => {
  const { sure, near } = find(asked, all, textOf);
  return sure.length > 0 ? sure : near;
};

const ALL = /^(?:all|all of (?:them|it|those|these)|everything|every one|every|each|both|both of them|sab|sab kuch|sabhi|saare|sare|saari|sari|saara|sara|dono|donon)$/;
/** "All of them", "everything", "sab". `kinds` are the words for the things, which say nothing more here. */
export const meansAll = (asked: string, kinds: string[] = ["reminders", "timers", "routines", "facts", "things", "yaadein"]): boolean =>
  ALL.test(wordsOf(asked).filter((word) => !["the", "my", "mere", "meri", "please", "you", "know", "about", "me", ...kinds].includes(word)).join(" ").replace(/^(.+) of$/, "$1"));
