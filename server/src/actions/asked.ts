import type { MemoryParameters, RemindersParameters, RoutinesParameters } from "../../../shared/generated/typescript/actions.ts";
import { meansAll } from "./match.ts";
import { cut } from "./results.ts";

/**
 * What the user's own words ask for, and what they are asked. Looking at the screen and reading what was copied happens only when the user
 * asks for it (10.3). And while text from outside is in play, a hidden order in it could have something typed, saved, forgotten or cancelled
 * (17.2). A rule that only the model keeps is no protection, so these are checked here. Whoever says it in words that are missing here is
 * asked once more, and nothing else happens.
 */
const words = (list: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, "iu");

export type Kind = "screen" | "copied" | "typing" | "reminding" | "cancelling" | "forgetting" | "undoing";
const WORDS: Record<Kind, RegExp> = {
  screen: words(
    "screens?|screenshot|windows?|desktop|display|monitor|page|error|message|warning|dialogue?|pop-?up|picture|image|photo|chart|graph|diagram|table|form|button|icon|menu|slide|video|" +
    "this|that|these|those|it|here|there|below|above|look\\w*|see|seeing|show\\w*|visible|" +
    // "is" alone would also be the English word.
    "yeh|ye|is(?:ko|ka|ki|ke|me|mein|se)|us(?:ko|ka|ki|ke|me|mein)|yahan?|wahan?|upar|neeche|niche|dekh\\w*|dikh\\w*|" +
    "स्क्रीन\\p{L}*|स्क्रीनशॉट|विंडो|डेस्कटॉप|पेज|एरर|मैसेज|मेसेज|फ़?ोटो|इमेज|चार्ट|बटन|मेन्यू|मेनू|यह|ये|इस|इसे|इसको|इसका|इसकी|इसके|इसमें|उस|उसे|उसको|उसमें|यहाँ|यहां|वहाँ|वहां|ऊपर|नीचे|देख[\\p{L}\\p{M}]*|दिख[\\p{L}\\p{M}]*|दिखा[\\p{L}\\p{M}]*"),
  copied: words("cop(?:y|ied|ies|ying)|clip ?board|past(?:e|ed|ing)|cut|kopi|क्लिप ?बोर्ड|कॉपी|कापी|पेस्ट|चिपका[\\p{L}\\p{M}]*"),
  typing: words(
    "typ(?:e|ed|es|ing)|writ(?:e|es|ing|ten)|enter(?:ed)?|fill(?:ed)?|past(?:e|ed|ing)|put|insert|dictat\\w*|repl(?:y|ies)|answer|send|message|msg|say|tell (?:him|her|them)|" +
    "likh\\w*|bhar\\w*|daal\\w*|dal(?:o|na|do|dena|dijiye)|bhej\\w*|jawab|bol(?:o|na|do|dena|dijiye)|" +
    "टाइप|लिख[\\p{L}\\p{M}]*|भर[\\p{L}\\p{M}]*|डाल[\\p{L}\\p{M}]*|भेज[\\p{L}\\p{M}]*|जवाब|रिप्लाई|पेस्ट|मैसेज|मेसेज|बोल[\\p{L}\\p{M}]*"),
  reminding: words(
    "remind\\w*|alarms?|timers?|wake|alert|notify|tell me|let me know|don't (?:let me )?forget|at \\d{1,2}|o'?clock|minutes?|hours?|" +
    "yaad|jaga\\w*|utha\\w*|bata\\w*|baje|minat|ghant[ae]|याद|जगा[\\p{L}\\p{M}]*|उठा[\\p{L}\\p{M}]*|बता[\\p{L}\\p{M}]*|बजे|मिनट|घंटे|घंटा|घण्टे|अलार्म|टाइमर|रिमाइंडर|रिमाइंड"),
  cancelling: words(
    "cancel\\w*|delet\\w*|remov\\w*|stop\\w*|clear\\w*|drop|switch\\w* off|turn\\w* off|end|kill|forget|snooz\\w*|later|" +
    "hata\\w*|band|rehne|mat|mita\\w*|bhool\\w*|bhul\\w*|baad mein|कैंसल|कैंसिल|रद्द|हटा[\\p{L}\\p{M}]*|बंद|बन्द|रहने|मत|मिटा[\\p{L}\\p{M}]*|भूल[\\p{L}\\p{M}]*|डिलीट|डिलिट|रोक[\\p{L}\\p{M}]*|स्नूज़|स्नूज|बाद में"),
  forgetting: words(
    "forget|forgot(?:ten)?|delet\\w*|remov\\w*|clear\\w*|eras\\w*|wipe|not remember|" +
    "bhool\\w*|bhul\\w*|hata\\w*|mita\\w*|भूल[\\p{L}\\p{M}]*|भुला[\\p{L}\\p{M}]*|हटा[\\p{L}\\p{M}]*|मिटा[\\p{L}\\p{M}]*|डिलीट|डिलिट|फॉरगेट"),
  undoing: words("undo\\w*|back|revert\\w*|restor\\w*|revers\\w*|wrong|mistake|wapas\\w*|vapas\\w*|galat|galti|pehle jaisa|अनडू|अनडु|वापस|वापिस|गलत|ग़लत|गलती|ग़लती|पहले जैसा"),
};

