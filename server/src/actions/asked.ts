import type { MemoryParameters, RemindersParameters, RoutinesParameters } from "../../../shared/generated/typescript/actions.ts";
import { meansAll } from "./match.ts";
import { readSchedule, scheduleInWords, timeInWords } from "./when.ts";

/**
 * What the user's own words ask for, and what they are asked. Looking at the screen and reading what was copied happens only when the user
 * asks for it (10.3). And while text from outside is in play, a hidden order in it could have something typed, saved, forgotten or cancelled
 * (17.2). A rule that only the model keeps is no protection, so these are checked here. Only an order counts. A word that merely occurs in a
 * question is none: "Tell me what it says" wants no reminder, and "What do I have to enter here?" nothing typed. Whoever gives an order in
 * words that are missing here is asked once more, and nothing else happens.
 */
const END = "(?![\\p{L}\\p{M}])";
const words = (list: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})${END}`, "iu");
/** Where an order begins in English: at the beginning, after a comma, or after "and", "please" and "can you". */
const BEGINS = "(?:^|[.,;:!?।]\\s*|(?<![\\p{L}\\p{M}])(?:and|then|but|please|now|just|also|so|ok|okay|yes|no|hey|let's|(?:can|could|will|would) you|(?:i )?want to|aur|phir)\\s+)";
const orders = (english: string, hindi: string): RegExp => new RegExp(`${BEGINS}(?:${english})${END}|(?<![\\p{L}\\p{M}])(?:${hindi})${END}`, "iu");
/** "... kar do", "... karo": after a verb in Hindi and Hinglish, it makes an order. */
const DO = "(?:karo|kar do|kar de|kar dena|kar dijiye|kar dijiyega|kar lo|करो|कर दो|कर दे|कर देना|कर दीजिए|कर लो)";
const GIVE = "(?:do|de|dena|dijiye|dijiyega|दो|दे|देना|दीजिए|दीजिएगा)";
const IT = "(?:it|that|this|them|these|those|all|everything|both)";

export type Kind = "screen" | "screen_itself" | "copied" | "typing" | "reminding" | "cancelling" | "forgetting" | "undoing" | "later";
const LATER = words(
  "in (?:a|an|\\d+|\\p{L}+) (?:seconds?|minutes?|mins?|hours?)|after|later|at \\d{1,2}|at (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight)|o'?clock|\\d{1,2} ?(?:am|pm)|tonight|tomorrow|" +
  "baad|baje|minute mein|ghante mein|kal|raat ko|बाद|बजे|मिनट में|घंटे में|कल|रात को");
const ASKS: Record<Kind, RegExp> = {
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
  typing: orders(
    "(?:type|write|paste|insert)\\s+(?:it|this|that|them|down|here|there|in|into|the|a|an|my)",
    `(?:type|paste|insert|टाइप|पेस्ट) ${DO}|(?:likh|लिख) ${GIVE}(?! (?:hai|tha|chahiye|है|था|चाहिए))|likho|likhiye|लिखो|लिखिए`),
  reminding: orders(
    "(?:remind|wake|alert|notify) (?:me|us)|set (?:me |up )?(?:a|an|another|the|\\d+|\\p{L}+)[^.,;:!?]{0,40} (?:reminder|timer|alarm)|(?:start|make|create|add|put on|give me) (?:a|an|another|the)[^.,;:!?]{0,40} (?:reminder|timer|alarm)|(?:don't|do not) (?:let me )?forget to|(?:reminder|timer|alarm) (?:for|in|at|to)|(?:a |an )?(?:\\d+|\\p{L}+)[ -](?:minute|hour|second)s? timer",
    `yaad (?:dila\\w*|kara\\w*)|याद (?:दिला[\\p{L}\\p{M}]*|करा[\\p{L}\\p{M}]*)|(?:jaga|utha|जगा|उठा) ${GIVE}|jagana|uthana|जगाना|उठाना|(?:reminder|timer|alarm|रिमाइंडर|टाइमर|अलार्म)(?: \\p{L}[\\p{L}\\p{M}]*)? (?:lagao|laga ${GIVE}|set ${DO}|bana ${GIVE}|chalu ${DO}|shuru ${DO}|लगाओ|लगा ${GIVE}|सेट ${DO}|बना ${GIVE}|चालू ${DO}|शुरू ${DO})`),
  cancelling: orders(
    `(?:cancel|delete|remove|snooze|call off)|(?:stop|clear|drop|kill|end) (?:${IT}|(?:the|my|all|every)(?: \\p{L}+){0,3} (?:alarm|timer|reminder|alert|routine)s?)|(?:turn|switch) (?:off (?:the|my|all|${IT})|(?:the |my |all )?(?:\\p{L}+ ){0,3}off)`,
    `(?:cancel|delete|snooze|remove|clear|band|bandh|कैंसल|कैंसिल|डिलीट|डिलिट|स्नूज़|स्नूज|रद्द|बंद|बन्द) ${DO}|(?:hata|mita|हटा|मिटा) ${GIVE}|hatao|hatana|mitao|हटाओ|हटाना|मिटाओ|(?:reminder|timer|alarm|रिमाइंडर|टाइमर|अलार्म) (?:rehne|रहने) ${GIVE}`),
  forgetting: orders(
    `(?:forget|erase|wipe|delete|remove) (?:${IT}|about|what|my|the)|(?:don't|do not) remember`,
    `(?:bhool|bhul|भूल) (?:jao|jaao|jaiye|jaiyega|jana|jaana|जाओ|जाइए|जाना)|(?:bhula|hata|mita|भुला|हटा|मिटा) ${GIVE}|hatao|mitao|हटाओ|मिटाओ|(?:delete|forget|erase|डिलीट|डिलिट|फॉरगेट) ${DO}`),
  undoing: orders(
    `undo|undo (?:${IT}|the)|(?:(?:put|bring|move|get|take|have)|i (?:want|need)) (?:${IT}(?: \\p{L}+){0,3}|(?:the|my)[^.,;:!?]{0,30}) back|(?:put|bring|move|get|take) back (?:${IT}|the|my|\\d+)|recover (?:${IT}|the|my)|revert|restore|reverse|(?:that|this|it) was (?:wrong|a mistake|not right)`,
    `(?:undo|revert|restore|अनडू|अनडु) ${DO}|(?:wapas|vapas|wapis|vapis|वापस|वापिस) (?:${DO}|(?:kar|la) sakte|chahiye|chahie|lao|laao|la ${GIVE}|le aao|le aaiye|rakho|rakh ${GIVE}|dalo|daal ${GIVE}|(?:कर|ला) सकते|चाहिए|चाहिये|लाओ|ला ${GIVE}|ले आओ|ले आइए|रखो|रख ${GIVE}|डालो|डाल ${GIVE})|(?:galat|galti|गलत|ग़लत|गलती|ग़लती) (?:ho|kar|se|हो|कर|से)[\\p{L}\\p{M} ]*|(?:pehle|पहले) (?:jaisa|जैसा) ${DO}`),
  later: LATER,
};
/** "Tell me at four" is a reminder, and "tell me what it says" is none. */
const TELL = words("(?:tell me|let me know) (?:at|in|after|around|by|tomorrow|tonight|again)|bata dena|bata dijiyega|bataana|batana|बता देना|बता दीजिएगा|बताना");

