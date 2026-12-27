/** What is spoken is written down in the letters of its language. The speech models take those of the neighbours for Hindi as well (letters.ts). */
const INDIAN_WORDS = /[\u0900-\u0dff\u200c\u200d]+/g;
/** Hindi is mostly typed in Latin letters. Its small words show it. Those that are English words too, such as "to", "the", "main", "hum" and "mere", are left out. */
const SMALL_WORDS = new Set((
  "hai hain hoon tha thi ka ki ko ke kya kyu kyun kyon kaise kaisa kaisi kab kahan kaha kaun kitna kitne kitni kar karo karna karke karte karta karti karunga karungi kardo kijiye kijie diya diye dena dedo dijiye dunga dungi " +
  "liya lena lelo lijiye gaya gayi gaye raha rahi rahe hua hui hoga hogi honge mera meri mujhe mujhko mujhse tum tumhara tumhari aap aapka aapki aapke apna apni apne hamara humara yeh woh voh nahi nahin aur " +
  "lekin mein bhi sirf abhi phir kal aaj subah shaam raat baje batao bata bataiye bolo suno sunao kholo khol chalao chala bajao lagao laga bhejo bhej dikhao dikha likho likh padhao dhundo dhoondo hatao badhao ghatao " +
  "zyada jyada thoda thodi bahut bohot accha acha achha theek thik haan yaar bhai chahiye chahie sakta sakte sakti wala wali wale kuch matlab samajh samjhao kripya shukriya dhanyavaad namaste ruko ek ya dono doosra dusra agla agli pehla pehli gaana gana gao kahani mausam samjha sawal jawab naam kaam ghar paani khana dost shaadi"
).split(" "));
/** Those of English that are no Hindi words. Where they are more, a Hindi word is only spoken of: "What does kal mean?" */
const ENGLISH_WORDS = new Set((
  "a an i i'm i've i'll am was were been be does did can could will would shall should may might must my you your you're she it it's its we they them his her their this that these those what who whom whose which when where why how of on at for from " +
  "with into about as by and but if not don't doesn't didn't isn't can't won't there here"
).split(" "));

/** Hindi or Hinglish, spoken or typed. One such word in an English sentence can be a quotation: "How do you write नमस्ते in English?" */
export const isHindi = (words: string): boolean => {
  // The "ya" at the beginning of an English answer means yes.
  const all = words.replace(/\b[A-Z]{2,}\b|^\W*[Yy]a\b/g, "").toLowerCase().match(/[a-z']+/g) ?? [];
  const english = all.filter((word) => ENGLISH_WORDS.has(word)).length;
  const indian = words.match(INDIAN_WORDS)?.length ?? 0;
  if (indian > 0) return indian > 1 || english < 2;
  const small = all.filter((word) => SMALL_WORDS.has(word)).length;
  return small > 0 && small >= english && small * 5 >= all.length;
};
