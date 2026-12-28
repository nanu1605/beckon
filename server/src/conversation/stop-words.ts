/**
 * "Stop", "never mind" and "रुक जाओ" need no answer (spec 7.7). The app has fallen silent already when somebody talks over it,
 * and now it stays so. Only when nothing else was said: "Stop the music" is a wish.
 */
const STOPS = new Set([
  "stop", "stop it", "stop that", "stop now", "stop talking", "stop everything", "stop stop", "cancel", "cancel it", "cancel that", "never mind", "nevermind", "forget it", "leave it", "enough", "that's enough", "quiet", "be quiet",
  "shut up", "wait", "wait wait", "wait stop", "stop wait", "wait a moment", "wait a minute", "wait a second", "hold on", "one minute", "ruk", "ruko", "ruk jao", "ruk jaiye", "rukiye", "rehne do", "rahne do", "rehne dijiye", "bas", "bas bas", "bas karo", "ek minute", "chup", "chup karo", "chup ho jao", "chhodo", "chodo",
  "रुक", "रुको", "रुको रुको", "रुक जाओ", "रुक जाइए", "रुकिए", "रुकिये", "रहने दो", "रहने दीजिए", "रहने दें", "बस", "बस बस", "बस करो", "बस कीजिए", "चुप", "चुप करो", "चुप हो जाओ", "छोड़ो", "छोड़ दो", "छोड़िए", "एक मिनट", "एक मिनट रुको", "रुको एक मिनट", "वेट", "स्टॉप", "कैंसल", "कैंसिल", "कैंसल करो",
].map((words) => words.normalize("NFD")));

/** What people say beside it, and what changes nothing. */
const BESIDE = /(?<![\p{L}\p{M}])(?:please|okay|ok|now|sterling|vesper|sir|yaar|प्लीज\u093c?|ओके|यार|अब|स्टर्लिंग|वेस्पर)(?![\p{L}\p{M}])/gu;

export const isStop = (words: string): boolean => {
  const plain = words.normalize("NFD").toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}']+/gu, " ").trim();
  return STOPS.has(plain) || STOPS.has(plain.replace(BESIDE, " ").replace(/ +/g, " ").trim());
};

/** While a question for an approval is on the screen, these mean "Cancel". Alone, "no" is an answer like any other. */
const NOES = new Set(["no", "no no", "no thanks", "no thank you", "don't", "do not", "don't do it", "don't do that", "nahi", "nahin", "nahi nahi", "mat karo", "nahi karna", "rehne do", "नहीं", "नहीं नहीं", "ना", "मत करो", "नहीं करना", "नहीं करना है", "मत करना", "नो"].map((words) => words.normalize("NFD")));
export const isNo = (words: string): boolean => {
  const plain = words.normalize("NFD").toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}']+/gu, " ").replace(BESIDE, " ").replace(/ +/g, " ").trim();
  return NOES.has(plain);
};
