import assert from "node:assert/strict";
import { test } from "node:test";
import { isStop } from "../src/conversation/stop-words.ts";

test("stop words are known in both languages, and only when nothing else is said", () => {
  for (const words of [
    "Stop.", "Stop!", "Okay, stop.", "Stop, please.", "Never mind.", "Sterling, stop it.", "That’s enough.", "Cancel.", "Ruk jao.", "Rehne do, yaar.", "Bas.", "Wait, stop.", "Hold on.",
    "रुक जाओ।", "रुको!", "बस, बस।", "रहने दो यार।", "छोड़ो।", "छोड़िए।", "प्लीज़ रुकिए।", "चुप हो जाओ।", "एक मिनट, रुको।", "एक मिनट।",
  ]) assert.ok(isStop(words), words);
  for (const words of [
    "", "…", "Stop the music.", "Don't stop.", "Cancel my meeting.", "Where is the bus stop?", "Never mind the rain, how warm is it?", "Please.", "Okay.", "Enough about me, how are you?", "Wait for me.", "Give me one minute to think.",
    "रुको, एक मिनट। यह वाला नहीं।", "गाना रोक दो।", "बस कब आएगी?", "रहने की जगह बताओ।", "चुप क्यों हो?",
  ]) assert.ok(!isStop(words), words);
});
