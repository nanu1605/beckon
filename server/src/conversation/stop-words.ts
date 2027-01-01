/**
 * "Stop", "never mind" and "रुक जाओ" need no answer (spec 7.7). The app has fallen silent already when somebody talks over it,
 * and now it stays so. Only when nothing else was said: "Stop the music" is a wish.
 */
const STOPS = new Set([
  "stop", "stop it", "stop that", "stop now", "stop talking", "stop everything", "stop stop", "cancel", "cancel it", "cancel that", "never mind", "nevermind", "forget it", "leave it", "enough", "that's enough", "quiet", "be quiet",
  "shut up", "wait", "wait wait", "wait stop", "stop wait", "wait a moment", "wait a minute", "wait a second", "hold on", "one minute", "ruk", "ruko", "ruk jao", "ruk jaiye", "rukiye", "rehne do", "rahne do", "rehne dijiye", "bas", "bas bas", "bas karo", "ek minute", "chup", "chup karo", "chup ho jao", "chhodo", "chodo",
  "रुक", "रुको", "रुको रुको", "रुक जाओ", "रुक जाइए", "रुकिए", "रुकिये", "रहने दो", "रहने दीजिए", "रहने दें", "बस", "बस बस", "बस करो", "बस कीजिए", "चुप", "चुप करो", "चुप हो जाओ", "छोड़ो", "छोड़ दो", "छोड़िए", "एक मिनट", "एक मिनट रुको", "रुको एक मिनट", "वेट", "स्टॉप", "कैंसल", "कैंसिल", "कैंसल करो",
].map((words) => words.normalize("NFD")));

/** These also end a longer task (7.7). Every other "stop" leaves it alone (0015). "Sab band kar do" is none of them: it can mean the windows, the lights or the music. */
const ALL = /^(?:(?:stop|cancel) (?:everything|it all|all of it)|sab ?kuch (?:stop|cancel) (?:karo|kar do)|sab ?kuch rok(?:o| do)|sab (?:stop (?:karo|kar do)|rok(?:o| do))|सब ?कुछ (?:स्टॉप|कैंसल) (?:करो|कर दो)|सब ?कुछ रोक(?:ो| दो)|सब रोक(?:ो| दो))$/u;
export const stopsAll = (words: string): boolean => ALL.test(plainly(words).normalize("NFC"));

/** What people say beside it, and what changes nothing. */
const BESIDE = /(?<![\p{L}\p{M}])(?:please|okay|ok|now|sterling|vesper|sir|yaar|प्लीज\u093c?|ओके|यार|अब|स्टर्लिंग|वेस्पर)(?![\p{L}\p{M}])/gu;

export const isStop = (words: string): boolean => {
  const plain = words.normalize("NFD").toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}']+/gu, " ").trim();
  return STOPS.has(plain) || STOPS.has(plain.replace(BESIDE, " ").replace(/ +/g, " ").trim());
};

/** While something waits for an approval or counts down, these mean "Cancel". Alone, "no" is an answer like any other. */
const NOES = new Set([
  "no", "no no", "no thanks", "no thank you", "don't", "do not", "don't do it", "don't do that", "nahi", "nahin", "nahi nahi", "mat karo", "nahi karna", "rehne do", "नहीं", "नहीं नहीं", "ना", "मत करो", "नहीं करना", "नहीं करना है", "मत करना", "नो",
].map((words) => words.normalize("NFD")));
/** Of the words that end the talking, these only want a moment, or silence. Whoever reads the card and says "wait a minute" has not said no to it. */
const ONLY_QUIET = /^(?:stop talking|(?:wait|ruko?|rukiye|bas|enough|that's enough|quiet|be quiet|shut up|hold on|chup|वेट|रुको?|रुकिए|रुकिये|बस|चुप)(?![\p{L}\p{M}']).*|(?:one|ek|एक) (?:minute|मिनट).*)$/u;
const plainly = (words: string): string => words.normalize("NFD").toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}']+/gu, " ").replace(BESIDE, " ").replace(/ +/g, " ").trim();

/** Nothing but a no to what waits. */
export const isNo = (words: string): boolean => {
  const plain = plainly(words);
  return NOES.has(plain) || (STOPS.has(plain) && !ONLY_QUIET.test(plain.normalize("NFC")));
};

