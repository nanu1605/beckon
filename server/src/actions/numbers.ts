/** Checks without a model whether every number of an answer stands in the texts it comes from. That finds an invented price, score or date. */

const DEVANAGARI = "०१२३४५६७८९";

const TIMES: [RegExp, number][] = [[/^(?:thousand|k\b|हज़ार|हजार)/i, 1e3], [/^(?:lakhs?|lacs?|लाख)/i, 1e5], [/^(?:million|mn\b)/i, 1e6], [/^(?:crores?|cr\b|करोड़|करोड)/i, 1e7], [/^(?:billion|bn\b)/i, 1e9]];

/** Each number with what it can stand for. 1,27,310 and 127310.00 are the same, in Hindi digits as well, and "1.5 lakh" is also 150000. */
const numbersIn = (text: string): number[][] => {
  const plain = text.normalize("NFC").replace(/[०-९]/g, (digit) => String(DEVANAGARI.indexOf(digit)));
  return [...plain.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map(({ 0: digits, index }) => {
    const [number, after] = [Number(digits.replaceAll(",", "")), plain.slice(index + digits.length, index + digits.length + 12).trimStart()];
    const times = TIMES.find(([word]) => word.test(after))?.[1];
    return times ? [number, Math.round(number * times)] : [number];
  });
};

/** "1,53,000" is said where the text has 1,53,112. That is rounded, and not invented. */
const isRounded = (said: number, there: number): boolean =>
  [0.01, 0.1, 1, 10, 100, 1_000, 10_000, 100_000].some((step) => step <= Math.max(1, there / 50) && Math.abs(Math.round(there / step) * step - said) < 1e-6 * Math.max(1, said));

/** Gold and silver have a price for one gram, and people ask for that of ten. Everywhere else, ten times as much is wrong. */
const GRAMS = /(?<![\p{L}\p{M}])(?:grams?|gms?|g|tolas?|ग्राम|तोला)(?![\p{L}\p{M}])/iu;

/** The numbers of what is said that none of the texts holds. */
export const unknownNumbers = (said: string, texts: string[]): number[] => {
  const all = texts.join(" ");
  const [there, times] = [[...new Set(numbersIn(all).flat())], GRAMS.test(all) ? [1, 10] : [1]];
  return numbersIn(said).filter((meanings) => !meanings.some((number) => there.some((known) => isRounded(number, known) || times.some((time) => known * time === number)))).map(([number]) => number!);
};
