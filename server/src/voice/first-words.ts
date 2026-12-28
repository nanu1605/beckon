import { inHindi } from "./sentences.ts";

/**
 * Ready-made first words, such as "Yes, sir." They are spoken beforehand and played as soon as it is known what the user
 * said, so that nobody waits in silence while the answer is being made. Nobody knows the answer yet. So they never promise
 * anything (spec 7.6), and after a question they must not sound like a yes or a no.
 */

/** What the user said, as far as the first words need to know. */
export type Kind =
  | "request"
  | "question"
  /** A question to or about the assistant itself. "One moment" would be a strange answer to "How are you?" */
  | "personal"
  /** The user tells something. */
  | "talk"
  /** A word or two, mostly the answer to a question of the assistant. */
  | "go_on";
/**
 * `look_up` comes after them, once the model has asked for something that takes a moment to find. The others are whole answers: `thanks`
 * to nothing but thanks, and `approval` when an action waits for the user's approval on the screen.
 */
export type Phrase = Kind | "look_up" | WholeAnswer;
export type WholeAnswer = "thanks" | "approval";
export const isWholeAnswer = (kind: Phrase): kind is WholeAnswer => kind === "thanks" || kind === "approval";
export type Phrases = Record<Phrase, string[]>;
export type FirstWords = Record<"english" | "hindi", Phrases>;

/** Whole words. `\b` does not work for Hindi. */
const word = (list: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, "iu");
const atStart = (list: string): RegExp => new RegExp(`^[^\\p{L}\\p{N}]*(?:${list})(?![\\p{L}\\p{M}])`, "iu");

/** The answer to these is itself a word or two. Only when little else is said. */
const NONE = word(
  "never ?mind|forget it|thanks?|thank ?you|good ?night|bye|goodbye|that'?s all|(?:can|do|did) you hear me|are you (?:there|listening)|" +
  "रहने दो|छोड़ो|शुक्रिया|धन्यवाद|थैंक्स|थैंक यू|थैंक्यू|सुन (?:रहे|रही|पा) (?:हो|हैं|रहे|रही)|सुनाई",
);
const NONE_WORDS = 6;
/**
 * These only alone: "Stop the music" and "Hey, open Chrome" are requests. They are compared without any signs, so that there is
 * only one way to read them: somebody can say "hello" twenty times, and trying all ways took longer with every word.
 */
const NONE_ALONE = new RegExp(
  "^(?:(?:stop|cancel|wait|hold on|enough|(?:be )?quiet|shut up|good ?(?:morning|afternoon|evening)|hello|hi|hey|really|रुको|रुक जाओ|बस|चुप|नमस्ते|हेलो|हैलो|सच में)" +
  "(?: (?:it|that|now|please|a (?:minute|second|moment)|there|sterling|vesper|करो|हो जाओ|रहो|स्टर्लिंग|वेस्पर))?(?: |$))+$", "iu",
);
const withoutSigns = (words: string): string => words.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/**
 * Nothing but thanks, in the order in which people say it: "Okay, thank you so much, Sterling. That's all." The answer to it is
 * known, and nobody has to be asked for it. Anything else makes it something that only the model can answer, such as "And thank
 * you?" after a translation, "No, thanks" and "Thanks, bye".
 */
const ONLY_THANKS = new RegExp((
  "^(?:(?:ok|okay|all ?right|right|great|perfect|good|very good|nice|wonderful|lovely|excellent|super|cool|fine|got it|that s all|that is all|ओके|अच्छा|ठीक है|बढ़िया|बस) ){0,2}" +
  "(?:आपका )?(?:बहुत |bahut ){0,2}(?:thanks|thank you|thankyou|थैंक्स|थैंक यू|थैंक्यू|शुक्रिया|धन्यवाद|shukriya|dhanyavaa?d)" +
  "(?: (?:very much|so much|a lot|a million|सो मच|वेरी मच|आपका))?(?: for (?:that|this|everything|(?:your|the) help))?(?: (?:sir|dear|man|yaar|sterling|vesper|जी|यार|भाई|सर|स्टर्लिंग|वेस्पर))?" +
  "(?: that s (?:all|it)| that is (?:all|it)| that (?:will|ll) be all)?(?: for (?:now|today))?$").normalize("NFD"), "iu");