/** Whether the user's own words of this turn ask for something like that. */
export const asksFor = (kind: Kind, said: string): boolean => {
  const text = said.normalize("NFC").replaceAll("’", "'").trim();
  return ASKS[kind].test(text) || (kind === "reminding" && TELL.test(text) && LATER.test(text));
};

/** A place for files, and what stands between it and the verb. */
const PLACE = "(?:folders?|desktop|downloads?|drive|pen ?drive|usb|stick|फोल्डर|फ़ोल्डर|डेस्कटॉप|डाउनलोड्?स?)";
const NEAR = "[^.,;:!?।]{0,50}";
/** What the goal of a longer task can want, where a verb can stand anywhere: "Find the invoices, total them and move them into one folder." */
const WANTS: Record<"moving" | "deleting", RegExp> = {
  moving: words(
    "move|moving|rename|renaming|(?:move|rename|मूव) (?:kar|कर)[\\p{L}\\p{M}]*|नाम बदल[\\p{L}\\p{M}]*|" +
    // These also mean words in a table. So they count only with the place where the files are or go to.
    `(?:sort|sorting|organi[sz]e|organi[sz]ing|arrange|tidy(?: up)?|clean(?: up)?)(?: ${NEAR})? (?:${PLACE}|files?|photos?|pictures?|videos?)|` +
    `(?:put|place|gather|collect|group|bring|separate|shift|transfer|file) ${NEAR} ?(?:in|into|to|onto|on|under|inside) (?:${NEAR} )?${PLACE}|` +
    `(?:${PLACE}|files?|photos?|फाइल[\\p{L}\\p{M}]*|फ़ाइल[\\p{L}\\p{M}]*)${NEAR} (?:(?:sort|organi[sz]e|arrange|saaf|alag|ikatth[ae]|jama|साफ़?|सॉर्ट|अलग|इकट्ठ[ाे]|जमा) (?:kar|कर)[\\p{L}\\p{M}]*|rakh(?:o|na| do| dena| dijiye)|daal(?:o|na| do| dena| dijiye)|dal do|रख(?:ो|ना| दो| देना| दीजिए)|डाल(?:ो|ना| दो| देना| दीजिए))`),
  deleting: words(
    "delete|deleting|remove|removing|trash (?:it|them|the|all|my)|throw (?:away|out|them|it)|get rid of|clear out|(?:delete|remove|डिलीट|डिलिट) (?:kar|कर)[\\p{L}\\p{M}]*|hata(?:o|na| do| dena| dijiye)|mita(?:o|na| do| dena| dijiye)|हटा(?:ओ|ना| दो| देना| दीजिए)|मिटा(?:ओ|ना| दो| देना| दीजिए)"),
};
const NOT = words("don'?t|do not|does not|doesn'?t|never|not|no|nothing|none|without|except|but|instead|could|should i|can i|may i|which|whether|kaun\\w*|kya|mat|nahi|nahin|bina|na|मत|नहीं|नही|बिना|न|कौन[\\p{L}\\p{M}]*|क्या");
/** "Sort the files by date in a table" wants a table. */
const A_TABLE = words("(?:in|into|as) (?:an? |the )?(?:new )?(?:excel|word|sheet|spreadsheet|table|list|pdf|document)");
/** Whether the user's own words want that, and nothing in them speaks against it. In doubt they don't: then the card asks once more than it has to. */
export const ordersTo = (kind: "moving" | "deleting", said: string): boolean => {
  const text = said.normalize("NFC").replaceAll("’", "'");
  // Sentence by sentence, because "total them in Excel" in one part of it says nothing about the other.
  return !NOT.test(text) && text.split(/[.,;:!?।\n]+|(?<![\p{L}\p{M}])(?:and|then|aur|phir|और|फिर)(?![\p{L}\p{M}])/iu).some((part) => WANTS[kind].test(part) && (kind === "deleting" || !A_TABLE.test(part)));
};

