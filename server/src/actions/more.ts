/**
 * Whether the user wants more than to hear the answer: to have it noted, sent, typed or used for something. Then the model that holds the
 * conversation goes on with it. Otherwise the answer is spoken as it is: that is half a second sooner, and nobody can add to it.
 * A word too many here only costs that half second.
 */
const word = (list: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, "iu");

const ENGLISH = word(
  "remind|reminders?|alarm|timer|set|write|note|save|e-?mails?|mail|draft|reply|send|message|type|paste|copy|put|insert|open|play|start|create|make|build|add|close|move|rename|delete|remember|schedule|lock|turn|switch|then|after that|book",
);
const HINDI = word(
  "likh(?:o|na|do|dena|dijiye)?|bhej(?:o|na|do|dena|dijiye)?|bana(?:o|na|do|dena|iye)?|khol(?:o|na|do)?|yaad|laga(?:o|na|do)?|daal(?:o|na|do)?|chala(?:o|na|do)?|phir|uske baad|" +
  "लिख(?:ो|ना|कर|िए)?|भेज(?:ो|ना|कर|िए)?|बना(?:ओ|ना|कर|इए)?|खोल(?:ो|ना)?|याद|लगा(?:ओ|ना)?|डाल(?:ो|ना)?|चला(?:ओ|ना)?|फिर|उसके बाद|सेट|नोट|सेव|कॉपी|ईमेल|मेल|मैसेज|रिमाइंडर|टाइप",
);

export const wantsMore = (words: string): boolean => ENGLISH.test(words) || HINDI.test(words.normalize("NFC"));
