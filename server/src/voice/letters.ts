/**
 * Now and then a model that hears takes Hindi for a language that nobody spoke, and writes it down in the letters of that one.
 * The text model then answers in it. Here everybody speaks Hindi or English.
 */

/** Letters that are neither Hindi nor those of a language like English. */
const ODD = /[^\P{L}\p{Script=Devanagari}\p{Script=Latin}]/u;
/** Letters that English does not use, not even in "café". A single word with them in a sentence is a name, such as "Dvořák". */
const RARE = /[^\P{L}\P{Script=Latin}A-Za-z\u00aa-\u00ff]/u;
const isOdd = (text: string): boolean => {
  const words = text.split(/\s+/);
  const rare = words.filter((word) => RARE.test(word)).length;
  return ODD.test(text) || rare * 2 >= words.length || (rare > 1 && rare * 3 > words.length);
};
/** Gujarati and Punjabi have the letters of Hindi, so nothing gets lost when they are swapped. */
const NEAR = /[\u0a00-\u0aff]/g;
/** Bengali and the languages of the south write the same words differently. Swapped, they can only just be understood. */
const FAR = /[\u0980-\u0dff]/g;

/**
 * All these scripts have their letters in the same order, so each letter is swapped for the one at the same place. Three signs
 * of Punjabi need care: "sh" is an "s" with a dot below, one sign doubles the next letter and can go, and another is a nasal
 * like the dot in Hindi.
 */
const swapped = (words: string, letters: RegExp): string =>
  words.replace(/\u0a38\u0a3c/g, "\u0936").replace(/\u0a71/g, "").replace(/\u0a70/g, "\u0902").replace(letters, (letter) => String.fromCharCode(0x0900 + (letter.charCodeAt(0) & 0x7f)));

/**
 * What `write` has written down, in the right letters. It is asked once more, as Hindi, when the first text is in others. Not
 * told so from the start: short English sentences then come back in Hindi letters. `told` if the settings name a language.
 */
export const inOurLetters = async (write: (asHindi: boolean) => Promise<string>, told: boolean): Promise<string> => {
  const words = swapped((await write(false)).trim(), NEAR);
  if (!isOdd(words)) return words;
  const again = told ? words : await write(true).then((text) => text.trim() || words, () => words);
  return swapped(again, FAR);
};
