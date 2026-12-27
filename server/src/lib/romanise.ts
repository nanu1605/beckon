import { readFileSync } from "node:fs";

/**
 * Writes Hindi the way Indians type it in chats: "ठीक है, sir" becomes "Theek hai, sir" (spec 7.3). The words in
 * data/hindi-words.txt are written as they stand there, all others by the rules below. Latin text stays as it is.
 */

// Rules for words that are not in the list

const CONSONANTS: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n", ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
  त: "t", थ: "th", द: "d", ध: "dh", न: "n", ऩ: "n", प: "p", फ: "f", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ऱ: "r", ल: "l", ळ: "l", ऴ: "l",
  व: "v", श: "sh", ष: "sh", स: "s", ह: "h", ज़: "z", झ़: "zh", ड़: "d", ढ़: "dh",
};
/** The vowels as letters, and as signs at a consonant. */
const VOWELS: Record<string, string> = {
  अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo", ऋ: "ri", ऍ: "e", ए: "e", ऐ: "ai", ऑ: "o", ओ: "o", औ: "au", ॲ: "a",
  "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri", "ॅ": "e", "े": "e", "ै": "ai", "ॉ": "o", "ो": "o", "ौ": "au",
};

/** The consonants before a vowel, the vowel, and ं or ः after it. A silent one has no vowel that is heard. */
interface Syllable { place: number; letters: string[]; vowel: string; silent: boolean; nasal: boolean; breath: boolean }

const SYLLABLE = /((?:[क-ह]़?्)*[क-ह]़?)(्|[\u093e-\u094c])?(ं?)(ः?)|([\u0904-\u0914ॲ\u093e-\u094c])(ं?)(ः?)/g;
const split = (word: string): Syllable[] => Array.from(word.matchAll(SYLLABLE), ({ index, 1: letters, 2: sign, 3: n1, 4: b1, 5: vowel, 6: n2, 7: b2 }) => ({
  place: index,
  letters: letters?.match(/[क-ह]़?/g) ?? [],
  vowel: VOWELS[vowel ?? sign ?? "अ"] ?? "",
  silent: sign === "्",
  nasal: Boolean(n1 || n2),
  breath: Boolean(b1 || b2),
}));

/** Endings of verbs, and words that often stand at the end of others. What comes before them is spoken like a word of its own: samajh-dar. */
const VERB_ENDING = /(?<!्)(?:[नत](?:ा|ीं?|े)|कर|के)$/;
const LAST_WORD = /(?<!्)(?:कि|पन|दार(?:ी|ों)?|दानी?|बाज़ी?|मंदी?|कारी?|गार|नाक|जनक|भर|बाद|पुर|नगर|गढ़|खान(?:ा|े)|शैली|शील(?:ता)?|साथी|बत्ती|पालिका|करण|कृत|पति|घर|वती|वर|वा.*|वीं|वें)$/;
/** After these pairs of consonants the last "a" is spoken: satya, mitra, tatva, ratna, krishna, padma, yagya. */
const KEEPS_LAST_A = /^(?:.य|[^र]र|[^रल]व|जञ|[तशगघपम]न|षण|[दहषशत]म)$/;

/** Marks each "a" that is written but not spoken in a part of a word: कमल is kamal, समझना is samajhna, मतलबी is matlabi. */
const hush = (word: Syllable[], from: number, to: number, isVerb: boolean): void => {
  const falls = (at: number): boolean => {
    const [before, here, next] = [word[at - 1]!, word[at]!, word[at + 1]!];
    const [letter, following] = [here.letters[0]!, next.letters[0]!];
    if (here.vowel !== "a" || here.nasal || here.letters.length !== 1 || next.letters.length !== 1 || before.silent || next.silent) return false;
    if (at + 2 === word.length && (following === "य" || (/^[iu]$/.test(next.vowel) && !next.nasal))) return false; // rupaya, anumati
    if (before.letters.length > 1 && before.vowel === "a" && (at > 1 || before.letters.join("") === "पर")) return false; // rajyasabha, pragati
    if (letter === "य" && /^(?:i|ee|e)$/.test(before.vowel)) return false; // niyamit
    if (following === "र" && next.vowel === "a" && word[at + 2]?.letters[0] === "ण") return false; // vatavaran
    if (before.nasal && /^[aiu]$/.test(before.vowel)) return next.vowel !== "a" && /^(?:र|ल|ड़)$/.test(following) && !/[पबभ]/.test(letter); // jangli, but zindagi
    return true;
  };
  const last = word[to - 1]!;
  const [one, two] = last.letters.slice(-2);
  const stays = two ? isVerb || KEEPS_LAST_A.test(one![0]! + two[0]!) : !one || (one === "य" && /^(?:i|ee)$/.test(word[to - 2]?.vowel ?? "")); // priya
  if (to - from > 1 && last.vowel === "a" && !last.nasal && !last.breath && !stays) last.silent = true;
  for (let at = from + 1; at < to - 1; at += 1) if (falls(at)) word[at]!.silent = true;
};

