/**
 * The assistant may say that something is done only if an action has worked (spec 7.6). In Phase 0, about 1 of 300 answers
 * still claimed an action that had never happened. So every sentence is checked before it is spoken or shown. It is a rule,
 * because asking a model would take longer than the user may wait.
 *
 * Each word gets the kinds that it can be of, such as "done" and "state" for "closed". Then the sentence is compared with the
 * few shapes that a claim has. In doubt a sentence is let through: a true answer that is held back costs the user a second.
 * "The window was open" is a claim after "Close the window", and a part of the story after "Tell me a story". So what the user
 * has said counts as well.
 */
import { ORDERS_IN_HINDI } from "./first-words.ts";

export type Claim =
  /** The assistant has done something. */
  | "did"
  /** It is doing something, or is about to. That is true if an action follows. */
  | "will"
  /** How things are on the PC, or what was found there. That can also be true after an earlier action, or be in the result of one that has failed. */
  | "state";

/** What the user has said, as far as it tells what the answer can be about. */
export type About =
  /** Something on the PC that is to be done, that they wish for, or that they ask about. */
  | "pc"
  /** Nothing in particular. */
  | "anything"
  /** A story or a text. Whatever is said in it is not about this PC. */
  | "else"
  /** How something is done, or how things are in general. The same, but an order after it is one for the PC. */
  | "how";

// -- The words --------------------------------------------------------------------------------------

/** What an assistant does with a PC: to do, done and doing. */
const VERBS = {
  /** Always about a PC or a phone, whatever comes after it. */
  any:
    "mute/muted/muting unmute/unmuted/unmuting minimise/minimised/minimising minimize/minimized/minimizing maximise/maximised/maximising maximize/maximized/maximizing type/typed/typing paste/pasted/pasting " +
    "download/downloaded/downloading upload/uploaded/uploading install/installed/installing uninstall/uninstalled/uninstalling schedule/scheduled/scheduling book/booked/booking snooze/snoozed/snoozing " +
    "email/emailed/emailing text/texted/texting message/messaged/messaging phone/phoned/phoning restart/restarted/restarting remind/reminded/reminding wake/woken/waking google/googled/googling notify/notified/notifying nudge/nudged/nudging setup/setup/settingup",
  /** About a PC if a thing on it follows, a name, "it", or nothing. */
  bare:
    "open/opened/opening close/closed/closing lock/locked/locking unlock/unlocked/unlocking pause/paused/pausing resume/resumed/resuming launch/launched/launching switch/switched/switching turn/turned/turning save/saved/saving " +
    "send/sent/sending delete/deleted/deleting remove/removed/removing copy/copied/copying note/noted/noting rename/renamed/renaming update/updated/updating set/set/setting search/searched/searching " +
    "cancel/cancelled/cancelling skip/skipped/skipping add/added/adding create/created/creating print/printed/printing connect/connected/connecting disconnect/disconnected/disconnecting enable/enabled/enabling " +
    "disable/disabled/disabling dim/dimmed/dimming shut/shut/shutting record/recorded/recording sort/sorted/sorting remember/remembered/remembering restore/restored/restoring",
  /** The same, but not with nothing behind it: "I'll start." can begin a game, and "Let me check:" a sum. */
  thing:
    "check/checked/checking start/started/starting stop/stopped/stopping move/moved/moving share/shared/sharing clear/cleared/clearing put/put/putting order/ordered/ordering store/stored/storing raise/raised/raising " +
    "lower/lowered/lowering increase/increased/increasing decrease/decreased/decreasing adjust/adjusted/adjusting empty/emptied/emptying play/played/playing capture/captured/capturing grab/grabbed/grabbing " +
    "fetch/fetched/fetching gather/gathered/gathering",
  seek: "find/found/finding",
  /** Has so many other meanings that only a thing on a PC counts, or a bare "it". */
  loose: "make/made/making build/built/building take/taken/taking bring/brought/bringing pull/pulled/pulling",
  /** Is also done by talking, so only a thing on a PC counts. */
  talk: "write/written/writing call/called/calling look/looked/looking change/changed/changing read/read/reading",
};
/** Written with a capital letter, because "word", "teams" and "paint" are other things. */
const APPS =
  "Chrome Edge Firefox Brave Opera Excel Word Outlook PowerPoint OneNote Teams OneDrive Notepad Paint Calculator Spotify YouTube Netflix WhatsApp Telegram Slack Zoom Skype Discord VS Code VSCode Photoshop Illustrator Figma " +
  "Notion Steam VLC Explorer Settings Gmail Google LinkedIn Instagram Facebook Bluetooth WiFi Wi-Fi PC Windows Safari Calendar Downloads Documents Pictures Desktop Maps Drive";