const word = (list: string): string => `(?<![\\p{L}\\p{M}'])(?:${list})(?![\\p{L}\\p{M}'])`;
const CANCEL = "cancel(?:led)?|abort|call it off|never ?mind|कैंसल|कैंसिल";
const STOP = "stop|ruko?|ruk ja(?:o|iye)|rukiye|roko|rok do|रुको?|रोको|रोक दो|स्टॉप";
const NOT = "no|nope|don't|do not|nahi|nahin|na|mat|नहीं|ना|मत|नो";
const WAIT = "wait|hold on|one minute|ek minute|not|वेट|एक मिनट";
const LEAVE = "leave it|let it be|re?hne d(?:o|e)|rahne d(?:o|e)|jaa?ne d(?:o|e)|chhod do|रहने द(?:ो|े)|जाने द(?:ो|े)|छोड़ दो";
const [CANCELS, HOLDS, LEAVES] = [CANCEL, `${STOP}|${NOT}|${WAIT}`, LEAVE].map((list) => new RegExp(word(list), "u")) as [RegExp, RegExp, RegExp];
/** "Don't cancel it", "cancel mat karo". But "No, cancel that" is none: a sign stands between the two. */
const KEEPS_ON = new RegExp(`${word("don't|do not|never|mat|मत")}(?: [^| ]+){0,2} ${word(`${CANCEL}|${STOP}`)}|${word(CANCEL)} (?:mat|nahi|nahin|मत|नहीं)|${word(STOP)} (?:mat|मत)(?! (?:kar|कर))`, "u");
const BEGINS_WITH_NO = new RegExp(`^${word(`${NOT}|${STOP}`)}`, "u");
const ENDS_WITH_NO = /(?:mat|nahi|nahin|मत|नहीं) (?:karo|karna|kar|करो|करना|कर|करिए|कीजिए)$/u;

/** What nobody is asked about on a card. "Stop the music" and "cancel my four o'clock alarm" are wishes of their own. */
const OTHER = new RegExp(word("noise|music|songs?|playlist|gaan[ae]|gan[ae]|videos?|films?|movies?|timers?|alarms?|reminders?|volume|sound|awaa?z|brightness|bluetooth|wi-?fi|typing|dictation|meetings?|appointments?|routines?|म्यूज़िक|म्यूजिक|संगीत|गान[ाे]|वीडियो|फ़िल्म|फिल्म|मूवी|टाइमर|अलार्म|रिमाइंडर|वॉल्यूम|आवाज़|आवाज|ब्राइटनेस|ब्लूटूथ|मीटिंग"), "u");
const DO_NOT = new RegExp(word("don't|do not|never(?! ?mind)|mat|मत"), "u");
/** "What does it cancel?" wants to know something. "Can you cancel it?" wants it cancelled. */
const ASKS = /^(?:(?:and|but|so|wait|okay|aur) )?(?:what|which|why|how|when|where|who|does|do(?! not)|is|are|was|kya|kyon|kyun|kaun(?:sa|si|se)?|kitn[aei]|kab|kahaan?|क्या|क्यों|कौन(?: ?सा| ?सी| ?से)?|कितन[ाेी]|कब|कहाँ|कहां)(?![\p{L}\p{M}'])/u;
/** "Leave it open for a moment." "Don't close it, I'm reading." "No, that's fine, go ahead." */
const STAYS = new RegExp(`${word("don't|do not|mat|मत")}(?: [^ ]+)? ${word("close|hide|remove|go away|leave|band|hatao?|बंद|हटाओ?")}|${word("(?:leave|keep) (?:it|that|this|the (?:card|window|question)) (?:open|there|up|on|here|for|as)|band (?:mat|nahi|nahin)|khul[ai] re?hne d(?:o|e)|बंद मत|खुला रहने दो")}`, "u");
const GOES_AHEAD = new RegExp(`(?<!${word("don't|do not|not|never")} (?:just )?)${word("go ahead|carry on|go on|proceed|(?:that's|that is|it's|it is|all|sab|sab kuch) (?:fine|good|okay|ok|right|theek|thik|sahi|ठीक)|theek hai|thik hai|ठीक है|आगे बढ़ो|aage badho")}`, "u");
/** Begins with a no, and is none: "No problem, I'll press it." */
const NO_AS_SUCH = new RegExp(word("no (?:problem|worries|issue|hurry|rush)|don't worry|(?:i'll|i will|let me|i'm) (?:press|hold|click|holding|pressing|do it(?! later| myself| another| tomorrow| some)|approve)\\S*|daba(?:ta|ti|unga|ungi|dunga|dungi)|daba (?:raha|rahi|dunga|dungi|deta|deti)|दबा(?:ता|ती|ऊँगा|ऊंगा|ऊँगी|ऊंगी)|दबा (?:रहा|रही|दूँगा|दूंगा|देता|देती)"), "u");

/**
 * A sentence that wants what waits not to happen: "Cancel the shutdown", "nahi, cancel kar do", "no, don't delete them". It can hold more, so
 * the assistant still answers it. A countdown ends by itself, so there any no and any stop counts. A card does nothing without the user's
 * finger, so there it has to be a clear one.
 */
export const cancels = (words: string, countsDown: boolean): boolean => {
  const plain = plainly(words).normalize("NFC");
  if (KEEPS_ON.test(words.normalize("NFC").toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}'\s]+/gu, " | ").replace(/\s+/g, " "))) return false;
  // A card that stays costs nothing, so in doubt it stays.
  if (!countsDown && (NO_AS_SUCH.test(plain) || STAYS.test(plain) || GOES_AHEAD.test(plain) || ASKS.test(plain) || (OTHER.test(plain) && !DO_NOT.test(plain)))) return false;
  if (CANCELS.test(plain) || LEAVES.test(plain) || BEGINS_WITH_NO.test(plain) || ENDS_WITH_NO.test(plain)) return true;
  return countsDown && HOLDS.test(plain);
};
