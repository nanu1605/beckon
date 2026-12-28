import { romanise } from "../lib/romanise.ts";

/**
 * Finds what the user means among things that have a text: "cancel the bank reminder" means "Call the bank". The words can
 * stand in another order, and in Hindi or in Roman letters.
 */

/** Words that say nothing about which one is meant. */
const EMPTY = new Set(["the", "a", "an", "my", "to", "of", "for", "at", "on", "in", "and", "is", "about", "that", "this", "reminder", "timer", "note", "routine", "wala", "wali", "ka", "ki", "ke", "ko", "se", "mein", "hai", "mera", "meri", "mere"]);
const wordsOf = (text: string): string[] => romanise(text).normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const telling = (words: string[]): string[] => {
  const some = words.filter((word) => !EMPTY.has(word));
  return some.length > 0 ? some : words;
};
/** "birthdays" and "birthday", "meeting" and "meetings". Short words have to be the same. */
const same = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** Those that fit best, or none. More than one means that the user has to choose. */
export const bestOf = <T>(asked: string, all: T[], textOf: (one: T) => string): T[] => {
  const wanted = telling(wordsOf(asked));
  if (wanted.length === 0) return [];
  const scored = all.map((one) => {
    const has = wordsOf(textOf(one));
    const hits = wanted.filter((word) => has.some((other) => same(word, other))).length;
    // Of two that hold all the words, the one with fewer others is meant.
    return { one, hits: hits / wanted.length, exact: telling(has).length === wanted.length && hits === wanted.length };
  }).filter(({ hits }) => hits >= 0.5);
  const most = Math.max(...scored.map(({ hits }) => hits));
  const best = scored.filter(({ hits }) => hits === most);
  const exact = best.filter((found) => found.exact);
  return (exact.length > 0 ? exact : best).map(({ one }) => one);
};

/** "All of them", "everything", "sab". */
export const meansAll = (asked: string): boolean => /^(?:all|all of (?:them|it)|everything|every one|sab|sab kuch|saare|sare|saari|sari)$/.test(wordsOf(asked).filter((word) => !["the", "my", "of", "reminders", "timers", "routines", "facts"].includes(word)).join(" "));