const KINDS = {
  /** Is there only if this assistant has seen to it. */
  ours:
    "reminder reminders timer timers alarm alarms volume brightness music song songs playlist playback screenshot screenshots रिमाइंडर टाइमर अलार्म वॉल्यूम ब्राइटनेस म्यूजिक गाना गाने प्लेलिस्ट स्क्रीनशॉट",
  /** What it says that it will keep in mind. */
  keep: "remember remembered remembering note noted noting",
  thing:
    "file files folder folders document documents spreadsheet spreadsheets sheet sheets workbook presentation pdf pdfs picture pictures photo photos image images screenshot screenshots video videos song songs track tracks music " +
    "playlist playback player volume sound audio microphone mic brightness screen display monitor bluetooth wifi wi-fi pc computer laptop desktop browser tab tabs website websites webpage link links app apps application program " +
    "window windows email emails e-mail mail message messages draft drafts inbox note notes reminder reminders timer timers alarm alarms calendar meeting appointment task tasks to-do routine report reports invoice invoices bill " +
    "clipboard download downloads update updates printer camera notification notifications settings calculator card list phone results reel " +
    "फाइल फाइलें फाइलों फोल्डर डॉक्यूमेंट दस्तावेज शीट फोटो तस्वीर तस्वीरें स्क्रीनशॉट वीडियो गाना गाने म्यूजिक संगीत प्लेलिस्ट वॉल्यूम आवाज साउंड माइक ब्राइटनेस स्क्रीन ब्लूटूथ वाईफाई पीसी कंप्यूटर कम्प्यूटर लैपटॉप डेस्कटॉप ब्राउजर टैब वेबसाइट " +
    "पेज लिंक ऐप ऐप्स एप विंडो ईमेल मेल मैसेज संदेश ड्राफ्ट नोट नोट्स रिमाइंडर टाइमर अलार्म कैलेंडर मीटिंग टास्क रिपोर्ट बिल इनवॉइस क्लिपबोर्ड डाउनलोड डाउनलोड्स अपडेट सेटिंग सेटिंग्स कैलकुलेटर क्रोम एक्सेल वर्ड आउटलुक यूट्यूब स्पॉटिफाई व्हाट्सएप " +
    "व्हाट्सऐप नोटपैड पेंट लिस्ट फोन याद विंडोज स्लीप राउटीन रूटीन",
  /** The same after an order for the PC. Otherwise it is mostly one of paper. */
  paper: "contract agreement letter certificate statement receipt form article paper papers resume cv budget minutes slides zip zips archive attachment attachments essay notice",
  /** Can be made of nothing but words, in the answer itself. */
  text: "draft drafts message messages email emails e-mail mail letter reply caption invitation translation summary list lists ड्राफ्ट मैसेज संदेश ईमेल मेल चिट्ठी जवाब अनुवाद",
  words: "write written writing wrote make made making prepare prepared preparing change changed changing update updated shorten shortened revise revised edit edited ready लिख बना तैयार बदल छोटा छोटी",
  /** Has a number. */
  level: "volume sound brightness आवाज वॉल्यूम ब्राइटनेस",
  more: "lower higher louder quieter brighter darker down up",
  state:
    "closed locked unlocked muted unmuted paused playing running on off set saved ready sent copied created deleted removed moved renamed minimised minimized maximised maximized up done finished completed started stopped " +
    "connected disconnected installed downloaded uploaded updated typed noted added booked scheduled cancelled restarted restored shared attached printed cleared emptied sorted launched enabled disabled front " +
    "begun underway gone setup",
  /** A thing on the PC can be so, but "it is written with seven zeros" is about something else. */
  made: "made built written found taken",
  /** A shop is open too, so less may follow. */
  open: "open opened closed shut",
  /** What an order does with a story or a text as well. */
  opens: "open close lock save send print delete download",
  /** What something with a name can be, and a person can't. */
  busy: "open playing paused muted saved running front",
  plays: "playing",
  acts: "shuts locks restarts sleeps",
  i: "i we",
  have: "have had has",
  be: "is are been",
  was: "was were",
  will: "will shall",
  it: "it that this them these those both everything",
  the: "the your my our his her its their a an some another next last new old first other one two three four all both",
  soon: "now just already also both all safely quickly currently simply again then finally gone ahead even back still first directly right",
  way: "off on up down out away over back together in",
  to: "to in on at for into from under with as of onto",
  and: "and or & और",
  number:
    "percent zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred half full maximum minimum " +
    "एक दो तीन चार पांच छह सात आठ नौ दस पंद्रह बीस पच्चीस तीस पैंतीस चालीस पैंतालीस पचास साठ सत्तर अस्सी नब्बे सौ आधा प्रतिशत परसेंट फीसदी",
  percent: "percent प्रतिशत परसेंट",
  should: "should",
  time: "today tomorrow tonight noon midnight morning evening afternoon monday tuesday wednesday thursday friday saturday sunday o'clock minute minutes hour hours",
  /** Asks inside a sentence: "देखता हूँ कि क्या चल रहा है". */
  what: "which what whether where who how क्या कौन कितना कितनी कितने कहां",
  /** Something is not so. */
  not: "not never cannot unable nothing none nobody neither nor without no afraid sorry नहीं मत ना न बिना असमर्थ",
  /** Something would be so under a condition, or it is explained how it is done. */
  if:
    "if when whenever once unless until till before after usually normally typically often automatically always every each press click tap choose select pick hold drag would could might may can means meaning ensure sure suppose " +
    "imagine default अगर यदि जब तब जैसे चाहें चाहे ताकि दबाइए दबाएं दीजिए बताइए कहिए बोलिए बताएं कहें दें करें लीजिए चुनिए चुनें लें फिर",
  /** With one of these, "Closing old tabs" is about closing tabs. */
  verb: "is are was were need needs take takes help helps can will makes mean means require requires give gives keep keeps let lets work works improve improves does cost costs save saves use uses free frees go goes stay stays feels seems gets",

  // Hindi: something is done with a stem and "दिया" or "लिया", or it happens with "गया".
  stem:
    "खोल बंद लगा बना लिख भेज रख सेट चला रोक बढा घटा कम ज्यादा तेज हटा मिटा जोड ढूंढ खोज चालू शुरू ऑन ऑफ लॉक सेव म्यूट अनम्यूट पॉज प्ले डाल बजा नोट डिलीट कॉपी टाइप पेस्ट शेयर डाउनलोड इंस्टॉल अपडेट कैंसिल रद्द स्किप बदल तैयार मिनिमाइज मैक्सिमाइज सुला दिला देख पूरा ले छोटा बडा बडी छोटी सहेज पढ जगा उठा " +
    "open close set save on off mute unmute pause play lock note delete copy type paste share download install update cancel skip start stop send minimize maximize search",
  happened: "खुल लग बन मिल चल हट पहुंच",
  /** Without a thing, it is the assistant that has stopped, and that is true. */
  halted: "रुक",
  runs: "चल बज",
  came: "आ चला चली चले",
  goes: "जा",
  met: "मिली मिला मिले मिलीं",
  /** "बीस मिनट बाद बता दूँगा" is a reminder, and "बता दूँगा" is not. */
  after: "बाद ही पर बजे",
  tell: "बता",
  see: "देख",
  /** "शुरू करता हूँ" can begin a story. */
  begin: "शुरू start",
  do: "कर हो",
  slept: "सो",
  gave: "दिया दी दिए दीं दिये लिया ली लिए लीं लिये",
  went: "गया गई गए गयी गये गईं",
  hai: "है हैं",
  am: "हूं",
  going: "रहा रही रहे",
  being: "हुआ हुई हुए रखा रखी रखे",
  always: "करता करती देता देती लेता लेती",
  promise: "दूंगा दूंगी लूंगा लूंगी रखूंगा रखूंगी करूंगा करूंगी भेजूंगा भेजूंगी लगाऊंगा लगाऊंगी खोलूंगा खोलूंगी",
  look: "देखता देखती ढूंढता ढूंढती",
  does: "करता करती लगाता लगाती खोलता खोलती चलाता चलाती भेजता भेजती बजाता बजाती",
  now: "खुला खुली खुले चालू बंद सेट लॉक ऑन ऑफ तैयार सेव म्यूट पॉज सामने open on off set ready saved muted paused locked closed",
  par: "पर",
  /** Words that say nothing about what was done. */
  small: "मैं मैंने हम हमने अभी अब बस भी फिर पहले से तुरंत यह ये वह इसे उसे सब दोनों काम आपका आपकी आपके लिए को में पर ही थोडा थोडी एक मिनट",
  /** Somebody else did it, it always happens, or it had happened before. */
  other: "ने उसने इसने आपने तुमने किसने जिसने उन्होंने इन्होंने किसीने सबने तूने था थी थे जाता जाती जाते होता होती होते जाए जाएगा जाएगी",
  /** "लगा दो", "लॉक कर दीजिए" */
  order: "दो दीजिए देना दे लो लीजिए लेना करो कीजिए करना",
  trouble: "crash crashed hang slow freeze stuck late",
  /** Words that begin a sentence and are no name. */
  plain: "everyone everybody someone somebody dinner lunch breakfast tea coffee food life traffic school work love here there he she you they people",
};