/** Verbs keep a long "aa" in all their forms: nikaalna, nikaalo; daalna, daalega, daaliye. */
const LONG_VERB = /^(?:निका|संभा|उता|सुधा|पुका|बिगा|उछा|उखा|गुज़ा|संवा|उबा)(?=[लरड])|^.*ा(?=[क-ह]़?(?:ें?ग(?:ा|ी|े)|ूंग(?:ा|ी)|ोग(?:ी|े)|िए(?:गा)?)$)/;
/** Old Hindi words begin with ph, words from Persian and English with f. The dot of फ़ is often forgotten or misplaced. */
const PH = /^फ(?:िर|ल$|लो|ले|ूल|ैल|ें[कट]|ट|ा[टड]|ोड़|ूट|ं[सद]|ांस|िसल|ुर्त|ेफ|ेर|[ुू]ंक|ीक|ुल[ाकझ]|ड़|ुस|ाव|ुहा)/;
const WALA = /वाल(?:ा|ी|े|ों)$/;

const byRules = (word: string): string => {
  const all = split(word);
  if (!all.length) return "";
  const [verbEnding, lastWord] = [VERB_ENDING, LAST_WORD].map((ending) => ending.exec(word)?.index || word.length) as [number, number];
  const upTo = (place: number): number => all.filter((one) => one.place < place).length;
  const cut = upTo(Math.min(verbEnding, lastWord)) || all.length; // where the ending begins
  const isVerb = verbEnding < lastWord;
  hush(all, cut > 3 && /^बे(?!ह)/.test(word) ? 1 : 0, cut, isVerb); // be-khabar
  if (cut < all.length) hush(all, cut, all.length, false);

  const end = all.length - 1;
  const spoken = all.filter(({ silent }) => !silent).length;
  const longVerb = upTo(LONG_VERB.exec(word)?.[0].length ?? 0) - 1;
  const [startsWithAa, endsWithWala] = [word.startsWith("आ"), WALA.test(word)];

  const consonants = ({ letters, vowel }: Syllable, before: Syllable | undefined, at: number): string => letters.map((letter, n) => {
    const [previous, following] = [letters[n - 1], letters[n + 1]];
    if (letter === "ज" && following === "ञ") return "g"; // gyan
    if (letter === "ञ" && previous === "ज") return "y";
    if (letter === "च" && following === "छ") return ""; // achha
    if (letter === "छ" && !previous && before && !before.silent && !before.nasal) return "ch"; // kuch, but chhota
    if (letter === "फ" && at + n === 0 && PH.test(word)) return "ph";
    if (letter !== "व") return CONSONANTS[letter] ?? "";
    if (previous) return /[रलनमत]/.test(previous) ? "v" : "w"; // swagat, but mahatva
    if (vowel !== "aa") return /ाव[तट]$/.test(word) || (before?.silent && word.endsWith("वर")) ? "w" : "v"; // sajawat, takatwar, but jeevan
    return before?.nasal ? (before.letters[0] === "स" ? "v" : "w") : before?.vowel === "a" && before.letters.length < 2 ? "w" : "v"; // hawa, darwaza, but seva, samvaad
  }).join("");

  const isLong = ({ letters, nasal }: Syllable, next: Syllable | undefined, at: number, glides: boolean): boolean => {
    if (!next) return nasal && spoken === 1; // haan, but kahan
    if (glides) return next.silent && spoken === 1; // gaay, but upay, jayega
    if (next.letters.length > 1) return false; // rasta
    if (at + 1 === end && /^[iu]$/.test(next.vowel)) return false; // shanti, sadhu
    if (nasal || at === longVerb) return true; // chaand, daalega
    if (next.silent) return !startsWithAa && (spoken < 3 || at + 1 === end || (isVerb && at + 1 === cut - 1)); // kaam, hisaab, maarna, but aaram, jankari
    if (next.letters.join() === letters.join()) return false; // dada, chachi
    return spoken === 2 && letters.length < 2 && !(next.vowel === "aa" && at + 1 < end); // paani, but purana, bazaar, swagat
  };

  return all.map((one, at) => {
    const { letters, vowel, silent, nasal, breath } = one;
    const [before, next] = [all[at - 1], all[at + 1]];
    if (endsWithWala && at === end - 1) return "wa";
    const text = consonants(one, before, at);
    if (silent) return text;

    const follows = next?.letters[0]; // nothing before a vowel and at the end
    const glides = next !== undefined && (!follows || (follows === "य" && next.letters.length === 1));
    const afterVowel = !letters.length && at > 0;
    const isFinal = !next || (at === cut - 1 && !isVerb); // of the word, or of the first of two
    // A long i or u is typed with one letter at the end of a word, before a vowel, and before two consonants.
    const isShort = afterVowel || isFinal || glides || next.letters.length > 1;
    let glide = "";
    let sound = vowel;
    if (afterVowel) {
      const from = before!.vowel;
      if (vowel === "e") glide = /^(?:u|oo)$/.test(from) ? "" : "y"; // gaye, but hue
      else if (vowel === "ee") glide = !next && (from === "a" || (at === 1 && startsWithAa) || (/वाई$/.test(word) && word.length > 5)) ? "y" : ""; // gayi, aayi, but bhai
      else if (/^[ao]/.test(vowel) && vowel !== "oo") glide = /^(?:i|ee)$/.test(from) ? "y" : "";
    }
    if (vowel === "a") {
      if (nasal && !next) return `${text}am`; // swayam
      if (follows === "ह" && next!.silent && next!.letters.length === 1 && letters.length < 2 && (spoken === 1 || at + 1 < end)) sound = "e"; // keh, rehna, pehla
    } else if (vowel === "aa") {
      if ((at > 0 || letters.length) && !isLong(one, next, at, glides)) sound = "a";
    } else if (vowel === "ee") {
      const isTwin = next && !next.silent && next.letters.join() === letters.join(); // didi
      if (isShort || isTwin || (follows === "ज" && next.vowel === "i") || (!letters.length && spoken > 1)) sound = "i"; // ji, diya, pariksha, kijiye, imaan
    } else if (vowel === "oo") {
      const isAlone = !next && nasal && spoken === 1; // hoon
      if ((isShort && !isAlone) || (letters.at(-1) === "य" && (at === 0 || letters.length > 1)) || (nasal && follows === "ग" && at + 1 === end)) sound = "u"; // shuru, surya, kyun, karunga
    } else if (vowel === "e" && nasal && !next) sound = "ei"; // mein

    let after = "";
    if (nasal && !(vowel === "ee" && !next)) {
      const lips = follows && /[पबभम]/.test(follows) && !(vowel === "aa" && follows === "प"); // sambhav, but saanp
      after = lips || (follows === "व" && letters[0] === "स" && vowel === "a") ? "m" : "n"; // samvidhan
    }
    return text + glide + sound + after + (breath && !next ? "h" : "");
  }).join("");
};

