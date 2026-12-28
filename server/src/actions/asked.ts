import type { MemoryParameters, RemindersParameters, RoutinesParameters } from "../../../shared/generated/typescript/actions.ts";
import { meansAll } from "./match.ts";
import { readSchedule, scheduleInWords, timeInWords } from "./when.ts";

/**
 * What the user's own words ask for, and what they are asked. Looking at the screen and reading what was copied happens only when the user
 * asks for it (10.3). And while text from outside is in play, a hidden order in it could have something typed, saved, forgotten or cancelled
 * (17.2). A rule that only the model keeps is no protection, so these are checked here. Whoever says it in words that are missing here is
 * asked once more, and nothing else happens.
 */
const words = (list: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, "iu");

export type Kind = "screen" | "copied" | "typing" | "reminding" | "cancelling" | "forgetting" | "undoing" | "later" | "screen_itself";
const WORDS: Record<Kind, RegExp> = {
  screen: words(
    "screens?|screenshot|windows?|desktop|display|monitor|page|error|message|warning|dialogue?|pop-?up|picture|image|photo|chart|graph|diagram|table|form|button|icon|menu|slide|video|" +
    "this|that|these|those|it|here|there|below|above|look\\w*|see|seeing|show\\w*|visible|" +
    // "is" alone would also be the English word.
    "yeh|ye|is(?:ko|ka|ki|ke|me|mein|se)|us(?:ko|ka|ki|ke|me|mein)|yahan?|wahan?|upar|neeche|niche|dekh\\w*|dikh\\w*|" +
    "स्क्रीन\\p{L}*|स्क्रीनशॉट|विंडो|डेस्कटॉप|पेज|एरर|मैसेज|मेसेज|फ़?ोटो|इमेज|चार्ट|बटन|मेन्यू|मेनू|यह|ये|इस|इसे|इसको|इसका|इसकी|इसके|इसमें|उस|उसे|उसको|उसमें|यहाँ|यहां|वहाँ|वहां|ऊपर|नीचे|देख[\\p{L}\\p{M}]*|दिख[\\p{L}\\p{M}]*|दिखा[\\p{L}\\p{M}]*"),
  /** Without the words that can mean anything: "this", "it", "here". */
  screen_itself: words(
    "screens?|screenshot|windows?|desktop|display|monitor|error|warning|dialogue?|pop-?up|button|icon|menu|on (?:the |my )?(?:page|tab)|look at|do you see|can you see|" +
    "screen par|dekh(?:o|na|kar|ke|iye)|स्क्रीन\\p{L}*|स्क्रीनशॉट|विंडो|डेस्कटॉप|एरर|बटन|मेन्यू|मेनू|देख(?:ो|ना|कर|के|िए)?"),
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
  later: words(
    "in (?:a|an|\\d+|\\p{L}+) (?:seconds?|minutes?|mins?|hours?)|after|later|at \\d{1,2}|at (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight)|o'?clock|\\d{1,2} ?(?:am|pm)|tonight|tomorrow|" +
    "baad|baje|minute mein|ghante mein|kal|raat ko|बाद|बजे|मिनट में|घंटे में|कल|रात को"),
  undoing: words("undo\\w*|back|revert\\w*|restor\\w*|revers\\w*|wrong|mistake|wapas\\w*|vapas\\w*|galat|galti|pehle jaisa|अनडू|अनडु|वापस|वापिस|गलत|ग़लत|गलती|ग़लती|पहले जैसा"),
};

/** Whether the user's own words of this turn ask for something like that. */
export const asksFor = (kind: Kind, said: string): boolean => WORDS[kind].test(said.normalize("NFC"));

// -- What the user is asked, in finished words ------------------------------------------------------

/** Actions without anything in them that could be somebody else's: no name, no address, no text. */
const PLAIN: Record<string, string> = { "system.lock": "lock the PC", "system.sleep": "put the PC to sleep", "system.screenshot": "take a screenshot", "pc.status": "say how the PC is", "pc.slow": "look what makes the PC slow" };
/**
 * "Lock the PC in ten minutes." It runs once, and is gone. It opens, sends and keeps nothing, so nobody could want anything with it but the
 * user, who has just asked for something to happen later. Then nobody has to be asked, whatever was read before.
 */
const HARMLESS = /^(?:system[._](?:lock|sleep|volume|media|brightness|bluetooth)|app[._](?:close|minimise)|pc[._](?:status|slow))$/;
export const isHarmlessOnce = ({ op, schedule = "", steps = [] }: RoutinesParameters, said: string): boolean => {
  const plan = readSchedule(schedule);
  return op === "create" && plan !== undefined && "once" in plan && steps.length > 0 && steps.every(({ action }) => HARMLESS.test(action)) && asksFor("later", said);
};

