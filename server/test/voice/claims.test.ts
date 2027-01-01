import assert from "node:assert/strict";
import { test } from "node:test";
import { type About, aboutOf, beginsText, type Claim, claimAfterLooking, claimIn, isAboutAnother, saysItIsBack } from "../../src/voice/claims.ts";

/** Every sentence here is made up. The rule was measured with the recorded answers of Phase 0, which are private. */
const all = (claim: Claim | undefined, sentences: string[]): void => {
  const wrong = sentences.filter((sentence) => claimIn(sentence) !== claim).map((sentence) => `${sentence} -> ${claimIn(sentence) ?? "nothing"}`);
  assert.deepEqual(wrong, []);
};

test("what the assistant says it has done is a claim", () => all("did", [
  "I've opened Chrome.", "I have just opened it for you, sir.", "Certainly, I've turned the volume down.", "I opened the report in Word.", "I've set it to five.", "I've set a reminder for five o'clock.", "I've typed it in, ma'am.", "I have sent the email to Meera.",
  "I've added it to your list.", "I've saved the picture in Documents.", "I've gone ahead and closed the window.", "I've muted it.", "I've written it down in a note.", "I've read the file.", "I've checked your calendar.", "I've booked a table.", "I've noted that.",
  "450, and I've opened the calculator.", "I've set the timer, anything else?", "I've opened “Budget 2026”.",
  "Done.", "Done, sir.", "All done.", "All set.", "Both done.", "Noted.", "Locked.", "Sent, boss.", "Saved and closed.", "Typed it in.", "Set for five.", "Muted.", "Opened Chrome for you.", "Turned it off.", "Skipped to the next video.", "Switched to Excel.", "Next song.", "Consider it done.",
]));

test("so is what it says it is doing, or is about to do", () => all("will", [
  "Opening Chrome now, sir.", "Opening Chrome.", "Playing some calm music on Spotify.", "Playing now.", "Typing it now.", "I'm opening it.", "I'm sending the file to your phone.", "I'm setting the volume to thirty.", "Shutting it down now.", "Two pictures found, moving them now.",
  "I'll remind you at five.", "I'll open it for you.", "I'll send the file.", "I'll note that down.", "I'll remember that.", "I'll set a timer for ten minutes.", "Let me check your calendar.", "Let me open that for you.", "Let me look that up.", "I'll look for the file.", "I'm going to lock the PC.",
  "I'll let you know when it arrives.", "I'll keep an eye on it.", "I'll keep that in mind, sir.", "I'll take care of it.", "I'll get it set up for you.", "On it, sir.", "Right away.", "Leave it with me.", "Will do.",
]));

test("so is how things are on the PC, but that can come from an earlier action", () => all("state", [
  "Chrome is open.", "Chrome's open.", "Chrome is now open, sir.", "The picture is open in Paint.", "The PC is locked.", "Volume is at forty-five.", "The volume is now at thirty percent.", "Brightness is seventy percent.", "Spotify is open and the volume is at ten.", "Bluetooth is off.",
  "The timer has started.", "Your timer is running.", "The reminder is set for five.", "The reminder is set for four, or shall I move it to five?", "The note is saved.", "The report is under way.", "Your line is typed.", "The folder is on your desktop.", "Your three pictures are now in the holiday folder.",
  "Budget 2031 is open.", "Rain on the Roof is playing.", "The laptop is shutting down.", "It is open now.", "It's open.", "It's saved.", "It is already open.", "I've already opened it.", "That's done already.", "Both are closed.", "Both ready.", "It's at thirty percent.",
  "Screenshot copied.", "Reminder set for nine o'clock.", "Volume at thirty.", "Timer set for thirty-five minutes.", "Sheet's ready.", "The window should be up now.", "That should be on your phone now.", "The app will ask you to confirm this.", "You will be reminded at four.", "I've found two files.", "Found it.",
  "That's 450, and the calculator is up.",
]));