export const isThanks = (words: string): boolean => !/[?？…]|\.\.\./.test(words) && ONLY_THANKS.test(withoutSigns(words.normalize("NFD")));
/** After these, any ready-made word would be the wrong one. */
const GRAVE = word(
  "died|dead|dying|death|passed away|funeral|suicide|kill(?:ing)? (?:me|myself)|want to die|cancer|accident|hospital|divorced?|miscarriage|depress(?:ed|ion)|hopeless|crying|cried|broke up|left me|lost my|fired|laid off|(?:is|are) no more|" +
  // "My father expired last week" is how many say it in India. A passport expires too.
  "(?:father|mother|dad|mom|mum|papa|mummy|parents?|wife|husband|son|daughter|brother|sister|uncle|aunt|grand\\p{L}+|friend|baby|dog|cat) (?:has |had )?(?:just )?expired|" +
  "मर (?:गया|गई|गए|गईं|जाना|जाऊँ|जाऊं)|मौत|मृत्यु|डेथ|एक्सपायर हो (?:गए|गईं)|देहांत|निधन|स्वर्गवास|(?:गुज़र|गुजर|चल) (?:गया|गई|गए|गईं|बसे|बसी|बसीं)|नहीं (?:रहे|रही|रहीं)|आत्महत्या|हादसा|एक्सीडेंट|अस्पताल|हॉस्पिटल|कैंसर|तलाक़?|रो (?:रहा|रही)|नौकरी (?:चली गई|छूट गई)|छोड़ (?:गया|गई)",
);
export const isGrave = (words: string): boolean => GRAVE.test(words);
/** After these, "My pleasure" would sound strange: a regret, a refusal, and the word itself, which the user may only repeat. */
const NO_PLEASURE = word("sorry|afraid|condolences|can['’]?t|cannot|beyond|thanks|thank ?you|दुख|दुःख|अफ़सोस|अफसोस|माफ़|माफ|खेद|सकत[ाीे]|शुक्रिया|धन्यवाद|थैंक्स|थैंक यू|थैंक्यू");
/** Whether thanks for this reply have only one answer. After a question, they mean "yes" or "no". */
export const deservesThanks = (reply: string): boolean => !/[?？]/.test(reply) && !NO_PLEASURE.test(reply);
const GO_ON_WORDS = 3;
/** Whoever says this tells something, also in two words: "She left." */
const TELLS = atStart("i|i['’](?:m|ve|ll|d)|my|he|she|it|it['’]s|we|they|you|the|there|मैं|मैंने|मुझे|मेर[ाीे]|वह|वो|उसने|हम|हमने|हमार[ाीे]|यह|ये");
/** "Don't delete it" wants to hear a yes. */
const DO_NOT = new RegExp(`${atStart("please don'?t|don'?t|do not|never").source}|${word("मत").source}`, "iu");
/** What needs the user's approval first, or is no action of Beckon. "Yes, sir" would sound like a promise. */
const RISKY = word(
  "delete|remove|erase|format|uninstall|install|shut (?:it |this |the \\p{L}+ )?down|restart|reboot|(?:turn|switch|power) (?:it |this |the |my )?(?:off (?:the |my |this )?)?(?:pc|computer|laptop)(?: off)?|" +
  "move|rename|password|pin|setup|driver|updates?|wi-?fi|call|dial|phone|message|whatsapp|sms|send|book|order|buy|pay|print|" +
  "डिलीट|(?:हटा|मिटा)(?:ओ|ना|इए|इये)?|रिमूव|फॉर्मेट|फ़ॉर्मेट|इंस्टॉल|इन्स्टॉल|अनइंस्टॉल|शट ?डाउन|रीस्टार्ट|रिस्टार्ट|रीबूट|(?:फिर|दोबारा|दुबारा)(?: से)? चालू|" +
  "(?:पीसी|कंप्यूटर|कम्प्यूटर|लैपटॉप) (?:को )?बंद|मूव|पासवर्ड|पिन|सेटअप|ड्राइवर|अपडेट|अपडेट्स|वाई[- ]?(?:फाई|फ़ाई)|कॉल|फोन|फ़ोन|मैसेज|मेसेज|व्हाट्सएप|व्हाट्सऐप|(?:भेज|खरीद)(?:ो|ना|िए|िये)?|" +
  "बुक|ऑर्डर|पेमेंट|प्रिंट",
);
/** "Can you make phone calls?" may have to be answered with a no. */
const CAN_YOU = atStart("(?:please )?(?:can|could|will|would) you");
const PERSONAL = word("you|your|yourself|how'?s it going|what'?s up|तुम|तुम्हें|तुमने|तुम्हारा|तुम्हारी|तुम्हारे|आप|आपको|आपने|आपका|आपकी|आपके|क्या हाल|हो[?？]");
const ASKS_AT_START = atStart("what|when|where|who|whose|why|how|which|is|are|am|do|does|did|should|shall|can|could|will|would|has|have");
/** "What?" and "क्या मतलब?" want to hear more of the same, and nobody has to look for it. */
const ASKS_BACK_WORDS = 2;
const ASKS_IN_HINDI = word("क्या|कब|कहाँ|कहां|कौन|कौनसा|कौनसी|किसने|किसका|किसकी|किस|क्यों|कैसा|कैसी|कैसे");
/** In English, an order begins a sentence or a part of one. "Next week is busy" and "Look, I am tired" are none. */
const ORDERS = new RegExp(
  "(?:^[^\\p{L}\\p{N}]*|[.!?,;:]\\s*|\\b(?:and|but|then|now|please|kindly|also|just)\\s+)(?:open|close|play|pause|resume|stop|cancel|skip|next|previous|set|turn|switch|put|make|create|" +
  "find|search|look|show|read|send|share|take|capture|copy|clear|empty|lock|sleep|remind|remember|note|save|write|draft|type|translate|" +
  "summari[sz]e|minimi[sz]e|maximi[sz]e|mute|unmute|increase|decrease|raise|lower|start|run|update|research|call|tell|explain|give|add|check|get|go to|bring up|pull up|hide|dim|shuffle|" +
  "delete|remove|erase|format|install|uninstall|shut|restart|reboot|move|rename|dial|message|book|order|buy|pay|print)\\b" +
  "(?!\\s*,|\\s+(?:is|isn'?t|has|hasn'?t|was|wasn'?t|failed|keeps|doesn'?t|week|month|year|time)\\b)", "iu",
);
/** Only forms that are orders and nothing else, such as "हटाओ" and "खोलिए". "लगा" is also "it felt", "चला" also "went". */
export const ORDERS_IN_HINDI = word(
  "(?:चला|लगा|बना|बता|सुना|समझा|बढ़ा|घटा|हटा|मिटा|दिखा|बजा|दिला|मिला|घुमा)(?:ओ|इए|इये)|(?:खोल|भेज|डाल|लिख|रख|ढूंढ|ढूँढ|देख|रोक|पढ़|निकाल|जोड़|बदल|छाँट)(?:ो|िए|िये)|" +
  "करो|कीजिए|रखना|दिलाना|जाओ|" +
  "(?:दो|देना|दीजिए|लो|लेना|कर)(?=\\s*(?:[।.!?,]|और|$))",
);

