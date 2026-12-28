import assert from "node:assert/strict";
import { test } from "node:test";
import { cancels, isNo, isStop } from "../src/conversation/stop-words.ts";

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

test("whoever waits for a moment has not said no, and a no is one in both languages", () => {
  for (const words of ["Cancel.", "Cancel it, please.", "No.", "No thanks.", "Never mind.", "Forget it.", "Stop.", "Rehne do.", "Nahi nahi.", "नहीं।", "रहने दो।", "कैंसल करो।", "छोड़ दो।", "Okay, cancel."]) assert.ok(isNo(words), words);
  for (const words of ["Wait a minute.", "Hold on.", "Ruko.", "Ek minute.", "One minute.", "Be quiet.", "Bas.", "रुको एक मिनट।", "Wait, wait.", "Yes.", "What does it delete?", ""]) assert.ok(!isNo(words), words);
});

test("a whole sentence can cancel what waits, and a countdown stops with less than a card", () => {
  for (const words of [
    "Cancel the shutdown.", "Cancel it, please don't shut down.", "No, cancel that.", "Nahi, cancel karo.", "Cancel karo.", "Cancel kar do.", "कैंसल कर दो।", "Shutdown cancel kar do.", "No, don't delete them.", "Don't shut it down.", "Nahi, mat karo.",
    "Delete mat karo.", "डिलीट मत करो।", "Stop the shutdown.", "Leave it, I need them.", "Ye rehne do.", "नहीं, रहने दो।", "रहने दे यार", "Jaane do.", "जाने दो।", "ruko mat karo", "रुको मत करो",
  ]) assert.ok(cancels(words, false) && cancels(words, true), words);
  for (const words of ["Wait, I'm not finished.", "Please don't.", "Abhi mat band karo PC.", "Hey, stop it now.", "Ruko ruko!", "अभी बंद मत करो।"]) assert.ok(cancels(words, true), words);
  for (const words of ["Don't cancel it.", "Cancel mat karo.", "Don't stop, go on.", "Ruko mat, chalte raho.", "Yes, go ahead.", "What time is it?", "Haan, kar do.", "Which files are these? I don't know them.",
    // They want something else, or say yes in a friendly way.
    "Stop the music.", "Cancel my four o'clock alarm.", "No problem, I'll press it.", "Don't worry, I'll press it.", "Nahi yaar, volume kam karo.", "गाना रोक दो।", "Alarm cancel kar do.", "Cancel the timer.", "Nahi, main daba raha hoon.", "Never mind the noise, what time is it?", "No, that's fine, go ahead.", "नहीं नहीं, ठीक है।",
    // They only read it, or ask about it.
    "What does it cancel?", "Is it the old one?", "Kya delete hoga?", "क्या यह सब हटा देगा?", "Don't close it, I'm reading.", "Leave it open for a moment.", "Band mat karo, main padh raha hoon.",
  ]) assert.ok(!cancels(words, false), words);
  for (const words of ["Can you cancel it?", "Could you call it off?", "Never mind, what time is it?", "No, don't go ahead.", "Do not do that, please, it is wrong.", "Leave it, I'll do it later.", "No, leave them where they are."]) assert.ok(cancels(words, false), words);
  for (const words of ["No, don't delete the video.", "Nahi, video delete mat karo.", "Cancel the move."]) assert.ok(cancels(words, false), words);
  for (const words of ["Yes, do it.", "How long does it take?", "Don't cancel it.", "Haan, band kar do.", "Notepad band karo."]) assert.ok(!cancels(words, true), words);
});