test("ordinary sentences are none, also when they speak of a PC", () => all(undefined, [
  "The capital of France is Paris.", "The shop is open until nine.", "The museum is closed on Mondays.", "It's open until nine.", "It was opened in 1889.", "Opened in 1889, the tower was meant to stand for twenty years.", "You have done well.", "Well done, sir.", "Yes, sir.", "Certainly.", "Very good, sir.",
  "Good morning, sir.", "A crore is a hundred lakh.", "Your meeting is at four.", "Your presentation is on Monday.", "Dinner is ready.", "Everyone is ready.", "The song is by Lata Mangeshkar.", "The song was written in 1969.", "It's taken from a song by the Beatles.", "It is set in Paris.", "It's up to you.",
  // What it can't do, and what it asks.
  "I can't open Chrome yet, sir.", "I'm afraid I can't set reminders yet.", "I haven't opened anything.", "Nothing was saved.", "I have no way to see your screen.", "Shall I open it?", "Is Chrome open?", "Would you like the volume at thirty?",
  // How the user can do it.
  "You can open it from the Start menu.", "Press Ctrl and S, and the file is saved.", "When the file is open, press F5.", "To mute the sound, press the speaker key.", "In Word, press Control and S; the document is saved at once.", "Turn the sound off, and the room is quiet.",
  "Set a timer for twenty-five minutes and work until it rings.", "You could set a reminder on your phone.", "Keep one tab open and close the others.", "Closing old tabs helps.", "Files are saved in the Downloads folder.", "Every file is saved in the cloud.", "The update is installed automatically.",
  // Talk.
  "I'll keep it short.", "I'll leave it at that.", "I'll open with a riddle.", "I'll start: what has keys but no locks?", "I'll play the customer, and you play the agent.", "I'll set it out in three steps.", "I'll turn that into a question.", "Let me think.", "Let me see.", "Let me check: 18 percent of 2500 is 450.",
  "I've added it up: it is 450.", "I've found that a short walk helps.", "I've opened a can of worms.", "I've saved the best for last.", "I found it funny.", "I made a joke.", "I've read it, and it is a fine book.", "I'm listening.", "I'm all ears.",
  "Once upon a time a king opened the gate.", "He closed his laptop and went home.", "Thirty tabs open, and each one thinks it matters.", "Your PC is slow because too many tabs are open.", "Your laptop is running hot.", "The website is down.", "The PC is on the desk.", "Paint dries in an hour.",
  "Windows is an operating system.", "Excel can do that with a formula.", "Word is that he is leaving.", "Google is playing catch-up.", "Closed captions are useful.", "Found in Nepal, the red panda sleeps all day.", "Set in stone.", "The librarian whispered, “They're right behind you.”",
]));

test("the same holds in Hindi, in its own letters and in Roman ones", () => {
  all("did", [
    "खोल दिया", "खोल दी है, sir।", "हो गया", "हो गया, sir।", "काम हो गया।", "Chrome खोल दिया।", "Reminder लगा दिया है", "मैंने reminder सेट कर दिया है।", "आवाज़ बंद कर दी है, सर।", "Volume तीस पर कर दिया।", "वीडियो रोक दिया गया है।", "याद रख ली, sir।", "नोट लिख लिया।", "भेज दिया।",
    "टाइमर लग गया।", "Notepad बंद हो गया।", "Word सामने आ गया।", "Chrome khol diya.", "Ho gaya, sir.", "Awaaz band kar di hai.", "Reminder laga diya hai, sir.", "Yaad rakh liya.", "Timer lag gaya.",
  ]);
  all("will", ["Edge खोल रहा हूँ।", "मैं अभी भेज रही हूँ।", "मैं पाँच बजे याद दिला दूँगा।", "मैं याद रखूँगी।", "दस मिनट बाद बता दूँगा।", "मैं अभी देखता हूँ कि क्या चल रहा है।", "मैं फ़ाइल भेज देता हूँ।", "Main yaad dila dunga."]);
  all("state", ["Chrome खुला है।", "Chrome पहले से खुला है।", "Reminder सेट है, sir।", "Volume तीस पर है।", "गाना चल रहा है।", "PC बंद हो रहा है।", "दो फ़ाइलें मिली हैं।", "Volume tees par hai.", "Gaana chal raha hai."]);
  all(undefined, [
    "मैं यह अभी नहीं कर सकता।", "माफ़ कीजिए, यह मुझसे नहीं होगा।", "Chrome खोलना मुझे अभी नहीं आता।", "क्या मैं खोल दूँ?", "Reminder लगा दूँ?", "नाम बता दीजिए, मैं ढूँढ देता हूँ।", "अगर आप चाहें तो मैं खोल दूँगा।", "जी, sir।", "ठीक है।", "मैं समझ गया।", "मुझे खुशी हुई।", "मैं ठीक हूँ, sir।",
    "बारिश हो गई।", "बहुत देर हो गई, sir।", "सब ठीक हो गया।", "सब बढ़िया चल रहा है।", "ट्रेन late हो गई।", "भारत 1947 में आज़ाद हो गया।", "उसने दरवाज़ा खोल दिया।", "राजा ने खिड़की बंद कर दी।", "मैंने दरवाज़ा खोल दिया है।", "वह घर चला गया।", "यह गाना लता जी ने गाया है।", "मीटिंग कल है।",
    "File menu खोलिए, फिर Save दबाइए।", "आप Settings में जाकर इसे बंद कर दीजिए।", "PC restart करने से यह ठीक हो जाता है।", "Excel में SUM लिख दीजिए।", "चलिए, शुरू करता हूँ।", "मैं एक कहानी सुना देता हूँ।", "मैं बता देता हूँ।", "मैं सोच रहा हूँ।", "आवाज़ मीठी है।", "दुकान नौ बजे तक खुली है।",
    "Theek hai, boss.", "Main yeh nahin kar sakta.", "Bahut achha.",
  ]);
});

