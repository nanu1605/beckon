/**
 * "Type what I say" (10.3, action 29). From then on, everything goes to the window in front exactly as it was said, and the text model is
 * not asked, until the user says "stop typing".
 */
const plain = (words: string): string => words.normalize("NFD").toLowerCase().replace(/[^\p{L}\p{M}\p{N}']+/gu, " ").replace(/(?<![\p{L}\p{M}])(?:please|okay|ok|now|sterling|vesper|sir|yaar|प्लीज\u093c?|ओके|यार|अब)(?![\p{L}\p{M}])/gu, " ").replace(/ +/g, " ").trim();
const rule = (...patterns: string[]): RegExp => new RegExp(`^(?:${patterns.join("|")})$`.normalize("NFD"), "u");

const BEGINS = rule(
  "(?:can you )?(?:type|write)(?: down)? (?:what|whatever|everything|exactly what)(?: that)? (?:i|i'm)(?: am| will)? (?:say|saying|dictate|dictating|speak)(?: from (?:here )?on)?",
  "(?:start|begin|take) (?:the |a )?(?:dictation|dictating|typing)(?: mode)?", "dictation(?: mode)?(?: on)?",
  // "Jo main bol raha hoon woh likhte jao": what I am saying, then the typing. What somebody has said before is something else.
  "(?:jo|जो)(?: \\S+){0,3} (?:bol|kah|बोल|कह)(?: ?(?:u|un|oon|ta|ti|unga|ungi|raha|rahi|ूँ|ूं|ता|ती|ूँगा|ूंगा|ूँगी|ूंगी|रहा|रही))(?: \\S+){0,3} (?:type|likh\\S*|टाइप|लिख\\S*)(?: \\S+){0,3}",
);
const ENDS = rule(
  "(?:stop|end|finish|quit)(?: the)? (?:typing|dictation|dictating|writing)(?: mode)?", "dictation off", "(?:typing|type|likhna|dictation)(?: karna)? (?:band|bandh|rok)(?: karo| kar do| do)?",
  "(?:टाइपिंग|टाइप|लिखना|डिक्टेशन|typing|type|dictation)(?: करना)? (?:बंद|बन्द|रोक)(?: करो| कर दो| दो)?", "स्टॉप (?:टाइपिंग|डिक्टेशन)",
);

export const beginsDictation = (words: string): boolean => BEGINS.test(plain(words));
export const endsDictation = (words: string): boolean => ENDS.test(plain(words));
/** The user has said the last words of the text and "stop typing" in one breath. Returns the last words. */
export const beforeTheEnd = (words: string): string | undefined => {
  const [, text, last] = /^([^]*[.!?।…,;])\s*([^.!?।…,;]+[.!?।…]*)\s*$/u.exec(words) ?? [];
  return text && last && endsDictation(last) ? text.replace(/[,;]$/, "") : undefined;
};
