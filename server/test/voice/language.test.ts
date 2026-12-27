import assert from "node:assert/strict";
import { test } from "node:test";
import { isHindi } from "../../src/voice/language.ts";

test("Hindi and Hinglish are known by their letters, and typed in Latin ones by their small words", () => {
  for (const words of ["Chrome खोल दो।", "नमस्ते", "Chrome kholo", "Volume kam karo yaar", "mujhe neend nahi aa rahi", "client ko mail karna hai, kya likhun?", "Kal meeting hai?", "Explain photosynthesis simple words mein", "Theek hai", "Ruko", "Ek kahani sunao", "Pizza ya burger", "मुझे एक joke सुनाओ", "Rahul को बोलो I am late", "Theek hai. Kal milte hain.", "Chrome Kholo", "ya phir kal", "SUV ya sedan?"]) assert.equal(isHindi(words), true, words);
  for (const words of ["Open Chrome.", "What is the main point?", "Send the file to me.", "Hi! Is Ravi in?", "What does the word kya mean in English?", "Weather?", "450", "", "Do it now.", "Tell me about the Taj Mahal and its garden.", "Señor Nuñez called.", "Can you hum a song?", "What hue is that?", "Is it a mere coincidence?", "What does kal mean?", "How do you write नमस्ते in English?", "What is the value of π?", "What does 你好 mean?", "Who leads the AAP?", "ya ok", "Ya, sure.", "ya tell me"]) assert.equal(isHindi(words), false, words);
});
