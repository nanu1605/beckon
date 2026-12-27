/**
 * Cuts the growing answer of the text model into sentences, so that speech can start with the first one. Two sentences that
 * stay together are harmless. One that is cut in the middle is heard, so every doubt is settled by not cutting.
 */

/** Written with a full stop in the middle of a sentence: "Rs. 500", "Dr. Mehta", "Dec. 25". */
const SHORT_FORMS =
  "Rs|Mr|Mrs|Ms|Dr|Prof|Shri|Smt|Sr|Jr|St|No|vs|approx|Pvt|Ltd|Co|Inc|Govt|Dept|" +
  "Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|रु|डॉ|प्रो|नं";
/** Those, a single letter ("4 p.m.", "J. K. Rowling", "e.g."), or nothing but a number ("1. Open it"). */
const GOES_ON = new RegExp(`(?:^|[\\s.("'“‘])(?:${SHORT_FORMS}|[a-z])$|^\\s*\\d+$`, "i");
/**
 * An English end needs a space after it, which also keeps "3.5" and "budget.xlsx" whole. The Hindi full stop is never
 * anything else. A line break ends a heading or a list item.
 */
const ENDS = /([.!?…]+)["'”’)\]*_`]*(?=\s)|[।॥]+["'”’)\]*_`]*|\n/g;

export const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);
export const inHindi = (text: string): boolean => /\p{Script=Devanagari}/u.test(text);

/** The sentences that are complete, and the rest. With `done`, the rest is one too. */
export const cutSentences = (text: string, done: boolean): { sentences: string[]; rest: string } => {
  const sentences: string[] = [];
  let from = 0;
  for (const end of text.matchAll(ENDS)) {
    const at = end.index + end[0].length;
    if (end[1]?.endsWith(".")) {
      const next = text.slice(at).trimStart()[0];
      // The next word decides, and it has not arrived yet.
      if (next === undefined && !done) break;
      if (next !== undefined && /[a-z]/.test(next)) continue;
      if (end[1] === "." && GOES_ON.test(text.slice(from, end.index))) continue;
    }
    sentences.push(text.slice(from, at));
    from = at;
  }
  if (done) {
    sentences.push(text.slice(from));
    from = text.length;
  }
  return { sentences: sentences.filter(hasWords), rest: text.slice(from) };
};

/**
 * What the speech model is given. It reads markdown and emoji aloud, or stumbles over them, and the text model still writes
 * some although it is told not to. Underscores inside a file name stay.
 */
export const forSpeech = (sentence: string): string =>
  sentence
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-+•*])\s+/, "")
    .replace(/([\d)])\s?\*\s?(?=\(?\d)/g, "$1 × ")
    .replace(/[*`|]+/g, "")
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .replace(/(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator})[\uFE0F\u200D]*/gu, "")
    .replace(/\s+/g, " ")
    .trim();