// The list of words

/** One way of writing for all that are used: पाँच and पांच, हिन्दी and हिंदी, फ़ोन and फोन. */
const plain = (word: string): string => word.normalize("NFC")
  .replace(/[\u200c\u200dऽ\u0951-\u0954]/g, "").replace(/ँ/g, "ं").replace(/([कखगफय])़/g, "$1")
  .replace(/न्(?=[क-झट-ढत-धशस])|म्(?=[प-भ])|ण्(?=[ट-ढ])|ञ्(?=[च-झ])|ङ्(?=[क-घ])/g, "ं")
  .replace(/त्त्व/g, "त्व").replace(/अा/g, "आ").replace(/ाे/g, "ो").replace(/ाै/g, "ौ");
/** Many texts leave out all dots: जरा for ज़रा, लडका for लड़का. */
const dotless = (word: string): string => word.replace(/़/g, "");

/** What an English word sounds like. The speech models write one word in many ways: फ़ॉर्मेट, फोर्मेट, फॉर्मैट. */
const SOUNDS_LIKE: Record<string, string> = { ऑ: "ओ", ऍ: "ए", ऐ: "ए", ॲ: "ए", ई: "इ", ऊ: "उ", ण: "न", ष: "श", "ॉ": "ो", "ॅ": "े", "ै": "े", "ी": "ि", "ू": "ु" };
const sound = (word: string): string => dotless(word)
  .replace(/[नम]्(?=[क-म]|[लवशस])/g, "ं").replace(/व्ह/g, "व").replace(/ाय(?=[क-ह])/g, "ाइ").replace(/(?<=े)अ/g, "य").replace(/^अ/, "ए")
  .replace(/./gu, (sign) => SOUNDS_LIKE[sign] ?? sign).replace(/(.)्\1/gu, "$1");