/** Whether the user's own words of this turn ask for something like that. */
export const asksFor = (kind: Kind, said: string): boolean => WORDS[kind].test(said.normalize("NFC"));

// -- What the user is asked, in finished words ------------------------------------------------------

/** Everything that a step does, with every address and every text in it. */
const inWords = ({ action, parameters }: { action: string; parameters?: string }): string => {
  let values: Record<string, unknown> = {};
  try { values = JSON.parse(parameters?.trim() || "{}") as Record<string, unknown>; } catch { /* It will not be saved. */ }
  const { url, site, name, target } = values as Record<string, string | undefined>;
  const id = action.replaceAll("_", ".");
  if (id === "web.open") return `open ${url ?? site ?? "a website"}`;
  if (id === "app.open") return `open ${name ?? "an app"}${target ? ` with ${target}` : ""}`;
  const all = Object.entries(values).map(([key, value]) => `${key.replaceAll("_", " ")} ${typeof value === "string" ? value : JSON.stringify(value)}`);
  return `${action.replace(/[._]/g, " ")}${all.length ? ` (${all.join(", ")})` : ""}`;
};

export const askToRemember = ({ text = "" }: MemoryParameters, hindi: boolean): string =>
  (hindi ? `क्या मैं यह हमेशा के लिए याद रखूँ? "${cut(text, 300)}"` : `Shall I remember this for good? "${cut(text, 300)}"`);

export const askToForget = ({ text = "" }: MemoryParameters, hindi: boolean): string => {
  if (meansAll(text)) return hindi ? "क्या मैं आपके बारे में सब कुछ भूल जाऊँ?" : "Shall I forget everything that I remember about you?";
  return hindi ? `क्या मैं यह भूल जाऊँ? "${cut(text, 200)}"` : `Shall I forget this? "${cut(text, 200)}"`;
};

export const askForRoutine = ({ op, name = "", phrases = [], schedule, steps }: RoutinesParameters, hindi: boolean): string => {
  const what = steps?.map(inWords).join("; ");
  const says = phrases.map((phrase) => `"${cut(phrase, 60)}"`).join(", ");
  if (op === "delete") return hindi ? `क्या मैं routine ${name} हटा दूँ?` : `Shall I delete the routine ${name}?`;
  return cut(hindi
    ? `क्या मैं routine ${name} save कर दूँ?${schedule ? ` समय: ${schedule}.` : ""}${says ? ` यह इन शब्दों से चलेगा: ${says}.` : ""}${what ? ` यह करेगा: ${what}.` : ""}`
    : `Shall I save the routine ${name}?${schedule ? ` It runs at this time: ${schedule}.` : ""}${says ? ` It also runs when you say ${says}.` : ""}${what ? ` It does this: ${what}.` : ""}`, 900);
};

export const askAboutReminder = ({ op, text = "", when, repeat, duration }: RemindersParameters, hindi: boolean): string => {
  const [what, time] = [cut(text, 200), when?.replace("T", " ") ?? (duration ? `${Math.max(1, Math.round(duration / 60))} min` : "")];
  if (op === "create") return hindi ? `क्या मैं यह याद दिलाऊँ? "${what}", ${time}${repeat ? `, ${repeat}` : ""}` : `Shall I remind you of this? "${what}", ${time}${repeat ? `, ${repeat}` : ""}`;
  if (meansAll(text)) return hindi ? "क्या मैं सारे reminders cancel कर दूँ?" : "Shall I cancel all reminders?";
  return hindi ? `क्या मैं यह reminder बदल दूँ या हटा दूँ? "${what}"` : `Shall I change or cancel this reminder? "${what}"`;
};