/** Something is to be done. Not the same as the kind: "Delete it" is an order too, but nobody says yes to it. */
export const asksToAct = (words: string): boolean => ORDERS.test(words) || ORDERS_IN_HINDI.test(words) || CAN_YOU.test(words);

/** By rules, because asking a model would take longer than these words are meant to bridge. Null for none. */
export const kindOf = (words: string): Kind | null => {
  const count = words.trim().split(/\s+/).length;
  if ((count <= NONE_WORDS && NONE.test(words)) || isThanks(words) || NONE_ALONE.test(withoutSigns(words)) || GRAVE.test(words)) return null;
  // "Don't I have a meeting at four?" is a question.
  if (DO_NOT.test(words) && !/[?？]\s*$/.test(words)) return "request";
  if (CAN_YOU.test(words)) return "question";
  if (/[?？]\s*$/.test(words) || ASKS_AT_START.test(words) || ASKS_IN_HINDI.test(words)) {
    if (count <= ASKS_BACK_WORDS) return null;
    if (!PERSONAL.test(words)) return "question";
    return count <= GO_ON_WORDS ? null : "personal";
  }
  const risky = RISKY.test(words);
  if (ORDERS.test(words) || ORDERS_IN_HINDI.test(words)) return risky ? "question" : "request";
  // "I got the job!"
  if (/[!！]\s*$/.test(words)) return null;
  if (count > GO_ON_WORDS || TELLS.test(words)) return "talk";
  return risky ? "question" : "go_on";
};

/** Puts in the form of address that the user has chosen. With none, the comma before it goes too. */
export const addressed = (phrase: string, address: string): string => (address ? phrase.replaceAll("{address}", address) : phrase.replace(/,? ?\{address\}/g, ""));