const words = new Map<string, string>(); // the word as in plain(), and its spelling
const pairs = new Map<string, string>(); // two words with a space between them
const english = new Map<string, string>(); // the English ones among the words
const bySound = new Map<string, string>();

const learn = (to: Map<string, string>, word: string, spelling: string): void => { if (!to.has(word)) to.set(word, spelling); };
const list = readFileSync(new URL("../../data/hindi-words.txt", import.meta.url), "utf8").split("\n");
const englishFrom = list.indexOf("[English words]");
const englishTo = list.indexOf("[Names]");
const entries = list.flatMap((line, at) => /^(?:[[#]|\s*$)/.test(line) ? [] : line.split(",").flatMap((entry) => {
  const [, spelling, ways] = /^\s*(.+?)\s+([\u0900-\u097f].*)$/.exec(entry) ?? [];
  return (ways?.trim().split(/\s+/) ?? []).map((way) => ({ word: plain(way), spelling: spelling!, isEnglish: at > englishFrom && at < englishTo }));
}));
for (const { word, spelling, isEnglish } of entries) {
  if (word.includes("-")) learn(pairs, word.replace("-", " "), spelling);
  else {
    learn(words, word, spelling);
    if (isEnglish) learn(bySound, sound(word), spelling);
    if (isEnglish) learn(english, word, spelling);
  }
}
for (const { word, spelling, isEnglish } of entries) {
  learn(words, dotless(word), spelling);
  if (isEnglish) learn(english, dotless(word), spelling);
}

// English words with endings: फ़ाइलें, फ़ाइलों and फ़ाइल्स are files

const plural = (word: string): string => (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(?:s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);
/** The word before -ing and -ed: plann(ing), but open(ing); sav(ing), but see(ing). */
const stem = (word: string): string => (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(word) ? word + word.at(-1)! : word.replace(/(?<=[^aeo])e$/, ""));
const ENDINGS: [RegExp, (word: string) => string][] = [
  [/(?:ियां|ियों|ें|ों|ओं|े[सज]़?|्?[सज]़?)$/, plural],
  [/िंग$/, (word) => `${stem(word)}ing`],
  [/[े्]ड$/, (word) => `${stem(word)}ed`],
  [/ली$/, (word) => (word.endsWith("ic") ? `${word}ally` : `${word}ly`)],
];

const inEnglish = (word: string): string | undefined => {
  const find = (part: string): string | undefined => {
    if (words.has(part) || part.length < 4) return english.get(part);
    const heard = sound(part);
    return heard.length < 4 ? undefined : bySound.get(heard);
  };
  const whole = find(word);
  if (whole) return whole;
  for (const [ending, write] of ENDINGS) {
    const at = ending.exec(word)?.index ?? 0;
    if (at < 3) continue; // गोली is not "go" with an ending
    const part = word.slice(0, at);
    const one = word.startsWith("िय", at) ? find(`${part}ी`) : find(part) ?? find(part.replace(/ं$/, "न")); // बैटरियाँ, ऑप्शन्स
    if (one) return write(one);
  }
  const afterEx = /^एक्स([क-ह].*)$/.exec(word)?.[1]; // एक्सटेंडर
  if (afterEx) return `ex${spell(afterEx)}`;
  for (let at = 3; at < word.length - 2; at += 1) { // two words in one: पावरबैंक
    const [one, two] = [english.get(word.slice(0, at)), english.get(word.slice(at))];
    if (one && two) return one + two;
  }
  return undefined;
};

// Letters that are spelt out: पीडीएफ is PDF

const NAMES: Record<string, string> = {
  डब्ल्यू: "W", क्यू: "Q", एक्स: "X", ज़ेड: "Z", जेड: "Z", वाई: "Y", आई: "I", एफ: "F", एच: "H", एल: "L", एम: "M", एन: "N", एस: "S", आर: "R",
  बी: "B", सी: "C", डी: "D", जी: "G", जे: "J", के: "K", पी: "P", टी: "T", यू: "U", वी: "V", ए: "A", ई: "E", ओ: "O",
};
const ANY_NAME = `(?:${Object.keys(NAMES).join("|")})`;
const SPELT_OUT = new RegExp(`^${ANY_NAME}{3,}$`);
const NAME = new RegExp(`${ANY_NAME}(?=${ANY_NAME}*$)`, "g"); // so that nothing is left over: ओएसी is O, A, C

const spell = (word: string): string => {
  if (word.length > 40) return word.match(/.{1,40}/gs)!.map(spell).join(""); // no real word: a speech model that repeats a sound
  const newer = word.replace(/(?<=[^्])ये/g, "ए").replace(/(?<=[^्])यी/g, "ई"); // गये and गयी are गए and गई in the list
  return words.get(word) ?? words.get(newer) ?? inEnglish(word) ?? (SPELT_OUT.test(word) ? word.replace(NAME, (name) => NAMES[name]!) : byRules(word));
};

// Whole texts

const WORD = /((?:[\u0900-\u0963\u0971-\u097f][\u200c\u200d]*)+)/;

/** Whether a sentence begins after this text, which stands before a word in Devanagari. */
const beginsAfter = (text: string, before: boolean): boolean => {
  let end = text.length; // of the last word or number
  while (end > 0 && !/[\p{L}\p{N}]/u.test(text[end - 1]!)) end -= 1;
  const [rest, signs] = [text.slice(0, end), text.slice(end)];
  if (/[?!\n]/.test(signs)) return true;
  if (/(?<!\.)\.(?!\.)/.test(signs)) return !/(?:\p{L}\.\p{L}|\b(?:etc|vs))$/u.test(rest); // not after "6 p.m."
  return before && !rest;
};

/** Hindi in Devanagari becomes Hindi in Roman letters. Everything else stays as it is, but "।" becomes a full stop, and १२ becomes 12. */
export const romanise = (text: string): string => {
  if (!/[\u0900-\u097f]/.test(text)) return text;
  const parts = text.split(WORD).map((part, at) => at % 2 ? (words.has(part) ? part : plain(part)) : part.replace(/[।॥॰]/g, ".").replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x966)));
  const nextTo = (at: number): string | undefined => /^[ -]$/.test(parts[at + 1]!) ? parts[at + 2] : undefined; // the words stand at the odd places
  let result = "";
  let first = true; // in a sentence
  for (let at = 0; at < parts.length; at += 2) {
    result += parts[at]!;
    first = beginsAfter(parts[at]!, first);
    const word = parts[at + 1];
    if (word === undefined) break;

    const letters: string[] = []; // spelt out one by one: एन डी टी वी
    for (let next = at + 1, name: string | undefined = word; name && NAMES[name]; next += 2, name = nextTo(next - 2)) letters.push(name);
    const pair = pairs.get(`${word} ${nextTo(at + 1) ?? ""}`);
    let written: string;
    if (letters.length > 3 || (letters.length === 3 && !(/^(?:जी|के)$/.test(word) && pairs.has(letters.slice(1).join(" "))))) { // GST, but "ji IT"
      written = letters.map((name) => NAMES[name]!).join("");
      at += 2 * (letters.length - 1);
    } else if (pair) {
      written = pair;
      at += 2;
    } else written = (/^\d/.test(parts[at + 2]!) ? NAMES[word] : undefined) ?? spell(word); // बी2 is B2
    result += first ? written.replace(/^[a-z](?![A-Z])/, (letter) => letter.toUpperCase()) : written;
    first = false;
  }
  return result;
};