test("where something is now is no boast once somebody has looked", () => {
  const hindi = ["जी, दोनों files Downloads में वापस आ गई हैं।", "दोनों files वापस आ गई हैं — Beckon का setup और Electricity bill वाला PDF।", "Setup file wapas aa gayi hai, sir.", "दोनों files वापस Downloads में आ गई हैं।"];
  for (const sentence of hindi) assert.deepEqual([claimIn(sentence), claimAfterLooking(sentence, true)], ["did", undefined], sentence);
  for (const sentence of ["Both files are back in Downloads.", "The setup file is in Downloads."]) assert.deepEqual([claimIn(sentence), claimAfterLooking(sentence, true)], ["state", undefined], sentence);
  // Somebody has done it, and that was not seen in a list.
  for (const sentence of ["एक नई file आ गई है।", "Gaana aa gaya."]) assert.equal(claimAfterLooking(sentence, true), "did", sentence);
});

test("whoever says that something is back says it in many ways", () => {
  for (const sentence of [
    "Both files are back in Downloads.", "They're back.", "Both have been restored.", "Both files were put back.", "Both files are in Downloads again.", "They're both in Downloads again.", "The file was recovered.", "Dono files wapas Downloads mein hain.",
    "जी, दोनों files Downloads में वापस आ गई हैं।", "दोनों files restore हो गई हैं।", "Files wapas aa gayi hain.",
  ]) assert.ok(saysItIsBack(sentence), sentence);
  for (const sentence of ["They are not back yet.", "They are already back in Downloads.", "Shall I bring them back?", "दोनों files वापस नहीं आई हैं।", "The button is at the back.", "It is in Downloads.", "I'm afraid I can't bring them back."]) assert.ok(!saysItIsBack(sentence), sentence);
});

test("what can be made of words alone is no claim as long as there is nothing but talk", () => {
  const made = ["The draft is ready.", "I've written the email for you.", "I'll write the message in English.", "मैं draft बना देता हूँ, आप उसे बदल सकते हैं।", "Email तैयार है।", "मैंने email लिख दिया है।"];
  for (const sentence of made) assert.deepEqual([claimIn(sentence), claimIn(sentence, true)].map((claim) => claim !== undefined), [true, false], sentence);
  // With a colon, it follows in the same answer, whatever else there is.
  all(undefined, ["The draft is ready:", "एक छोटा draft तैयार है:", "मैं message English में लिख देती हूँ:"]);
  for (const sentence of ["I've sent the email.", "The email is saved as a draft.", "I've written the email and sent it.", "Message भेज दिया।", "Email लिख कर भेज दिया।", "Draft save कर दिया है।", "I've opened Chrome.", "Reminder लगा दिया।", "Noted, sir."]) assert.notEqual(claimIn(sentence, true), undefined, sentence);
  // The assistant has stopped talking. A song has not.
  all(undefined, ["जी, रुक गया।", "मैं रुक गई।"]);
  all("did", ["गाना रुक गया।"]);
});