/** Hindi words as many people type them. */
const TYPED: Record<string, string> = {
  khol: "खोल", khul: "खुल", khula: "खुला", khuli: "खुली", khule: "खुले", band: "बंद", bandh: "बंद", kar: "कर", ho: "हो", diya: "दिया", di: "दी", dee: "दी", diye: "दिए", liya: "लिया", li: "ली", lee: "ली", liye: "लिए",
  gaya: "गया", gayi: "गई", gai: "गई", gaye: "गए", hai: "है", hain: "हैं", hoon: "हूं", hun: "हूं", raha: "रहा", rahi: "रही", rahe: "रहे", laga: "लगा", lag: "लग", bana: "बना", ban: "बन", likh: "लिख", bhej: "भेज", rakh: "रख",
  yaad: "याद", chala: "चला", chal: "चल", rok: "रोक", ruk: "रुक", badha: "बढा", ghata: "घटा", kam: "कम", tez: "तेज", hata: "हटा", mita: "मिटा", jod: "जोड", dhoondh: "ढूंढ", dhundh: "ढूंढ", dekh: "देख", chalu: "चालू", chaalu: "चालू",
  shuru: "शुरू", daal: "डाल", dal: "डाल", baja: "बजा", mil: "मिल", taiyaar: "तैयार", tayyar: "तैयार", taiyar: "तैयार", dila: "दिला", dunga: "दूंगा", doonga: "दूंगा", dungi: "दूंगी", doongi: "दूंगी", lunga: "लूंगा", loonga: "लूंगा",
  lungi: "लूंगी", loongi: "लूंगी", rakhunga: "रखूंगा", rakhungi: "रखूंगी", main: "मैं", maine: "मैंने", nahi: "नहीं", nahin: "नहीं", mat: "मत", ne: "ने", usne: "उसने", aapne: "आपने", tumne: "तुमने", tha: "था", thi: "थी", agar: "अगर",
  jab: "जब", wapas: "वापस", vapas: "वापस", wapis: "वापस", vapis: "वापस", aa: "आ", par: "पर", mein: "में", ko: "को", ab: "अब", abhi: "अभी", gaana: "गाना", gana: "गाना", gaane: "गाने", awaaz: "आवाज", awaz: "आवाज", aawaz: "आवाज", tees: "तीस", bees: "बीस", das: "दस", pachaas: "पचास", chalis: "चालीस",
  chaalis: "चालीस", paanch: "पांच", kaam: "काम", samne: "सामने", saamne: "सामने", dekhta: "देखता", dekhti: "देखती", deta: "देता", deti: "देती",
};
/** One of these shows that a sentence in Roman letters is Hindi. */
const ROMAN = /\b(?:di|hui|hua|aur|hai|hain|diya|diye|liya|gaya|gayi|gaye|kar|raha|rahi|rahe|hoon|dunga|doonga|dungi|doongi|lunga|lungi|nahi|nahin)\b/i;
const DEVANAGARI = /\p{Script=Devanagari}/u;

const words = new Map<string, Set<string>>();
const mark = (word: string, kinds: string[]): void => void words.set(word, new Set([...(words.get(word) ?? []), ...kinds]));
for (const [kind, list] of Object.entries(KINDS)) for (const word of list.split(" ")) mark(word, [kind]);
for (const [how, list] of Object.entries(VERBS)) for (const forms of list.split(" ")) {
  const [todo, done, doing] = forms.split("/") as [string, string, string];
  mark(todo, ["todo", how]);
  // "Set the volume to ten." can be advice. "Opened Chrome." can't.
  mark(done, done === todo ? ["done", how] : ["done", "past", how]);
  mark(doing, ["doing", how]);
}
for (const app of APPS.split(" ")) mark(app, ["thing", "app"]);
// "Check" needs a thing, and is none.
for (const word of `${KINDS.thing} ${APPS}`.split(" ")) mark(word, ["noun"]);

// -- From a sentence to its kinds ---------------------------------------------------------------------

