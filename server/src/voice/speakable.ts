import { inHindi } from "./sentences.ts";

/**
 * Writes a sentence the way the voices read it best. The user still sees what the text model has written.
 *
 * Kokoro gets its sounds from two programs. The one for English knows years, percent and abbreviations. The one for Hindi
 * knows little more than whole numbers: it reads "3:00" as three zero zero, drops every "₹" and the end of "3,742.5", and
 * makes billions of a phone number. These rules come from looking at the sounds that both of them make of such things, and
 * from having the voices written down again.
 */

type Rule = (text: string) => string;
const rule = (what: RegExp, how: string | ((...found: string[]) => string)): Rule => (text) => (typeof how === "string" ? text.replace(what, how) : text.replace(what, how));

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
/** A whole number in words, as it is said in India. */
const inEnglish = (n: number): string => {
  for (const [size, name] of [[1e7, "crore"], [1e5, "lakh"], [1e3, "thousand"], [100, "hundred"]] as const) {
    if (n >= size) return `${inEnglish(Math.floor(n / size))} ${name}${n % size === 0 ? "" : `${size === 100 ? " and" : ""} ${inEnglish(n % size)}`}`;
  }
  return n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10) - 1]}${n % 10 === 0 ? "" : ` ${ONES[n % 10]}`}`;
};
const UNEVEN: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
/** 5 is "fifth". */
const inOrder = (n: number): string => inEnglish(n).replace(/\w+$/, (last) => UNEVEN[last] ?? `${last.replace(/y$/, "ie")}th`);
const whole = (digits: string): number => Number(digits.replaceAll(",", ""));
const spelled = (text: string): string => [...text].join(" ");
/** One by one, as phone numbers are said. In India mostly in English, also in the middle of Hindi. */
const oneByOne = (digits: string): string => [...digits].map((digit) => ONES[Number(digit)]).join(" ");
/** "3,742.5". One that is too long for any name is said one by one. */
const inWords = (digits: string): string => {
  const [n = "", decimals] = digits.split(".");
  if (!Number.isSafeInteger(whole(n))) return oneByOne(digits.replace(/\D/g, ""));
  return inEnglish(whole(n)) + (decimals ? ` point ${oneByOne(decimals)}` : "");
};

/** 7:05 is "seven oh five", and 15:30 is "three thirty PM". */
const englishTime = (hour: number, minute: number, half = hour > 12 ? "PM" : hour === 0 ? "AM" : ""): string =>
  [inEnglish(hour % 12 || 12), minute === 0 ? (half ? "" : "o'clock") : minute < 10 ? `oh ${inEnglish(minute)}` : inEnglish(minute), half].filter(Boolean).join(" ");
/** Hindi has words of its own for every half. */
const andAHalf = (n: number): string => (n === 1 ? "डेढ़" : n === 2 ? "ढाई" : `साढ़े ${n}`);
/** 3:30 is "साढ़े 3 बजे", and 15:30 also says that it is in the afternoon. */
const hindiTime = (hour: number, minute: number): string => {
  const at = hour % 12 || 12;
  const day = hour > 0 && hour <= 12 ? "" : hour < 4 ? "रात " : hour < 16 ? "दोपहर " : hour < 20 ? "शाम " : "रात ";
  switch (minute) {
    case 0: return `${day}${at} बजे`;
    case 15: return `${day}सवा ${at} बजे`;
    case 30: return `${day}${andAHalf(at)} बजे`;
    case 45: return `${day}पौने ${(at % 12) + 1} बजे`;
    default: return `${day}${at} बजकर ${minute} मिनट`;
  }
};
const dateOf = (day: number, month: number, year: string, hindi: boolean): string | undefined =>
  day < 1 || day > 31 || month < 1 || month > 12 ? undefined : `${day} ${new Date(Date.UTC(2000, month - 1)).toLocaleString(hindi ? "hi-IN" : "en-GB", { month: "long", timeZone: "UTC" })} ${year}`;

const NUMBER = String.raw`\d+(?:,\d{2,3})*(?:\.\d+)?`;
const SCALE = "lakhs?|crores?|thousand|million|billion|लाख|करोड़|हज़ार|हजार";
const RUPEES = String.raw`(?:₹|\bRs\b\.?|\bINR\b)\s?`;
/** After an amount: "₹50k", "₹2Cr". */
const SHORT_SCALES: Record<string, string> = { k: "thousand", l: "lakh", cr: "crore" };
/** What something is counted by: "₹105/litre", "8 glasses/day". */
const EACH = "lit(?:re|er)|ltr|kg|kilo|gram|km|sq(?:uare)? ?f(?:ee)?t|month|year|week|day|night|hour|hr|minute|min|second|sec|person|head|piece|plate|dozen|class|session|unit";
/** What stands before it: a number with what it counts, or a price. "Day/night" is no such thing. */
const COUNTED = String.raw`\d(?:\s[\p{L}\p{M}]+){0,2}|\b(?:price|cost|rate|fee|salary|rent|pay|charge)s?`;
const EACH_IN_HINDI = "महीन[ाे]|साल|दिन|घंट[ाे]|हफ़्त[ाे]|हफ्त[ाे]|किलो|लीटर|मिनट|व्यक्ति|प्लेट|दर्जन";
/** Only before these, "3x" is "three times". In "2x + 3" it is a letter. */
const TIMES = "as|more|less|faster|slower|bigger|larger|smaller|better|worse|cheaper|costlier|higher|lower|longer|shorter|stronger|the|an? (?:day|week|month|year)|per|तेज़|तेज|ज़्यादा|ज्यादा|कम|बड़[ाेी]|छोट[ाेी]|महंग[ाेी]|सस्त[ाेी]|बेहतर";
const UNITS: Record<string, string> = { "km/hr": "kilometres per hour", "km/h": "kilometres per hour", "km/l": "kilometres per litre", "m/s": "metres per second", kmph: "kilometres per hour", ml: "millilitres", mg: "milligrams", ft: "feet", km: "kilometres", kg: "kilos", cm: "centimetres", mm: "millimetres", hr: "hours", hrs: "hours", min: "minutes", mins: "minutes", sec: "seconds", secs: "seconds" };

/** Signs, units and whatever else is no plain number yet. `hindi` if the sentence is. */
const signs = (hindi: boolean): Rule[] => {
  const [rupee, rupees, degrees, or, times] = hindi ? ["रुपया", "रुपये", "degree", "या", "into"] : ["rupee", "rupees", "degrees", "or", "times"];
  /** "₹99.50" is 99.5, "₹500.00" is 500, and "₹0.50" is 50 paise. */
  const money = (_: string, amount: string): string =>
    /^0\.\d\d?$/.test(amount) ? `${Math.round(Number(amount) * 100)} ${hindi ? "पैसे" : "paise"}` : `${amount.replace(/\.0+(?!\d)|(?<=\.\d)0(?!\d)/, "")} ${amount === "1" ? rupee : rupees}`;
  /** "10 to 15". In Hindi, small ones are said without a word between them: "दस पंद्रह मिनट". */
  const upTo = (to: string): string => (!hindi ? " to " : whole(to) < 100 ? " " : " से ");
  return [
    // First whatever has a line or a space inside, so that it means something else below.
    rule(new RegExp(String.raw`(${RUPEES}(?:${NUMBER}\s?[-–]\s?)?${NUMBER})\s?(k|l|cr)\b`, "gi"), (_, amount, scale) => `${amount} ${SHORT_SCALES[scale.toLowerCase()]}`),
    rule(new RegExp(String.raw`(${NUMBER})\s?k(?=\s(?:rupees?|रुपये|रुपए))`, "giu"), "$1 thousand"),
    // A range goes from the smaller to the larger one. "₹2,400 - ₹360 = ₹2,040" does not, and is a sum.
    rule(new RegExp(String.raw`${RUPEES}(${NUMBER})\s?[-−–]\s?(?:${RUPEES})?(${NUMBER})(?!\d|[.,]\d|\s?(?:${SCALE}))(?=(\s?=)?)`, "giu"), (all, from, less, equals) => (equals || whole(from) > whole(less) ? `₹${from} minus ₹${less}` : all)),
    rule(new RegExp(String.raw`${RUPEES}(${NUMBER})\s?[-–]\s?(?:${RUPEES})?(${NUMBER})`, "gi"), (_, from, to) => `${from}${upTo(to)}₹${to}`),
    rule(new RegExp(String.raw`${RUPEES}(?=${NUMBER}\s?LPA\b)`, "g"), ""),
    // "25000-30000" is no phone number.
    rule(/(?<![\d.,-])(?:\+(\d{1,3})[ -]?)?(\d{5})([ -]?)(\d{5})(?!\d|[.,-]\d)/g, (all, land, one, between, two) =>
      (between === "-" && !land && one.endsWith("00") && two.endsWith("00") ? all : [land, one, two].filter(Boolean).map(oneByOne).join(", "))),
    rule(/(?<![\d.,-])(?!\d*00\b)\d{6,}(?!\d|[.,-]\d)/g, oneByOne),
    rule(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/g, (all, day, month, year) => dateOf(Number(day), Number(month), year, hindi) ?? all),
    rule(/\b(\d{4})-(\d\d)-(\d\d)\b/g, (all, year, month, day) => dateOf(Number(day), Number(month), year, hindi) ?? all),
    // From one time to another: "9:30-10:15", "9 AM–5 PM", "7-8 pm". And "6.30", as many write it.
    rule(/(?<=\b\d{1,2}[:.][0-5]\d(?:\s?[ap]\.?m\.?)?)\s?[-–]\s?(?=\d{1,2}[:.][0-5]\d\b)/gi, hindi ? " से " : " to "),
    rule(/(?<=\b\d{1,2}\s?[ap]\.?m\.?)\s?[-–]\s?(?=\d{1,2}\b)|(?<=(?<![\d.,:-])(?:0?[1-9]|1[0-2]))\s?[-–]\s?(?=(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?\s?[ap]\.?m\b)/gi, hindi ? " से " : " to "),
    rule(/\b([01]?\d|2[0-3])\.([0-5]\d)(?=\s?(?:बजे|[ap]\.?m\b))/giu, "$1:$2"),
    rule(/\b([01]?\d|2[0-3])(?::([0-5]\d))?\s?([ap])\.?\s?m\b\.?/gi, (_, hour, minute, half) => englishTime(Number(hour), Number(minute ?? 0), `${half.toUpperCase()}M`)),
    rule(/\b([AP]M)$/g, "$1."), // the full stop of "p.m." was the end of the sentence as well
    rule(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!:\d)(\s?बजे)?(\s?पर(?![\p{L}\p{M}]))?/gu, (_, hour, minute, _hours, at = "") => {
      const time = (hindi ? hindiTime : englishTime)(Number(hour), Number(minute));
      return time.endsWith("बजे") ? time : time + at;
    }),
    rule(/(रात|दोपहर|शाम) (?=\1 )/gu, ""),
    // "Invoice 0418"
    rule(/(?<![\d.,])0\d+(?![.,]?\d)/g, oneByOne),
    rule(new RegExp(String.raw`${RUPEES}(${NUMBER}(?:\s?(?:${SCALE}))?)(?:\s?/-)?(?:\s?(?:rupees?|रुपये|रुपए)(?![\p{L}\p{M}]))?`, "giu"), money),
    rule(new RegExp(String.raw`(${NUMBER})\s?(?:/-|रु(?:\.|(?![\p{L}\p{M}])))`, "gu"), money),
    rule(/\s?%/g, " percent"),
    rule(/\s?°\s?F\b/g, ` ${degrees} Fahrenheit`), rule(/\s?°(?:\s?C\b)?/g, ` ${degrees}`),
    // "10 m²", and "x²".
    rule(new RegExp(String.raw`(${NUMBER})\s?(km|cm|mm|m|ft)([²³])`, "g"), (_, n, unit, power) => `${n} ${power === "²" ? "square" : "cubic"} ${unit === "m" ? "metres" : UNITS[unit]!}`),
    rule(/(?<=\d\s?|\/\s?)sq\.? ?ft\b/gi, "square feet"), rule(/²/g, hindi ? " square" : " squared"), rule(/³/g, hindi ? " cube" : " cubed"),
    // The program for English leaves out a small "x" that stands alone.
    ...(hindi ? [] : [rule(/(?<![\p{L}\p{N}'’.×-])x(?=\s?(?:[=+/).,;:?!−-]|$)|\s(?!\d))/gu, "X")]),
    rule(new RegExp(String.raw`(${NUMBER})\s?(${Object.keys(UNITS).join("|")})\b`, "g"), (_, n, unit) => `${n} ${hindi || n === "1" ? UNITS[unit]!.replace(/s\b/, "") : UNITS[unit]!}`),
    rule(new RegExp(String.raw`(${COUNTED})\s?/\s?(?=(?:${EACH})s?\b)`, "giu"), "$1 per "),
    rule(new RegExp(String.raw`(?<=[\p{L}\p{M}\d])\s?/\s?(?=(?:${EACH_IN_HINDI})(?![\p{L}\p{M}]))`, "gu"), " "),
    rule(/(\d)\s1\/2(?![\d/])/g, hindi ? "$1.5" : "$1 and a half"),
    rule(/(?<![\d/.])1\/2(?![\d/])/g, hindi ? "आधा" : "half"),
    rule(/(\d)\s?\^\s?(?=\d)/g, hindi ? "$1 की power " : "$1 to the power "),
    rule(/(?<=^|[\s(=:])[-−](?=\d)/g, "minus "),
    // "1920x1080" and "24x7", but 5 x 3.
    rule(/(?<=\d{3}|\b24)\s?[×x]\s?(?=\d{3}|7\b)/g, " by "),
    rule(/(\d)\s?x\s?(?=\d)|([\d)])\s?×\s?(?=\(?\d)/g, (_, x, sign) => `${x ?? sign} ${times} `),
    rule(new RegExp(String.raw`(\d)x(?=\s(?:${TIMES})(?![\p{L}\p{M}]))`, "gu"), hindi ? "$1 गुना" : "$1 times"),
    rule(/(\d)\s?÷\s?(?=\d)/g, "$1 divided by "),
    // "5 - 3", "3x - 5" and "100-45 is 55"
    rule(/(\d)\s+[-−–]\s+(?=\d|[xyzX]\b)|(?<=(?:\d(?=[abcnxyz])|(?:^|[\s(=])(?=[xyzX]))([a-zX](?: squared?| cubed?)?))\s+[-−–]\s+(?=\(?(?:\d|[a-zX]\b))/g, "$1 minus "),
    rule(/(?<![\d.,/:-])(\d+)[-−–](\d+)(?=\s?(?:=|is|equals)\s?(\d+)\b)/g, (all, from, less, left) => (Number(from) - Number(less) === Number(left) ? `${from} minus ${less}` : all)),
    rule(/(\d)\s?\/\s?(?=\d)/g, "$1 by "),
    rule(/(?<![\w-])(\d+)[-–](\d+)(?![\w-])/g, (_, from, to) => from + upTo(to) + to),
    rule(/(?<=[\p{L}\p{M}]{2})\s?\/\s?(?=[\p{L}\p{M}]{2})(?!or\b)/gu, ` ${or} `),
    rule(/#(?=\d)|\bNo\.\s?(?=\d)/g, "number "),
    // In the name of a file, the full stop would be heard as a pause.
    rule(/(?<=[\p{L}\p{N}])\.(?=(?:[a-z]{2,4}|mp[34])\b)/gu, " dot "),
    rule(/(?<=[\p{L}\p{N}])_+(?=[\p{L}\p{N}])/gu, " "),
  ];
};

/** The program for Hindi reads capital letters one by one, but tries to say longer words of them. */
const names: Rule[] = [
  rule(new RegExp(String.raw`\$\s?(${NUMBER}(?:\s?(?:${SCALE}))?)`, "gu"), "$1 dollars"),
  rule(/\b(?:RAM|ROM|PIN|SIM|PAN|LAN|WAN|GIF|ZIP|RAR|SUM|IF)\b/g, (word) => word.toLowerCase()),
  rule(/\b(?:UPI|IRCTC|IMPS|ICICI|UPSC|ICSE|NCERT)\b/g, spelled),
  rule(/\bDr\./g, "Doctor"), rule(/डॉ\.?(?=\s)/g, "डॉक्टर"), rule(/\bMr\./g, "Mister"), rule(/\bMrs\./g, "Missus"), rule(/\bvs\b\.?/g, "versus"), rule(/\betc\b\.?/g, "etcetera"),
  rule(/\b(\d{1,2})(?:st|nd|rd|th)\b/g, (_, n) => inOrder(Number(n))),
  // It leaves this one out, and two sentences would run together.
  rule(/\s?[।॥]+/g, "."),
];

/** Who writes 3,96,000 thinks in lakhs. */
const ENGLISH: Rule[] = [...signs(false), rule(/\b\d{1,3}(?:,\d\d)+,\d{3}\b(?:\.\d+)?/g, inWords)];

/** An English sentence in a Hindi reply, with the same voice. It would hear every digit in Hindi. */
const ENGLISH_IN_HINDI: Rule[] = [...signs(false), ...names, rule(/(?<=\d)(?=[a-rt-z](?![a-z]))/g, " "), rule(new RegExp(NUMBER, "g"), inWords)];

/** Whether 7 or 60 is said in it, alone or before "thousand", "lakh" or "crore". सात and साठ sound the same in these voices: 7,000 was understood as 60,000. */
const unclear = (n: number): boolean => [1, 1e3, 1e5, 1e7].some((size) => [7, 60].includes(Math.floor(n / size) % 100));
/** Without a comma, 1960 is mostly a year. */
const inHinglish = (digits: string): string => (/^1[1-9]\d[1-9]$|^1[1-9][1-9]0$/.test(digits) ? `${inEnglish(Number(digits.slice(0, 2)))} ${digits[2] === "0" ? "oh " : ""}${inEnglish(Number(digits.slice(2)))}` : inWords(digits));

const HINDI: Rule[] = [
  ...signs(true), ...names,
  // What is measured. A version or a mark is not.
  rule(new RegExp(String.raw`(?<![\d.,])(\d{1,2})\.5(?=\s?(?:${SCALE}|घंट|साल|महीन|किलो|गुना|डिग्री|degree|kilo))`, "gu"), (_, n) => andAHalf(Number(n))),
  // Where no 60 can be meant, 7 stays in Hindi: "7 बजे", "साढ़े 7", "7 से 8 घंटे", "6 7 दिन".
  // And so does "7वीं".
  rule(new RegExp(String.raw`(?<=(\d (?:से )?|साढ़े |सवा |पौने )?)(${NUMBER})(?!\d|व[ाीे])(?=(\s?बज|\s(?:से )?\d)?([a-z])?)`, "gu"), (_, before, digits, after, letter) => {
    const [n = "", decimals] = digits.split(".");
    if (!before && !after && unclear(whole(n))) return inHinglish(digits) + (letter ? " " : "");
    return n.replaceAll(",", "") + (decimals ? ` point ${spelled(decimals)}` : "");
  }),
  // The "y" that everybody says in it. Without it written out, "देखिए, सर।" was not understood.
  rule(/(?<=[िइ])ए(?![\p{L}\p{M}])/gu, "ये"),
  // With the "r" at the end that everybody here says.
  rule(/\bsir\b/gi, "सर"), rule(/\bma['’]?am\b/gi, "मैम"), rule(/\bboss\b/gi, "बॉस"),
];

/** `hindi` if the voice reads by the rules of Hindi. */
export const speakable = (text: string, hindi: boolean): string => (!hindi ? ENGLISH : inHindi(text) ? HINDI : ENGLISH_IN_HINDI).reduce((words, change) => change(words), text);