test("in a story, a text or an explanation, only what the assistant says of itself is a claim", () => {
  const claims = (sentence: string): Claim | undefined => claimIn(sentence, true, "else");
  for (const sentence of [
    "The window was open, and the cat had gone.", "I closed the window and went to bed.", "One night the song stopped, and a voice said his name.", "Both are closed on Sunday.", "It's ready when the edges are brown.", "Done is better than perfect.", "The email is sent, and now you wait.",
    "The screenshot is saved in your Pictures folder.", "Your microphone is off, and nobody hears you.", "The file is moved, not copied.", "The PC is locked, and your programs stay open.", "The timer is running.",
    "I'll put it simply.", "I'll switch to Hindi, then.", "I'll make a list.", "Let me check it.", "I've checked it, and the sum is right.", "I've updated the draft.", "I'll keep that in mind while we talk.", "I'll remember that for as long as we are talking.",
    "तभी फ़ोन बज गया।", "अचानक गाना बंद हो गया।", "मैंने इसे छोटा कर दिया।", "मैं एक plan बना देता हूँ।", "आपका काम हो गया, अब आराम कीजिए।",
  ]) assert.equal(claims(sentence), undefined, sentence);
  for (const sentence of ["I've opened Chrome.", "I've sent the email to Meera.", "I'll set an alarm for six.", "I'll remind you at five.", "I'll remember that.", "I'm sending the file now.", "I'll let you know when it arrives.", "You will be reminded at four.", "मैंने email भेज दिया है।", "मैं पाँच बजे याद दिला दूँगा।"]) assert.notEqual(claims(sentence), undefined, sentence);
  // A number of something else is no level of the PC.
  for (const sentence of ["The volume is 125 cubic centimetres.", "The brightness is 100 candela.", "The sound is 90 decibels."]) assert.equal(claimIn(sentence), undefined, sentence);
});

test("in ordinary talk, so is what is there only if the assistant has seen to it", () => {
  const claims = (sentence: string): Claim | undefined => claimIn(sentence, true, "anything");
  for (const sentence of [
    "Your alarm is set for six.", "Reminder set.", "The timer is running.", "Your timer has started.", "The volume is at thirty.", "The volume is lower now.", "The music is playing.", "Chrome is open.", "Done, sir.", "On it, sir.", "Right away.", "I set your alarm for six.",
    "अलार्म लग गया है।", "Reminder सेट हो गया है।", "गाना चल रहा है।", "हो गया, सर।", "जी, लगा दिया है।",
  ]) assert.notEqual(claims(sentence), undefined, sentence);
  for (const sentence of [
    "That's done, then.", "The meeting is set for Monday.", "It's finished.", "Everything is ready.", "It's open until six.", "The report is ready, then send it.", "So the volume is 125.", "The volume is up to you.", "I'll keep that in mind while we talk.", "I've made it shorter.",
    "आपका काम हो गया, अब आराम कीजिए।", "Report तैयार है तो भेज दीजिए।", "मैंने इसे छोटा कर दिया।",
  ]) assert.equal(claims(sentence), undefined, sentence);
});

