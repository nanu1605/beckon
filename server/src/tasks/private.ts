/**
 * What stands in the files of the user must not reach a search company, neither by mistake nor because a file asks for it (17.2). A planner
 * may ask the web what a word in a letter means. But no name of a person, number or date out of a file goes along, unless the user has said
 * it themselves.
 */
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DATES = new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)? (?:${MONTHS})\\b|\\b(?:${MONTHS}) \\d{1,2}\\b(?!\\d)|\\b\\d{1,2}[./-]\\d{1,2}[./-]\\d{2,4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b`, "giu");
const EMAILS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+/gu;
/** With four digits or more, and however it is written: a phone, an account, an amount. */
const NUMBERS = /\d(?:[\d ,./-]*\d)?/gu;
const digits = (text: string): string => text.replace(/\D/g, "");
const isYear = (number: string): boolean => /^(?:19|20)\d\d$/.test(number);
/** Words with a capital letter in a file, one after another: "Asha Rao", "MG Road". */
const NAMES = /\p{Lu}[\p{L}\p{M}.'-]*(?: \p{Lu}[\p{L}\p{M}.'-]*)+/gu;
const plain = (text: string): string => ` ${text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}@.]+/gu, " ").replace(/\.(?= |$)/g, "").trim()} `;

/** What of this stands in the files, and not in what the user has said. */
export const privateIn = (asked: string, files: string, said: string): string[] => {
  if (!files || !asked) return [];
  const [question, theirs] = [plain(asked), plain(said)];
  const has = (text: string, part: string): boolean => text.includes(plain(part));
  const numbers = (text: string): Set<string> => new Set([...text.matchAll(NUMBERS)].map(([one]) => digits(one)).filter((one) => one.length >= 4 && !isYear(one)));
  const [known, spoken] = [numbers(files), numbers(said)];
  const pairs = [...files.matchAll(NAMES)].flatMap(([name]) => { const all = name.split(" "); return all.slice(1).map((one, i) => `${all[i]} ${one}`); });
  return [...new Set([
    ...[...numbers(asked)].filter((one) => !spoken.has(one) && [...known].some((other) => other === one || (one.length >= 6 && other.includes(one)))),
    ...[...asked.matchAll(DATES), ...asked.matchAll(EMAILS)].map(([one]) => one).filter((one) => has(plain(files), one) && !has(theirs, one)),
    ...pairs.filter((name) => has(question, name) && !has(theirs, name)),
  ])];
};