/** Everything that a step does, with every address and every text in it. */
const inWords = ({ action, parameters }: { action: string; parameters?: string }): string => {
  let values: Record<string, unknown> = {};
  try { values = JSON.parse(parameters?.trim() || "{}") as Record<string, unknown>; } catch { /* It will not be saved. */ }
  const { url, site, name, target } = values as Record<string, string | undefined>;
  const id = action.replaceAll("_", ".");
  if (PLAIN[id]) return PLAIN[id];
  if (id === "web.open") return `open ${url ?? site ?? "a website"}`;
  if (id === "app.open") return `open ${name ?? "an app"}${target ? ` with ${target}` : ""}`;
  const all = Object.entries(values).map(([key, value]) => `${key.replaceAll("_", " ")} ${typeof value === "string" ? value : JSON.stringify(value)}`);
  return `${action.replace(/[._]/g, " ")}${all.length ? ` (${all.join(", ")})` : ""}`;
};

/** Never cut: a yes to half of it would be one to the rest as well. What is too long is not asked at all. */
const plain = (text: string): string => text.replace(/\s+/g, " ").trim();
const OFTEN: Record<NonNullable<RemindersParameters["repeat"]>, [string, string]> = { daily: ["every day", "रोज़"], weekdays: ["every weekday", "Monday से Friday"], weekly: ["every week", "हर हफ़्ते"], monthly: ["every month", "हर महीने"], yearly: ["every year", "हर साल"] };

export const askToRemember = ({ text = "" }: MemoryParameters, hindi: boolean): string =>
  (hindi ? `क्या मैं यह हमेशा के लिए याद रखूँ? "${plain(text)}"` : `Shall I remember this for good? "${plain(text)}"`);

export const askToForget = ({ text = "" }: MemoryParameters, hindi: boolean): string => {
  if (meansAll(text)) return hindi ? "क्या मैं आपके बारे में सब कुछ भूल जाऊँ?" : "Shall I forget everything that I remember about you?";
  return hindi ? `क्या मैं यह भूल जाऊँ? "${plain(text)}"` : `Shall I forget this? "${plain(text)}"`;
};

/** `timeZone` and `now` are for the times, which are said as people say them. */
export const askForRoutine = ({ op, name = "", phrases = [], schedule: plan, steps }: RoutinesParameters, hindi: boolean, timeZone: string, now = new Date()): string => {
  const schedule = plan?.trim() ? scheduleInWords(plan, timeZone, now, hindi) : "";
  const what = steps?.map(inWords).join("; ");
  const says = phrases.map((phrase) => `"${plain(phrase)}"`).join(", ");
  if (op === "delete") return hindi ? `क्या मैं routine ${name} हटा दूँ?` : `Shall I delete the routine ${name}?`;
  return hindi
    ? `क्या मैं routine ${name} save कर दूँ?${schedule ? ` यह ${schedule} चलेगा।` : ""}${says ? ` इन शब्दों से भी चलेगा: ${says}.` : ""}${what ? ` यह करेगा: ${what}.` : ""}`
    : `Shall I save the routine ${name}?${schedule ? ` It runs ${schedule}.` : ""}${says ? ` It also runs when you say ${says}.` : ""}${what ? ` It does this: ${what}.` : ""}`;
};

export const askAboutReminder = ({ op, text = "", when, repeat, duration }: RemindersParameters, hindi: boolean, timeZone: string, now = new Date()): string => {
  const [what, time] = [plain(text), when ? timeInWords(when, timeZone, now, hindi) : duration ? (hindi ? `${Math.max(1, Math.round(duration / 60))} मिनट में` : `in ${Math.max(1, Math.round(duration / 60))} minutes`) : ""];
  const again = repeat ? (hindi ? `, और फिर ${OFTEN[repeat][1]}` : `, and then ${OFTEN[repeat][0]}`) : "";
  if (op === "create") return hindi ? `क्या मैं यह याद दिलाऊँ? "${what}", ${time}${again}` : `Shall I remind you of this? "${what}", ${time}${again}`;
  if (meansAll(text)) return hindi ? "क्या मैं सारे reminders cancel कर दूँ?" : "Shall I cancel all reminders?";
  return hindi ? `क्या मैं यह reminder बदल दूँ या हटा दूँ? "${what}"` : `Shall I change or cancel this reminder? "${what}"`;
};