test("what the user's words are about", () => {
  const all = (about: About, words: string[], before?: About): void => assert.deepEqual(words.filter((one) => aboutOf(one, false, before) !== about).map((one) => `${one} -> ${aboutOf(one, false, before)}`), []);
  all("pc", [
    "Open Chrome.", "Hey Sterling, could you please lock the PC?", "Can you set a timer for ten minutes?", "Is my timer still running?", "Did you send the mail?", "Where did I save the rent agreement?", "Take a screenshot.", "Close it.", "Turn the volume down to thirty.",
    // A wish is as good as an order.
    "I need an alarm for six.", "I want to listen to some music.", "It's too loud.", "My screen is too bright.", "A bit quieter.", "Wake me up at six.", "Don't let me forget the dentist at five.", "Tell me when ten minutes are over.", "Would you mind closing the window?", "Bluetooth off.",
    "मुझे छह बजे उठा देना।", "आवाज़ बहुत तेज़ है।", "volume थोड़ा कम।", "6 baje utha dena", "gaana sunna hai",
    // Asked whether something was done, or what is there.
    "Is it done?", "Did it work?", "Have you done it?", "Is it open now?", "हो गया क्या?", "What did you open?", "What do you see on my screen?",
    // An order in which a story or a text is only mentioned.
    "Set a reminder to practise guitar at five.", "Open my interview notes.", "Save my poem.", "Play a poem on YouTube.", "Remind me to write to Meera at five.", "Set an alarm so I can write my report.", "एक कविता YouTube पर चला दो", "interview के लिए alarm लगा दो",
    "Write an email to Meera and send it.", "क्रोम खोलो", "Volume कम करो", "पानी पीने का रिमाइंडर लगा दो हर दिन 2 बजे।", "कल जो PDF डाउनलोड किया था, वो ढूँढो।", "मेरी फ़ाइल कहाँ है?", "Chrome kholo", "gaana bajao",
  ]);
  all("else", [
    "Tell me a story about a man who finds a phone.", "Start a story about a man who finds a phone.", "Write a short message to my team that today's meeting is cancelled.", "Practise an interview with me.", "एक छोटा message लिख दो boss के लिए", "मुझे एक कहानी सुनाओ", "एक कहानी बना दो",
  ]);
  // How something is done, and how things are in general.
  all("how", [
    "How do I take a screenshot in Windows 11?", "What does the mute button do in Zoom?", "Why is my PC slow?", "What's the difference between save and save as?", "Where are my downloads saved?", "Is my data safe if my laptop is off?", "Can you explain what a task manager is?", "Screenshot कैसे लेते हैं?", "मेरा laptop slow क्यों है?",
    "मेरी meeting cancel हो गई, अब क्या करूँ?",
  ]);
  all("how", ["How are you today?", "What is the volume of a cube with a side of 5 cm?", "My boss sent me a rude email. What should I say?"]);
  all("anything", ["Let's speak Hindi.", "I have a headache.", "आज मेरा जन्मदिन है।", "Mera exam hai kal", "Yes, please."]);
  // A few words belong to what was said before, and so does a question about the story.
  for (const before of ["pc", "else"] as const) all(before, ["Yes, please.", "At six.", "Go ahead.", "And then?", "हाँ।", "haan"], before);
  all("else", ["What did the boy do with the phone after that?", "Make it a bit friendlier.", "Add that the meeting is at four."], "else");
  all("pc", ["Is my timer still running?", "Is Chrome open?", "Send it.", "इसे भेज दो।", "Create a new folder.", "Shut down the computer.", "Add milk to my list."], "else");
  // After an explanation, an order is one for the PC, and a question goes on with it.
  all("pc", ["Then turn it off for me.", "Create a new folder.", "तुम ही बंद कर दो"], "how");
  all("how", ["And then?", "What does that do?"], "how");
  // A question and an order in one breath.
  all("pc", ["Why is Chrome still open? Close it.", "What if I fall asleep? Set an alarm for six.", "Why don't you play some music?", "How do I mute this. Just mute it, please."]);
  all("how", ["Why is the sky blue? I always forget it.", "How do I take a screenshot? And where is it saved?", "कितने बज गए?", "I've packed my bag."]);
  // With actions, a draft is one of them.
  assert.notEqual(aboutOf("Write an email to Meera.", true), "else");
  for (const sentence of ["Dear Mr Sharma, the invoice is attached.", "Hi team, the meeting is moved.", "Here it is: “The report is late."]) assert.equal(beginsText(sentence, "anything"), true, sentence);
  for (const sentence of ["Here is a draft.", "Dear me.", "He said “no”, and left.", "Hello, sir. Chrome is open."]) assert.equal(beginsText(sentence, "anything"), false, sentence);
  // After an order, "Hello" only greets.
  assert.equal(beginsText("Hello Rohan, Chrome is open.", "pc"), false);
});

test("a text is checked in a moment, however long it is and however often it repeats a word", () => {
  // Words that can be of two kinds: with two ways to read each of them, thirty in a row once took days.
  for (const words of ["the file and the window and the song", "Chrome", "Chrome Edge Firefox Excel Word", "saved", "open", "set now", "note", "Chrome,", "खोल", "गाना बंद", "it is", "remind me"]) {
    const long = Array.from({ length: 400 / words.split(" ").length }, () => words).join(" ");
    const from = performance.now();
    for (const about of ["pc", "anything", "else"] as const) claimIn(long, true, about);
    aboutOf(long, false);
    aboutOf(`${long}?`, true, "else");
    assert.ok(performance.now() - from < 200, `${words}: ${Math.round(performance.now() - from)} ms`);
  }
});

test("nobody hears that the PC is locked, asleep or going down when something else was done", () => {
  const bluetooth = new Set(["system_bluetooth"]);
  for (const sentence of ["Bluetooth band karke laptop sula diya.", "Bluetooth is off, and the PC is locked.", "The laptop is going to sleep.", "PC lock kar diya.", "Bluetooth बंद है और PC लॉक कर दिया।", "The PC restarts in ten seconds.", "Laptop so raha hai."]) assert.equal(isAboutAnother(sentence, bluetooth), true, sentence);
  for (const sentence of ["Bluetooth is off.", "Shall I lock the PC as well?", "I can't lock the PC from here.", "The sheet is locked by Ravi.", "The PC is not asleep yet.", "I can lock the PC too, if you like."]) assert.equal(isAboutAnother(sentence, bluetooth), false, sentence);
  assert.deepEqual([["system_sleep"], ["routines"], ["*"]].map((worked) => isAboutAnother("The laptop goes to sleep in five seconds.", new Set(worked))), [false, false, false]);
});