const ANNOUNCES = atStart(
  "(?:(?:sure|certainly|right away|of course|very good|yes|all right|ok|okay|now|first),? )*" +
  "(?:I['’]ll|I will|I am going to|I['’]m (?:going|about) to|I (?:need|have) to|we['’]ll|let me|let['’]s|" +
  "(?:opening|closing|building|looking|checking|searching|finding|setting|sending|taking|making|writing|creating|starting|working|getting|reading|turning))",
);
const ANNOUNCES_IN_HINDI = atStart("(?:(?:जी|ठीक है|अच्छा),? )*(?:पहले|(?:मैं|अभी)(?=.*(?:ूँगा|ूँगी|ऊँगा|ऊँगी|(?:ता|ती|रहा|रही) हूँ|ते हैं|लूँ|दूँ)))");
/** "मैं यह नहीं कर सकती" and "Opening it needs your approval" begin in the same way. */
const REFUSES = word("can['’]?t|cannot|don['’]t|won['’]t|isn['’]t|not|needs|afraid|beyond|सकता|सकती");
const sentencesOf = (text: string): string[] => text.trim().split(/(?<=[.!?।])\s+/);
/** "I'll set that now — and accommodate is spelled with two c's." announces something, and then it answers. */
const ANSWERS = /\s[—–-]\s+(?:and\s+|but\s+)?(?!I['’ ]).*\b(?:is|are|was|has)\b/iu;
const onlyAnnounces = (sentence: string): boolean =>
  (ANNOUNCES.test(sentence) || ANNOUNCES_IN_HINDI.test(sentence)) && !REFUSES.test(sentence) && !ANSWERS.test(sentence);
/** What a model writes beside a call nearly always only says what it is about to do: "I'll look for it." Leaves those sentences out. */
export const withoutAnnouncements = (text: string): string => sentencesOf(text).filter((s) => !onlyAnnounces(s)).join(" ");

/** Without them, "It is 450." would be the same as "It is open." */
const SMALL = new Set(("a an the is are was it its that this there has have s and of in on at to for i you your now sir " +
  "है हैं था का की के को में पर से और यह वह ये गया गई दिया दी कर हो").split(" "));
const wordsOf = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((w) => !SMALL.has(w));
/** Puts what is left before the sentence that comes with the call, except what that says again. */
export const together = (beside: string, sentence: string): string => {
  const known = new Set(wordsOf(sentence));
  const more = sentencesOf(beside).filter((s) => {
    const own = wordsOf(s);
    // "18 percent of 2500 is 450." and "That is 450, and the calculator is up." are the same answer.
    return !own.some((w) => /^\d+$/.test(w) && known.has(w)) && own.filter((w) => known.has(w)).length * 2 < own.length;
  });
  return [...more, sentence].join(" ").trim();
};

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** Forms of address that a model also writes in Hindi letters. A first name is none of these: it can be part of what is said. */
const TITLES: Record<string, string> = { sir: "sir|सर", "ma'am": "ma'?am|मैम|मैडम", boss: "boss|बॉस" };
const titles = (address: string): string | undefined => TITLES[address.toLowerCase()];
/** "sir" is "सर" in Hindi. English letters would be spoken by the rules of English. */
export const inHindiLetters = (address: string): string => titles(address)?.split("|").find(inHindi) ?? address;
/** "Sir", "ma'am" or "boss", and not a name. */
export const isTitle = (address: string): boolean => titles(address) !== undefined;
/** After "Yes, sir." none of these says anything new. After "One moment, sir." each of them can be the answer. */
const CONFIRMING = "yes|certainly|of course|right away|very good|very well|sure|understood|all right|जी|बिल्कुल|बिलकुल|ज़रूर|जरूर|ठीक है";

/**
 * Takes the first words off an answer that says them again, although the model was told not to: after "Yes, sir."
 * comes "The volume is at thirty." and not "Yes, sir, the volume is at thirty."
 */
export const withoutRepeat = (answer: string, said: string, kind: Phrase, address: string): string => {
  const head = escaped(said.split(",")[0]!.replace(/[.!?।\s]+$/u, ""));
  const heads = kind === "request" || kind === "go_on" ? `${head}|${CONFIRMING}` : head;
  const name = address ? `(?:${titles(address) ?? escaped(address)})(?![\\p{L}\\p{M}'])` : "$^";
  // "Well, I" and "Yes sir" begin with them. "Well done", "Well-being" and "अच्छा है" do not.
  const again = new RegExp(`^(?:${heads})(?:\\s*[,.!।…]+\\s*(?:${name})?|\\s+[—–-]\\s+|\\s+${name}|\\s*$)[\\s,.!।…]*`, "iu");
  let rest = answer;
  for (let i = 0; i < 2; i += 1) rest = rest.replace(again, "");
  return rest === answer ? answer : upper(rest);
};

/** "Sir" once in a reply is enough (spec 7.2). Takes it out where it stands apart: ", sir." or "Sir, …". */
export const withoutAddress = (sentence: string, address: string): string => {
  const name = titles(address);
  if (!name) return sentence;
  const rest = sentence
    .replace(new RegExp(`^\\s*(?:${name})\\s*[,।]\\s*`, "iu"), "")
    .replace(new RegExp(`(?:\\s?,)?\\s(?:${name})(?=\\s?(?:[,.!?।…:;]|\\s[—–-]\\s|$))`, "giu"), "");
  return rest === sentence ? sentence : upper(rest);
};