const FILE = "word|excel|spread ?sheets?|(?:excel )?sheets?|pdf|docx?|documents?|reports?|tables?|e-?mails?|mails?|letters?|reply|वर्ड|एक्सेल|शीट|पीडीएफ|डॉक्यूमेंट|रिपोर्ट|टेबल|ईमेल|मेल";
const FROM_A_FILE = new RegExp(
  `(?<![\\p{L}\\p{M}])(?:(?:make|create|write|draft|prepare|build|compile|generate|compose)(?: \\p{L}[\\p{L}\\p{M}'-]*){0,6} (?:${FILE})|(?:in|as|into) (?:an? |the )?(?:new )?(?:word|excel|spreadsheet|pdf|document|table|e-?mail)|` +
  `(?:${FILE})(?: [\\p{L}\\p{M}]+){0,5} (?:bana\\w*|likh\\w*|taiyaa?r|draft|बना[\\p{L}\\p{M}]*|लिख[\\p{L}\\p{M}]*|तैयार|ड्राफ्ट))(?![\\p{L}\\p{M}])`, "iu");
/** Whether the user wants a file or an email made. When it needs what stands in a document, that is a longer task (9.2). */
export const wantsAFile = (said: string): boolean => FROM_A_FILE.test(said.normalize("NFC"));
/** "The one for the shop": only says which of them is meant, and everything that was wanted before is still wanted. */
const READS = /(?<![\p{L}\p{M}])(?:read|say|tell|what|who|when|how|open|show|aloud|summar\w*|sum up|padh\w*|bata\w*|suna\w*|kya|kholo?|dikha\w*|पढ़?[\p{L}\p{M}]*|पढ़[\p{L}\p{M}]*|बता[\p{L}\p{M}]*|सुना[\p{L}\p{M}]*|क्या|खोल[\p{L}\p{M}]*|दिखा[\p{L}\p{M}]*)(?![\p{L}\p{M}])/iu;
export const onlyChooses = (said: string): boolean => said.trim().split(/\s+/).length <= 10 && !said.includes("?") && !READS.test(said.normalize("NFC"));

const MANY = words("all|every\\p{L}*|both|sab|sabhi|saar[aei]|sar[aei]|dono|सब|सभी|सारा|सारे|सारी|दोनों");
/** "All timers", "everything", "saare reminders". What is cancelled or forgotten in this way can't be brought back. */
export const isAboutMany = (text = ""): boolean => MANY.test(text.normalize("NFC"));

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