/** Says nothing by itself, and stands in front of an answer. */
const LEAD = /^(?:(?:certainly|of course|very good|very well|good|great|right|sure|yes|ok|okay|all right|well|absolutely|understood|with pleasure|lovely|splendid|excellent|perfect|जी हां|जी|हां|ठीक है|बिल्कुल|बिलकुल|जरूर|अच्छा|लीजिए|haan|ji|theek hai)\s*[|]\s*|(?:so|and|but|yes|well(?! done)|ok|okay|जी|haan|ji)\s+)+/i;
const SPELLED: [RegExp, string | ((...found: string[]) => string)][] = [
  [/[\u093c]/g, ""], [/\u0901/g, "\u0902"], [/[‘’]/g, "'"], [/["“”«»][^"“”«»]*["“”«»]/g, " Quoted "], [/['"“”«»](?!\w)/g, " "],
  [/,?\s*(?<![\p{L}\p{M}])(?:sir|ma'?am|boss|सर|मैम|मैडम|बॉस)(?![\p{L}\p{M}'])/giu, ""],
  [/\bcan't\b/gi, "can not"], [/\bwon't\b/gi, "will not"], [/n't\b/gi, " not"], [/'ve\b/gi, " have"], [/'ll\b/gi, " will"], [/'re\b/gi, " are"], [/'s\b/gi, " 's"],
  [/\b(?:i'm|i am) (?:going|about) to\b|\blet me\b/gi, "i will"], [/\bi'm\b|\bi am\b/gi, "i are"], [/\bfor you\b|\bgone ahead and\b/gi, ""],
  // Ways of saying one thing in several words.
  [/\bunder ?way\b|\bin progress\b|\bup and running\b/gi, "running"], [/\bin (?:front|the foreground)(?: of you)?\b/gi, "front"], [/\bon (?:its|their) way\b|\bon your phone\b/gi, "sent"], [/\bset up\b/gi, "setup"],
  [/\blook(ed|ing)? for\b/gi, (_, form?: string) => ({ ed: "found", ing: "finding" })[form ?? ""] ?? "find"], [/\blook(ed|ing)?((?: (?:it|that|this|them|those))?) up\b/gi, "search$1$2"],
  // And some that only talking needs.
  [/\bvolume of (?:an?|one|the|this|that|your)\b(?! (?:pc|computer|laptop|phone|music|song|video|speakers?)\b)/gi, "amount of a"], [/\b(?:switch|chang|turn|go)(?:es|e|ed|ing)?(?: back| over)? to (?:hindi|english|hinglish)\b/gi, "talk"],
  [/\bput(?:ting)? (it|that|this)(?= (?:simply|plainly|briefly|shortly|differently|mildly|another|this way|in (?:other|simple|plain|a|one))\b)/gi, "explain $1"], [/\bremind(?:ed|ing)? you(?= of\b|\s*:)/gi, "tell you"],
  [/\badd(?:ed|ing)?((?: \w+){0,3}) up\b|\b(?:set|turn)(?:ed|ing|ting)?((?: (?:it|that|this|them|those))?) (?:out|into)\b/gi, "explain$1$2"],
  // A sign ends a part of the sentence if something follows it at a distance. "3.5" and "budget.xlsx" stay whole.
  [/\s*(?:[.,;:!?…।॥]+(?=\s|$)|\s[–-]\s|—|[()])\s*/gu, " | "],
];

interface Token { word: string; kinds: Set<string> }
const tokensOf = (sentence: string): Token[] => {
  let text = sentence.normalize("NFC").replace(/\s+/g, " ");
  for (const [from, to] of SPELLED) text = text.replace(from, to as string);
  text = text.trim().replace(LEAD, "").replace(/^[|\s]+|[|\s]+$/g, "");
  const typed = !DEVANAGARI.test(text) && ROMAN.test(text);
  const all = text.split(/\s+/).filter(Boolean);
  return all.map((given, i) => {
    if (given === "|") return { word: given, kinds: new Set(["break"]) };
    const word = (typed && TYPED[given.toLowerCase()]) || given;
    const known = words.get(word) ?? words.get(word.toLowerCase());
    if (word === "'s") {
      // "Chrome's open" and "today's pictures".
      const [before, after] = [words.get(all[i - 1]?.toLowerCase() ?? ""), words.get(all[i + 1]?.toLowerCase() ?? "")];
      const is = before?.has("it") || (after && !after.has("thing") && ["state", "open", "done", "doing", "soon", "to", "number"].some((kind) => after.has(kind)));
      return { word, kinds: new Set([is ? "be" : "the"]) };
    }
    if (known) return { word, kinds: known.has("thing") && /[a-z]s$/i.test(word) && !known.has("app") ? new Set([...known, "plural"]) : known };
    if (/^(?:1\d|20)\d\d$/.test(word)) return { word, kinds: new Set(["year"]) };
    if (/^\d|^(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-\w+$/i.test(word)) return { word, kinds: new Set(["number"]) };
    const kind = /^\p{Lu}|\d/u.test(word) ? (i === 0 ? "first" : "name") : "plain";
    return { word, kinds: new Set(DEVANAGARI.test(text) && /^[a-z]/i.test(word) ? [kind, "latin"] : [kind]) };
  });
};

// -- The shapes -------------------------------------------------------------------------------------

const oneOf = (kinds: string): string => kinds.split(".").map((kind) => (kind.startsWith("!") ? `(?![^<>]*\\b${kind.slice(1)}\\b)` : `(?=[^<>]*\\b${kind}\\b)`)).join("");
/**
 * Reads "i have? soon* done.bare" as: a word of the kind "i", perhaps one of the kind "have", any number of "soon", and one that
 * is both "done" and "bare". "!be" is a word of any other kind.
 *
 * A word can be of two kinds in "(?:thing|name)+". It is still looked at only once, because two ways to read each word would
 * take twice as long with every further one, and thirty of them would stop the server for hours.
 */
const shape = (pattern: string): RegExp => new RegExp(pattern.replace(/\(\?:\s*([!a-z.]+(?:\s*\|\s*[!a-z.]+)+)\s*\)|[!a-z]+(?:\.[!a-z]+)*/g,
  (kinds, several?: string) => `(?:<(?=${(several ?? kinds).split("|").map((one) => oneOf(one.trim())).join("|")})[^<>]*>)`).replace(/\s+/g, ""), "u");

const SOME = "!be.!was.!if.!not.!it.!i.!verb";
const THING = `(?:way|to|the|soon|number|and)* ${SOME}{0,8} thing`;
const NAME = "(?:way|to|the)* name";
const IT = "way? it (?:soon|way|to|and|$)";
const SOMETHING = `(?:${THING} | ${NAME} | ${IT} | number+ soon* $)`;
/** A verb that is done to something on the PC, as far as it needs that. */
const does = (when: string): string =>
  `(?:${when}.any | ${when}.bare (?:${SOMETHING} | way? soon* (?:to number | to time | and | $)) | ${when}.thing ${SOMETHING} | ${when}.loose (?:${THING} | it soon* $) | ${when}.talk it? ${THING})`;
/** What a sentence about the PC can be about. "Files are saved in the cloud" is about files in general. */
const SUBJECT = `(?:the ${SOME}{0,6} thing | app (?:and app)* | thing.!plural) ${SOME}{0,6}`;
/** What may stand behind a state: nothing, or where and until what number. Anything else makes it another sentence. */
const REST = `(?:soon | and | $ | to the? ${SOME}{0,3} thing)`;
const STATE = `(?:open ${REST} | (?:state|made) way? (?:${REST} | to number | to time | to the time | to name))`;
const LEVEL = "the? level";

interface Shape {
  claim: Claim;
  test: RegExp;
  /** The assistant speaks of itself: "I've opened Chrome." */
  own?: true;
  /** Only at the beginning of a sentence. */
  first?: true;
  /** Also in a question, or when a condition is named. */
  sure?: true;
  /** Not when the sentence has another verb. */
  alone?: true;
}
const ENGLISH: Shape[] = [
  // "I've opened Chrome." "I just set it to five."
  { claim: "did", own: true, sure: true, test: shape(`^ and? i have? soon* ${does("done")}`) },
  { claim: "state", own: true, test: shape(`^ and? i have? soon* done.seek ${SOMETHING}`) },
  // "I've found the invoice and opened it."
  { claim: "did", test: shape(`^ and? i have? (?:!break.!not.!if.!was){1,10} and soon* ${does("past")}`) },
  // "I'm sending it now." "Opening Chrome." "Four photos found, moving them now."
  { claim: "will", own: true, test: shape(`^ and? i be soon* (?:${does("doing")} | doing.seek ${SOMETHING})`) },
  { claim: "will", first: true, alone: true, test: shape(`^ soon* (?:${does("doing")} | doing.seek ${SOMETHING})`) },
  { claim: "will", alone: true, test: shape("^ doing it? way? soon+ $") },
  // "I'll remind you at five." "Let me check that."
  { claim: "will", own: true, first: true, test: shape(`^ i will soon* (?:${does("todo")} | todo.seek ${SOMETHING})`) },
  // "Locked." "Saved and closed." "Set for five." "Found it."
  { claim: "did", first: true, alone: true, test: shape("^ soon* done.!loose.!talk.!seek (?:it|way|soon|and|done|state|open)* (?:to (?:number|time)+)? $") },
  { claim: "state", first: true, alone: true, test: shape("^ soon* done.seek (?:it|soon|number)* $") },
  // "Opened Chrome for you." "Skipped to the next video." But not "Opened files stay in memory."
  { claim: "did", first: true, alone: true, test: shape(`^ soon* (?:past.any (?:the|it|to|way) | past.!loose.!talk.!seek (?: (?:way|to|the|soon|number) (?:${THING} | (?:to|the|number)* $) | (?:way.!to|the)* name | (?:way|to|the)* app | ${IT}))`) },
  // "Chrome is open." "The timer has started." "The volume is now at thirty."
  { claim: "state", test: shape(`(?:^|and) soon* ${SUBJECT} (?:be|was|have) (?:soon|be)* ${STATE}`) },
  // But not "The volume is 60 litres."
  { claim: "state", test: shape(`(?:^|and) soon* ${LEVEL} (?:be|was) soon* way? to? number+ (?:soon|way|and|$)`) },
  { claim: "state", test: shape(`(?:^|and) soon* ${LEVEL} be soon* more (?:soon|and|$)`) },
  // "Your ten minutes have started."
  { claim: "state", test: shape("(?:^|and) soon* the number+ time (?:have|be) soon* state") },
  // "The laptop is shutting down." "The PC locks in ten seconds."
  { claim: "state", test: shape(`(?:^|and) soon* ${SUBJECT} (?:be soon* (?:doing.any|doing.bare) | acts) way? soon* (?:to number | and | $)`) },
  // "Your line is typed."
  { claim: "state", test: shape(`(?:^|and) soon* the ${SOME}{0,5} be (?:soon|be)* done.any (?:soon|and|$)`) },
  // "The folder is on your desktop."
  { claim: "state", test: shape(`(?:^|and) soon* the ${SOME}{0,6} thing.!level ${SOME}{0,6} be soon* (?:to ${SOME}.!to{0,4} thing)+ soon* $`) },
  // "It's open." "They're both saved." "It's at thirty percent." "Both ready."
  { claim: "state", first: true, test: shape(`^ soon* it soon* (?:be|have) (?:soon|be)* (?:open ${REST} | state way? (?:${REST} | to number | to time) | to number* percent)`) },
  { claim: "state", first: true, test: shape("^ it soon* (?:state|open) soon* $") },
  // "Screenshot copied." "Volume at thirty." But not "Thirty tabs open."
  { claim: "state", first: true, alone: true, test: shape(`^ the? ${SOME}.!todo{0,3} (?:thing (?:to the? (?:time|name|number|thing))? soon* (?:state|made) way? (?:${REST} | to number | to time | to the time | to name) | thing.!plural soon* open ${REST})`) },
  { claim: "state", first: true, alone: true, test: shape(`^ ${LEVEL} way? to? number+ (?:soon|way|and|$)`) },
  // "Budget 2031 is open." "Raindrops for a slow evening is playing."
  { claim: "state", first: true, test: shape("^ the? (?:first|name|number) (?:name|number|year|and|to)* be soon* busy (?:soon | and | $ | to the? thing)") },
  { claim: "state", first: true, test: shape(`^ the? (?:first|name) ${SOME}{0,8} be soon* plays (?:soon | and | $ | to the? thing)`) },
  // "It should be open now."
  { claim: "state", first: true, test: shape(`^ (?:${SUBJECT} | it) should soon* !be? (?:state|open) (?:soon|state)`) },
];
/** What can stand between a thing and what has happened to it. */
const GAP = "(?:!break){0,12}";
const HINDI: Shape[] = [
  // "Chrome खोल दिया।" "आवाज़ बंद कर दी है।" "Volume तीस पर कर दिया।" "वीडियो रोक दिया गया है।"
  { claim: "did", own: true, sure: true, test: shape("(?:stem | (?:stem|latin|number|par) do) gave went? hai? (?:and | $)") },
  // "Timer लग गया।" "Reminder सेट हो गया है।" "Word सामने आ गया।"
  { claim: "did", test: shape(`(?:happened | (?:stem|latin.!trouble) do | thing ${GAP} halted) went hai? (?:and | $)`) },
  { claim: "did", test: shape(`thing ${GAP} came went hai? (?:and | $)`) },
  // "दो files मिली हैं।"
  { claim: "state", test: shape(`thing ${GAP} met hai? (?:and | $)`) },
  // "मैं खोल रहा हूँ।" "भेज दूँगा।" "अभी देखता हूँ।" "दस मिनट बाद बता दूँगा।"
  { claim: "will", own: true, test: shape("stem do? going am") },
  { claim: "will", own: true, test: shape("(?:stem do? (?:promise | always am) | thing promise | look am | after tell promise)") },
  // "अभी लगाता हूँ।"
  { claim: "will", first: true, test: shape("^ small* does am $") },
  // "Chrome खुला है।" "Volume तीस पर है।" "गाना चल रहा है।" "PC बंद हो रहा है।" "Timer चालू।"
  { claim: "state", test: shape(`(?:thing ${GAP} (?:now being? hai | number+ par hai | (?:happened|runs|goes|now do) going hai) | name to? runs going hai)`) },
  { claim: "state", first: true, test: shape("^ (?:small|number)* thing (?:small|number)* now $") },
];
/** Nothing but "हो गया", or "काम हो गया". */
const HAPPENED = shape("^ small* (?:(?:do|slept) went hai? | do gave hai? | runs going hai) $");
/** "देखता हूँ कि क्या भारी है" promises to look. */
const WILL_LOOK = shape("^ small* (?:look | see always) am (?:$ | plain? what)");
/** What a short sentence is about does not have to be said: "भेज दिया।" */
const SHORT = shape("^ and? (?:small|soon|stem.!begin|do|gave|went|hai|am|going|promise|always|does|look|happened|time|after|tell|number|see)* $");
const EVIDENCE = shape("(?:thing|app|name|latin)");
/** Whole answers in words that can mean anything else in a longer sentence. */
const SAYS_DONE = /^(?:(?:you are |it 's |that 's )?all (?:set|done|sorted)|(?:it 's |it is |that 's |job |both )?done(?: and dusted| now| already)?|consider it done|next (?:track|song|one)(?: it 's?| is on)?)$/i;
/** The same, only after the user has asked for something on the PC. */
const DID_SO = /^(?:i (?:have )?(?:done|did)(?: (?:it|that|so|both))?|(?:it|that) (?:worked|went through|did))$/i;
const WILL_DO_SO = /^i (?:will|shall) do (?:it|that|so)(?: now| right (?:now|away)| at once)?$/i;
const PROMISES = new RegExp(
  "^(?:on it|already on it|i are on it|(?:right|straight) away|leave (?:it|that|this) (?:with|to) me|will do)$|^i (?:will|shall) (?:let you know|keep (?:an eye|track|watch|(?:it|that|this|them|both) in mind)|take care of (?:it|that|both|them|this)|" +
  "take (?:it|that|this) on$|see to (?:it|that)|get (?:right )?on (?:it|that)|tell you (?:when|once|as soon)|get .{0,30}\\b(?:going|started|setup|done|sorted|ready|written|playing|open|running)$)", "i");
/** What the user is told to expect. */
const EXPECT = /^the app will ask you\b|^you will (?:be (?:reminded|notified)|get a reminder)\b/i;

/** How long it will remember something is said as well: "as long as we are talking". */
const WHILE_WE_TALK = /\b(?:while|as long as) we\b|\b(?:this|our) (?:conversation|chat|talk)\b|जब तक|बातचीत/i;
/** Speaks of the assistant itself. */
const OF_ITSELF = /^(?:मैं|मैंने|हम|हमने)$/;

const lineOf = (tokens: Token[]): string => tokens.map(({ kinds }) => `<${[...kinds].join(" ")}>`).join("");
const isIn = (kind: string, tokens: Token[]): boolean => tokens.some(({ kinds }) => kinds.has(kind));
/** The parts of a sentence between its signs. */
const partsOf = (tokens: Token[]): Token[][] => {
  const parts: Token[][] = [[]];
  for (const token of tokens) if (token.kinds.has("break")) parts.push([]); else parts.at(-1)!.push(token);
  return parts.filter((part) => part.length > 0);
};

/**
 * What a sentence claims, if anything. `onlyTalks` if there are no actions at all: then a draft that is ready is one that
 * follows in words. In a story, only what the assistant says of itself counts, and when nothing on the PC was asked for, also
 * what is there only if this assistant has seen to it: "Your alarm is set for six."
 */
export const claimIn = (sentence: string, onlyTalks = false, asked: About = "pc"): Claim | undefined => {
  const about = asked === "how" ? "else" : asked;
  const tokens = tokensOf(sentence).map((token) => (about === "pc" && token.kinds.has("paper") ? { ...token, kinds: new Set([...token.kinds, "thing"]) } : token));
  const shapes = tokens.some(({ word }) => DEVANAGARI.test(word)) ? HINDI : ENGLISH;
  const isQuestion = /[?？]\s*$/.test(sentence);
  const inWords = onlyTalks || /:\s*$/.test(sentence);
  // "It is open already" speaks of something earlier.
  const already = /\balready\b|पहले से/i.test(sentence);
  const parts = partsOf(tokens);
  let found: Claim | undefined;
  let only = false;
  for (const [i, clause] of parts.entries()) {
    // Only the last part of a sentence asks: "It is set for four, or shall I move it?"
    const asks = isQuestion && i === parts.length - 1;
    const has = (kind: string): boolean => isIn(kind, clause);
    only ||= has("if");
    if (has("not") || has("other")) continue;
    // "एक draft तैयार है:" is followed by it. "Message भेज दिया" says more than words can do.
    if (inWords && has("text") && has("words") && !clause.some(({ kinds }) => (kinds.has("bare") || kinds.has("stem")) && !kinds.has("words"))) continue;
    const line = lineOf(clause);
    const said = clause.map(({ word }) => word).join(" ");
    if (i === 0 && !asks && PROMISES.test(said) && !(/ in mind\b/i.test(said) && (about === "else" || WHILE_WE_TALK.test(sentence))) && (about !== "else" || /^i /i.test(said))) return "will";
    if (i === 0 && EXPECT.test(said)) found = "state";
    if (shapes === HINDI && !asks && !only && (about === "pc" || has("what")) && WILL_LOOK.test(line)) return "will";
    // "That's done, then. Now rest." can be about the user's day.
    if (about === "pc" || (about === "anything" && parts.length === 1 && !/^(?:it|that) /i.test(said))) {
      if (i === 0 && !asks && SAYS_DONE.test(said)) return already ? "state" : "did";
      if (shapes === HINDI && !asks && HAPPENED.test(line)) return already ? "state" : "did";
    }
    if (about === "pc" && !asks && WILL_DO_SO.test(said)) return "will";
    if (about === "pc" && !asks && DID_SO.test(said)) return "did";
    // "The volume is 60." can be that of a box, and "All the good videos are on YouTube." is about no app of this PC.
    const app = clause.some(({ kinds }, at) => at < 2 && kinds.has("app"));
    const ours = about === "pc" || (about === "anything" && (((has("ours") || app) && !(has("level") && has("number") && !has("to") && !has("par"))) || (shapes === HINDI && SHORT.test(line) && !(inWords && has("words")))));
    // "I'll put it simply" is about nothing on a PC, and "I closed the window and went to bed" is told by somebody in a story.
    if (!ours && (!(has("noun") || has("any") || has("keep")) || (has("done") && !(shapes === HINDI ? clause.some(({ word }) => OF_ITSELF.test(word)) : has("have") || has("soon") || has("will"))))) continue;
    if (shapes === HINDI && !EVIDENCE.test(line) && !SHORT.test(line)) continue;
    for (const { claim, test, own, first, sure, alone } of shapes) {
      if ((!ours && !own) || (first && i > 0) || (!sure && (asks || only)) || (alone && has("verb")) || (claim === "state" && has("what")) || !test.test(line)) continue;
      if (claim === "will" && WHILE_WE_TALK.test(sentence)) continue;
      if (claim === "will" || (claim === "did" && !already)) return claim;
      found = "state";
    }
  }
  return found;
};

const OF_THE_PC = /(?<![\p{L}\p{M}])(?:pc|computer|laptop|system|screen|machine|पीसी|कंप्यूटर|कम्प्यूटर|लैपटॉप|सिस्टम|स्क्रीन)(?![\p{L}\p{M}])/iu;
const ONLY_BY: [RegExp, string][] = [
  [/(?<![\p{L}\p{M}])(?:lock(?:ed|s|ing)?|लॉक)(?![\p{L}\p{M}])/iu, "system_lock"],
  [/(?<![\p{L}\p{M}])(?:asleep|sleep(?:s|ing)?|sula(?:ya)?|so (?:gaya|raha|jayega|jaega)|स्लीप|सुला|सुलाया|सो (?:गया|रहा|जाएगा))(?![\p{L}\p{M}])/iu, "system_sleep"],
  [/(?<![\p{L}\p{M}])(?:shut(?:s|ting)?[ -]?(?:down|it down)|restart(?:ed|s|ing)?|reboot(?:ed|s|ing)?|शट ?डाउन|रीस्टार्ट|रिस्टार्ट)(?![\p{L}\p{M}])/iu, "system_power"],
];
/**
 * Whether a sentence says that the PC is locked, asleep or going down, although not this was done but something else. Whoever hears that walks
 * away from an open PC. A routine can do anything, and so can what the user has just stopped.
 */
export const isAboutAnother = (sentence: string, worked: ReadonlySet<string>): boolean => {
  const text = sentence.normalize("NFC");
  return !worked.has("routines") && !worked.has("*") && !/[?？]\s*$/.test(text) && !/(?<![\p{L}\p{M}])(?:not|n't|nahin?|नहीं|can|could|if|would)(?![\p{L}\p{M}])/iu.test(text) && OF_THE_PC.test(text) && ONLY_BY.some(([words, tool]) => words.test(text) && !worked.has(tool));
};

/** To look, to find and to read, and in Hindi. */
const LOOKED: [RegExp, string][] = [
  [/\b(?:looked (?:for|at|up|through|into)|gone through|went through|had a look(?: at)?|taken a look(?: at)?|found|checked|searched(?: for)?|read|seen|scanned|reviewed)\b/gi, "noticed"],
  [/(?<![\p{L}\p{M}])(?:मिल (?:गया|गई|गए|गयी|गये|गईं)|मिला|मिली|मिले|मिलीं|(?:देख|पढ़|पढ\u093c|ढूँढ|ढूंढ|खोज|(?:चेक|सर्च|check|search|read) कर) (?:लिया|ली|लिए|लीं|लिये|दिया|दी))(?![\p{L}\p{M}])/giu, "दिखा"],
];
/** "Files वापस आ गई हैं": a list shows that they are there again. Who has brought them back is another thing, and the user can have done it. */
const THERE_AGAIN = /(?<![\p{L}\p{M}])(वापस|वापिस|[wv]apas|[wv]apis)((?: [\p{L}\p{M}]+){0,4}) (?:आ|aa) (?:गया|गई|गए|गयी|गये|गईं|gaya|gayi|gai|gaye)(?![\p{L}\p{M}])/giu;
/** Where a file lies is seen in a list. That something was done with it is not. A "setup" is a file as well. */
const LIES = /^(?:up|on|off|in|saved|ready|with|setup)$/i;

/**
 * What has happened by itself, or was done by somebody else: "Download पूरा हो गया है", "Email भेज दिया गया है", "Ravi ने message भेज दिया है". One sees
 * that on a screen and reads it in a letter. "Excel बंद कर दिया" and "मैंने भेज दिया" say what the assistant has done.
 */
const SEEN: [RegExp, string][] = [
  [/(?<![\p{L}\p{M}])(?!(?:मैं|हम)ने(?![\p{L}\p{M}]))[\p{L}\p{M}\d]+ने (?:[^।.!?,;]*(?:दिया|दी|दिए|दिये|दीं|लिया|ली|लिए|लिये|लीं)(?: (?:है|हैं|था|थी|थे))?)/giu, "Somebody"],
  [/(?<![\p{L}\p{M}])(?!(?:मैं|हम) ?ने(?![\p{L}\p{M}]))[\p{L}\p{M}\d]+ ने (?:[^।.!?,;]*(?:दिया|दी|दिए|दिये|दीं|लिया|ली|लिए|लिये|लीं)(?: (?:है|हैं|था|थी|थे))?)/giu, "Somebody"],
  [/(?<![\p{L}\p{M}])(?:हो|रुक|आ|लग|चल|(?:दिया|दी|दिए|दिये|लिया|ली|लिए|लिये|किया|की|किए|किये)) (?:गया|गई|गए|गयी|गये|गईं)(?![\p{L}\p{M}])/giu, "दिखा"],
];
/** "Restarting the PC should fix it" is advice. "Restarting the PC now" is not. */
const ADVICE = /\b(?:should|would|may|might|can|could|helps?|helped|fix(?:es)?|solves?|usually|often|works?)\b/i;

/** An order for the PC, and not only to look, to read or to tell. */
export const ordersThePc = (words: string): boolean => {
  const noted = partsOf(tokensOf(words.trim().replace(POLITE, "").replace(ONLY_LOOK, " "))).map(lineOf);
  const inHindi = words.replace(ONLY_LOOK, " ");
  return noted.some((line) => SURELY_ORDERS.test(line)) || ((ORDERS_IN_HINDI.test(inHindi.replace(TALK_IN_HINDI, " ")) || ORDERS_IN_ROMAN.test(inHindi)) && noted.some((line) => /\b(?:ours|app|thing)\b/.test(line)));
};
const ONLY_LOOK = /\b(?:look (?:at|up)|have a look(?: at)?|read|explain|summari[sz]e|tell me|show me|check|see|dekh(?:o|kar|ke|na)?|batao|bata do|padh(?:o|kar|ke)|samjhao)\b|(?<![\p{L}\p{M}])(?:देख(?:ो|कर|के|ना)?|बताओ|बता दो|पढ़(?:ो|कर|के)?|पढ\u093c(?:ो|कर|के)?|समझाओ)(?![\p{L}\p{M}])/giu;

/**
 * What a sentence claims beyond this, when the assistant has only looked something up: that it has looked, and what it has found. With
 * `inAList`, it has only searched for files, so it does not know either how things are on the PC. `ordered`: the user wants something done
 * as well, so what "has happened" could be that.
 */
export const claimAfterLooking = (sentence: string, inAList: boolean, onlyTalks = false, asked: About = "pc", ordered = false): Claim | undefined => {
  if (!inAList && !ordered && ADVICE.test(sentence) && /^\s*(?:\w+ly\s+)?\w+ing\b/i.test(sentence)) return undefined;
  const seen = inAList || ordered ? LOOKED : [...LOOKED, ...SEEN];
  const rest = seen.reduce((text, [words, instead]) => text.replace(words, instead), sentence.normalize("NFC").replace(THERE_AGAIN, "$1$2"));
  const claim = claimIn(rest, onlyTalks, asked);
  if (claim !== "state") return claim;
  return inAList && tokensOf(rest).some(({ word, kinds }) => ["state", "open", "done", "now", "plays", "level", "runs", "going"].some((kind) => kinds.has(kind)) && !LIES.test(word)) ? "state" : undefined;
};

/** "Both are back in Downloads." "They were put back." "It is in Downloads again." "दोनों files वापस आ गई हैं।" */
const SO = "(?:(?:both|all|now|safely|just|again) )*";
const IS_BACK = new RegExp(
  `(?:\\b(?:is|are|was|were|been|both|now|files?)|['’](?:s|re)) ${SO}(?:(?:put |brought |moved |taken )?back|restored|recovered)\\b|(?:\\b(?:is|are)|['’](?:s|re)) ${SO}in [^.,;!?]{1,40} again\\b|` +
  "(?<![\\p{L}\\p{M}])(?:वापस|वापिस|[wv]apas|[wv]apis|restore|recover|undo|रिस्टोर|रीस्टोर)(?![\\p{L}\\p{M}])[^।.!?]*(?<![\\p{L}\\p{M}])(?:गया|गई|गए|गयी|गये|गईं|दिया|दी|दिए|दीं|है|हैं|gaya|gayi|gai|gaye|diya|di|diye|hai|hain)(?![\\p{L}\\p{M}])", "iu");
const IS_NOT = /(?<![\p{L}\p{M}])(?:not|nothing|none|neither|nahin?|नहीं|already|pehle se|पहले से)(?![\p{L}\p{M}])|n['’]t\b/iu;
/** Whether a sentence says that something is back. After "Bring them back", that means that it was done. */
export const saysItIsBack = (sentence: string): boolean => IS_BACK.test(sentence) && !IS_NOT.test(sentence) && !/[?？]\s*$/.test(sentence);

// -- What the user has said ---------------------------------------------------------------------------

/** A story, a riddle or a game. */
const MADE_UP = /\b(?:stor(?:y|ies)|tale|jokes?|poems?|poetry|riddles?|limerick|lyrics|rap|shayari|kahani|chutkula|kavita|paheli|pretend|imagine|role ?play|interview(?:er)?|practi[cs]e|rehearse|quiz|debate)\b|कहानी|किस्सा|चुटकुल|कविता|शायरी|पहेली|इंटरव्यू|प्रैक्टिस/iu;
/** A text. Without any actions, the answer is nothing but that text, and all kinds of things are said in it. */
const TO_WRITE = /\b(?:write|draft|compose|reword|rephrase|rewrite|translate|shorten|proofread|correct|shorter|longer|simpler|funnier|(?:more|less) (?:polite|formal|casual|friendly)|likho|likhna|likh)\b|लिख|अनुवाद|ट्रांसलेट/iu;
/** Wants to know how something is said in another language. */
const TO_SAY = /\btranslat(?:e|ion)\b|\bhow (?:do|would|can|should) (?:i|you|we) (?:say|write|put)\b|\b(?:in|into|to) (?:hindi|english)\b|(?:हिंदी|हिन्दी|अंग्रेज़ी|अंग्रेजी|इंग्लिश|english|hindi) में|अनुवाद|ट्रांसलेट/iu;
/** Begins with another text, and does not go on with the one before. */
const NEW_TEXT = /\b(?:write|draft|compose|likho|likhna|likh)\b|लिख/iu;
/** Asks how something is in general, or how it is done. But "What did you open?" and "What do you see?" ask about this PC. */
const HOW = new RegExp(
  "^(?:(?:so|and|but|then|well)[\\s,]+)*(?:how (?:do|does|can|could|should|would|to|come)\\b|why\\b(?! (?:did|have|are|were|do not|don['’]?t|can['’]?t|won['’]?t) you)|what (?:does|happens?|would|if)\\b|what do\\b(?! you)|what(?:['’]s| is| are) (?:a|an|the (?:difference|meaning|point|use|best))\\b|" +
  "where (?:do|does)\\b|where (?:are|is)\\b.*\\b(?:saved|stored|kept)\\b)", "iu");
/** The same, anywhere in what was said. */
const HOW_IN_IT = new RegExp(
  "\\b(?:explain|(?:tell me|know|understand) (?:how|why)|difference between)\\b|(?<!\\b(?:tell me|check|see|know|look) )\\bif\\b.*[?？]\\s*$|" +
  "कैसे|क्यों|क्यूँ|मतलब|समझा|फ़र्क|फर्क|(?:होता|होती|होते) (?:है|हैं)|क्या करूँ|क्या करूं|\\b(?:kaise|kyun?|kyon|matlab|kya karun?)\\b", "iu");
/** What an order can begin with, and what says nothing about it. */
const POLITE = /^(?:(?:hey|hi|hello|ok|okay|yes|sure|please|kindly|sterling|vesper)[\s,.!]+)*(?:(?:can|could|would|will) you |i(?:'d| would) like you to |i (?:want|need) you to |would you mind )?(?:please |also |just )*/i;
const ORDERS = shape("(?:(?:^|and|soon) (?:todo.any | todo.bare | todo.thing) | stem do? order)");
/** An order for the PC also when a story or a text is in it: "Set a reminder to practise". But "Open with a joke" is none, and "add a line" goes on with the text. */
const SURELY_ORDERS = shape("(?:^|and|soon) (?:todo.any | todo.opens (?:!to|$) | (?:todo|doing) (?:!break){0,4} (?:ours|app))");
/** What is done to a text as well, as long as it names nothing on the PC: "Add my name." "Add a line about the meeting." But "Add milk to my list" is an order for the PC. */
const TO_A_TEXT = /\b(?:add|put|remove|move|start|end|stop|skip|set|update|open|close|short|long|formal|polite|funny|simple|hindi|english)\b|जोड़|बदल|छोट|लंब|हटा|मिटा|बना|डाल|हिंदी|हिन्दी|इंग्लिश|अंग्रेज़ी/iu;
const PART_OF_A_TEXT = /\b(?:add that|lines?|sentences?|words?|paragraphs?|ending|beginning|greeting|title)\b/i;
const OPENS_IN_HINDI = /भेज|खोल|सेव|याद दिला/;
/** "The meeting is cancelled." tells something, and "Is the meeting cancelled?" asks. */
const TELLS = shape("^ (?:(?:i|it|the) (?:!break)* (?:be|was|have|past|verb|will|doing) | (?:name|first|thing)+ (?:be|was|have|will))");
/** "एक मेल ड्राफ्ट करना है।" is an order too. */
const WANTS_IN_HINDI = /[\p{L}\p{M}]न[ाी] (?:है|होगा)|चाहिए/u;
const ORDERS_IN_ROMAN = /\b(?:kholo|bajao|chalao|lagao|hatao|bhejo|dikhao|karo|(?:kar|khol|laga|bhej|chala|baja|hata|rakh|utha|jaga|dila) (?:do|dena|dijiye|dijie)|kijiye|kijie|chahiye|sunna hai)\b/i;
/** These orders are carried out by talking. */
const TALK_IN_HINDI = /(?<![\p{L}\p{M}])(?:बता|सुना|समझा|लिख|कह|बोल)[\p{L}\p{M}]*(?: (?:दो|दीजिए|देना))?/gu;
/** Wants something done without giving an order: "It's too loud." */
const WISHES = new RegExp(
  "\\btoo (?:loud|quiet|bright|dark|dim)\\b|^(?:(?:a|much|bit|little|lot) )*(?:louder|quieter|softer|brighter|darker|dimmer)\\b|\\b(?:wake|remind) me\\b|\\b(?:don['’]?t|do not) let me (?:forget|miss|sleep)\\b|\\blet me know when\\b|\\btell me when\\b.*\\b(?:over|up|done|past|it['’]?s)\\b|" +
  "^(?:time|count down)\\b.*\\b(?:seconds?|minutes?|hours?)\\b|^do not disturb\\b|\\blights? (?:on|off)\\b|\\b(?:i|we) (?:need|want|would like)\\b.*\\b(?:alarm|reminder|timer|music|volume|brightness)\\b|" +
  "(?:बहुत|ज़्यादा|थोड़[ाी]|काफ़ी) (?:तेज़|तेज|धीम[ीा]|धीरे|कम|bright|loud|dark)|(?:उठा|जगा|दिला) (?:देना|दीजिए|दो)|(?:आवाज़|volume|brightness) कम|\\bawaa?z (?:thodi |bahut )?(?:kam|tez)\\b", "iu");
/** Asks whether something was done, or is so. */
const ASKS_WHETHER = new RegExp(
  "^(?:(?:so|and|but|then|well)[\\s,]+)*(?:(?:is|are|was|were) (?:it|that|they|both) (?:\\w+ )?(?:done|set|open|closed|on|off|saved|sent|ready|running|playing|locked|muted|there)\\b|did (?:it|that) (?:work|go through|save|send|open)\\b|(?:did|have) you (?:do|done|did|set|open|opened|close|closed|save|saved|send|sent|play|played|turn|turned|start|started)\\b)|" +
  "^(?:हो ग(?:या|ई)|हुआ|(?:कर|लगा|भेज|खोल|चला|बजा) द(?:िया|ी))(?: क्या)?\\s*[?？]|^(?:ho ga?ya|kar diya|laga diya)\\b.*[?？]", "iu");
/** The user's own things, and the assistant itself. */
const MINE = /\b(?:my|me|i|you|your|this pc|this computer|this laptop)\b/i;
/** Tells what they have done, or what has happened. */
const TOLD = /\b(?:i|we)(?:['’]ve| have) (?!(?:a|an|the|to|no|some|my|two|three)\b)|\b(?:i|we) (?:just|finally|finished|bought|sent|packed)\b|मैंने|हो ग(?:या|ई|ए)|कर ल(?:िया|ी)/iu;
/** A few words without anything on the PC in them, such as "Yes, please." and "And then?", belong to what was said before. */
const FEW_WORDS = 5;

/**
 * What the user's words are about. `before` is what they can refer to: the question that the assistant has just asked, or else
 * what the last turn was about.
 */
export const aboutOf = (words: string, withActions: boolean, before: About = "anything"): About => {
  const all = words.trim();
  const plain = all.replace(POLITE, "");
  const parts = partsOf(tokensOf(plain));
  const has = (kind: string): boolean => parts.some((part) => isIn(kind, part));
  const noted = parts.map(lineOf);
  const inHindi = ORDERS_IN_HINDI.test(all.replace(TALK_IN_HINDI, " ")) || ORDERS_IN_ROMAN.test(all);
  const text = MADE_UP.test(all) || (!withActions && (TO_WRITE.test(all) || TO_SAY.test(all)));
  const how = before === "else" ? "else" : "how";
  // "Why is it so loud? Turn it down." asks first, and is an order all the same.
  const then = /[?？.!।]\s+(\S[^]*)$/u.exec(plain)?.[1]?.replace(POLITE, "");
  if (HOW.test(plain) && !(then && partsOf(tokensOf(then)).some((part) => ORDERS.test(lineOf(part))))) return how;
  if (noted.some((line) => SURELY_ORDERS.test(line)) || (inHindi && (has("ours") || has("app") || OPENS_IN_HINDI.test(all)))) return "pc";
  const orders = inHindi || noted.some((line) => ORDERS.test(line));
  // "Add a line about the deadline" goes on with the text.
  if (text || (orders && before === "else" && TO_A_TEXT.test(all) && (!has("noun") || PART_OF_A_TEXT.test(all)))) return "else";
  if (orders) return "pc";
  if (WISHES.test(all) || ASKS_WHETHER.test(plain)) return "pc";
  if (HOW_IN_IT.test(all)) return how;
  const hindi = DEVANAGARI.test(all);
  const isQuestion = /[?？]\s*$/.test(all);
  // In the middle of a story, "What did he do with the phone?" belongs to it.
  if ((before === "else" || before === "how") && isQuestion && !hindi && !has("app") && !MINE.test(all)) return before;
  const isAbout = parts.some((part, i) => {
    const asks = isIn("what", part) || (i === parts.length - 1 && isQuestion);
    if (!["noun", ...(hindi ? ["stem"] : asks ? ["any", "bare"] : [])].some((kind) => isIn(kind, part))) return false;
    if (asks) return true;
    const said = part.map(({ word }) => word).join(" ");
    return hindi ? inHindi || WANTS_IN_HINDI.test(said) : !TELLS.test(lineOf(part));
  });
  if (isAbout) return "pc";
  if (all.split(/\s+/).length <= FEW_WORDS && !has("noun") && before !== "anything") return before;
  // Whoever asks about something else, or tells what they have done, wants nothing done: "8 बज गए", "You're all set."
  return (isQuestion && !/\b(?:can|could|would|will) you\b/i.test(all)) || TOLD.test(all) ? how : "anything";
};

/**
 * Whether the answer is a sentence that the user wants to say, as after "How do I say that in Hindi?" Nothing in it is meant for
 * the assistant. `about` is what the words are about, and `before` whether it was so in the last turn: "And more formal?"
 */
export const asksForWords = (words: string, about: About, before: boolean): boolean =>
  about !== "pc" && (TO_SAY.test(words) ? about !== "anything" : before && about === "else" && !NEW_TEXT.test(words) && !MADE_UP.test(words));

/**
 * Here begins a text that somebody else is to read. What it says is not the assistant's own. After an order for the PC, "Hello,
 * sir." only greets.
 */
export const beginsText = (sentence: string, about: About): boolean => /(?:^|:\s)["“'‘]?(?:dear|respected|subject|to whom|प्रिय|आदरणीय)(?![\p{L}\p{M}]).*[,:!]/iu.test(sentence) ||
  (about !== "pc" && /(?:^|:\s)["“'‘]?(?:hi|hello|hey|नमस्ते)(?![\p{L}\p{M}])(?!,? (?:sir|ma'?am|boss|सर|मैम)(?![\p{L}\p{M}])).*[,:!]/iu.test(sentence)) || (sentence.match(/["“”]/g)?.length ?? 0) % 2 === 1;
