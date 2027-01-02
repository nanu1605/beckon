# Beckon spec review

**What was read:** `BECKON_SPEC.md` version 1.1 (all 2,362 lines) and everything in the handoff zip: 11 screens, 11 design source files, the logo pack and the README. The spec inside the zip is identical to the separate copy.

**How this list was made:** four readers looked for conflicts, two researchers checked outside facts, and reviewers then tried to disprove every finding. Of 133 findings, 3 were disproved and 43 were repeats. The rest are below, with the smallest ones left out.

Numbers in brackets are sections of the spec. Nothing has been built yet.

---

## 1. Needed to start the voice test (Phase 0)

| Needed from you | Note |
|---|---|
| GitHub account | For the private `beckon` repository. |
| Access to the Mumbai server | The spec asks for this only in Phase 1 (20), but the voice test relays sound through that server (6.2). I would first only look at what is running there and report back (12.12). No web address is needed for the test. |
| ~~Alibaba Cloud account~~ | Not needed any more. Alibaba refuses Indian accounts, so the Qwen voice is tested through OpenRouter ([decision 0003](decisions/0003-qwen-through-openrouter.md)). |
| OpenRouter account | With a spending cap. It now carries two of the three candidates. |
| Google AI Studio account | With billing switched on. The free level allows only about 20 requests a day. |
| About an hour | To record the roughly 100 test commands, with 20 of them repeated over background noise. |

Keys should go into a secure form when I ask for them, never into the chat.

---

## 2. Your decisions

### Before or at Gate 0

**Decided on 26 December 2026.** What the owner chose is in [decision 0004](decisions/0004-gate-0-the-voice.md). The last open point, a cheaper model for hard tasks (2), was settled on 1 January 2027 in [decision 0018](decisions/0018-longer-tasks-in-the-plans.md).

**1. The one-second reply target cannot be met hands-free (6.5, 8.3, 8.8).**
The app waits for 600 ms of silence before it decides you have finished. Qwen then needs about 0.7 to 1.0 seconds to start speaking, by published figures. That makes about 1.4 to 1.7 seconds from your last word. The spec also does not say which moment the clock starts from.
*Suggestion:* start the clock at your last word. Keep 1.0 second for push-to-talk, set 1.5 seconds for hands-free, and use the test to find the shortest silence wait that does not cut you off.
*After the last measurements:* the backup chain now says a ready-made word or two after about 1 second, also with the distance from Mumbai. So 1.0 second can stay for the first sound. The action and the answer itself come later and need targets of their own. I suggest 2 seconds for the action and 4 seconds for the answer.

**2. Premium costs more than your profit rule allows (3.2, 6.6, 9.4, 22).**
Google's price for Gemini 3.8 Flash doubles on 1 January 2027. At today's rate of about ₹93 to the dollar, a hard task then costs about ₹22 to ₹32, which is above the spec's own ₹20 cap. Thirty a month cost ₹650 to ₹970, and Premium's whole budget is about ₹670.
Even at the spec's old prices, the cheapest case came to ₹708 against ₹673.
*Suggestion:* test a cheaper model for hard tasks, or plan on 6 to 10 hard tasks a month at most. Decide with measured costs.

**3. Short commands may cost much more than the spec assumes (6.5, 22).**
Alibaba charges for the whole conversation again on every reply. That very likely includes the instructions and the list of about 40 tools, and one command needs two replies. My estimate is ₹1.4 to ₹2.9 per voice minute for short commands, against the spec's ₹0.14 to ₹0.72. If that is right, Standard's budget covers only about 3 to 5 minutes a day of them, not 20.
This is an estimate, not a measurement, and Alibaba's pages do not state the charge for tools outright. The voice test has to run with the full instructions and all the tools loaded, or it will miss this cost.
*Decision at Gate 0:* lower limits, a different way of counting short commands, or fewer tools loaded at a time.

**4. Gemini Live is not a realistic replacement for Qwen (6.7, 22).**
At the spec's own estimates it costs ₹465 to ₹2,190 a month at 10 minutes a day, against Standard's budget of about ₹220. The backup chain is the affordable replacement, but it is slower: OpenRouter's own test of a similar chain took a median of 1.9 seconds before any silence wait.
*Suggestion:* treat the backup chain as the replacement and give it its own, slower target.

**5. Typed chat can use up Standard's budget, and the monthly ceiling does not stop it (6.6, 8.9, 12.7).**
300 messages a day could cost roughly ₹100 to ₹400 a month. The cap is left to Gate 6, but the profit sum at Gate 0 needs it.
*Suggestion:* set the cap at Gate 0, at around 50 a day, and count typed chat inside the ceiling.
*After the last measurements:* with one live answer a day, only 15 fit into Standard. Premium can have 50.

**6. The free trial has only one limit (3.2, 12.7).**
It has 10 voice minutes a day, but no number for complex tasks and no cost cap.
*Suggestion:* 10 minutes, 2 complex tasks and 50 typed messages a day, no hard tasks, and about ₹75 for the whole trial.
*After the last measurements:* the daily limits of Standard. That is 10 minutes, 1 complex task, 15 typed messages and 1 live answer, and at most about ₹45 for the whole trial.

**19. If the backup chain becomes the main voice, nothing takes over from it (3.3, 8.7).**
The spec switches to the backup chain when the main voice fails. After the first measurements the backup chain is the suggestion for the main voice itself. It goes through OpenRouter, and so do typed chat and the planners, so one fault there would stop everything.
*Suggestion:* prepare the same three steps at a second supplier, for example straight at one of the companies that now run them behind OpenRouter. If that fails too, typed chat comes last, as the spec has it. George and Isabella, Beckon's voices since then ([decision 0010](decisions/0010-the-voices.md)), are offered by several companies, so the voice can stay the same.

**20. Mumbai is far away from the backup chain's models (3.4, 4.2, 6.7, 7.7, 12.1).**
Your server in Mumbai is close to your customers and to Qwen's voice in Singapore. But as far as I can tell, the services behind the backup chain are in the USA, and every answer takes three or four requests to them, one after the other. On your server its first word came 3.0 seconds after the last word, instead of about 2 close to the services. That is too slow for you.
*What has changed:* C now plays a ready-made word or two as soon as it knows what was said, such as "Yes, sir." The spec wants such a line for slower actions anyway (7.7), and it costs nothing. The first sound now comes after about 1 second, also with the distance from Mumbai.
*Suggestion:* leave it at that, and run no second server. A small one in the USA would make the answer itself about half a second quicker. It costs very roughly ₹500 to ₹1,000 a month and changes the spec, which wants one server program that is not split (12.1). It can still be added later without a change in the apps. A direct connection from the app (4.2) would not help, because the customer's PC is in India too.

### Before Phase 1

**7. The Talk shortcut is already taken on many developers' PCs (3.5, 7.9).**
Ctrl + Alt + Space opens the Claude desktop app from anywhere. JetBrains editors and Visual Studio use it too. Windows gives a shortcut to whichever app claims it first. Ctrl + Alt + M, planned for Mute, adds a comment in Word and Google Docs and is Extract Method in JetBrains editors.
*Suggestion:* choose a different default for both. I will bring you a short list of free ones.
**Decided on 26 December 2026:** Alt + Shift + Space for Talk, Ctrl + Alt + Shift + M for Mute and Ctrl + Alt + Shift + Backspace for Stop everything. Everybody can change them ([decision 0007](decisions/0007-shortcuts-and-small-windows.md)).

**8. The frosted glass will not work on the quick bar, the orb or the cards as designed (13.1, 13.3, 15.1).**
The Windows glass effect turns solid whenever a window is not the active one, and these windows are never active. It also fills a whole rectangle with small 8 px corners, not a pill or a circle, and the blur strength cannot be set.
*Suggestion:* test this in the first days of Phase 1. The choice is custom Windows 11 code, or a nearly solid tint on the small surfaces with glass kept for the main window.
**Decided on 26 December 2026:** the nearly solid tint ([decision 0007](decisions/0007-shortcuts-and-small-windows.md)).

### Phases 2 to 4

**9. The daily greeting opens the microphone by itself (7.4, 7.7, 17.7).**
It ends with a question and the microphone then stays open for 8 seconds. The first privacy promise says the microphone is used only when the user starts a conversation.
*Suggestion:* keep the microphone closed after anything Beckon says unasked.
**Decided on 26 December 2026:** it stays closed ([decision 0009](decisions/0009-gate-1.md)).

**10. "Stop" means three different things (7.7, 7.9, 11.4, 16.2).**
The screen says "Say 'stop' at any time" during a task, but the word only silences the assistant. "Stop everything" ends the task when spoken and only pauses it when the shortcut is pressed.
*Suggestion:* all of them silence the assistant and pause the task, then offer to carry on or end it.
**Decided on 1 January 2027:** a spoken "Stop" ends the speaking and what waits on the card, and a task goes on until "Cancel the task" ([decision 0015](decisions/0015-gate-3.md)).

**11. Beckon could be made to run commands without approval (3.5, 10.1, 10.3).**
Opening a terminal and typing into it with Enter are both everyday actions with no approval. Together they break the rule that Beckon never runs commands or scripts.
*Suggestion:* refuse to type into terminals, and refuse to open a terminal or script runner with a file.
**Decided on 28 December 2026:** typing into terminals is allowed ([decision 0012](decisions/0012-gate-2.md)). A program or script file still needs an approval every time, in whatever way it is opened (10.3, action 14).

**12. There is no way to say "this file" (10.3, 11.1).**
"Read these three PDFs" is a Gate 4 example, but Beckon cannot see which files are open or selected. It can only use files it has just found or that you describe.
*Suggestion:* let it use the files selected in File Explorer. That is a new ability, so it needs your yes.
**Decided on 28 December 2026:** no. The user describes the file, or Beckon finds it first ([decision 0012](decisions/0012-gate-2.md)).

### Phase 5 and later

**13. Some text on the glass is too faint over a white window (13.3, 15.2).**
Grey, jade and apricot text reach about 3.9 to 1. The spec requires 4.5 to 1.
*Suggestion:* darken the main window's tint from 0.72 to 0.85, which makes every text colour pass, or lighten those colours. I will show you both as pictures.
*2 January 2027:* built with 0.85, and both pictures are shown to the owner at Gate 5 ([decision 0020](decisions/0020-phase-5-working-choices.md)).

**14. "Delete everything" cannot delete everything (12.7, 12.10).**
Payment records must be kept for tax, and stopping repeat trials needs a scrambled device code.
*Suggestion:* name those two exceptions in the promise, and have your lawyer and CA confirm the wording.

**15. Premium yearly cannot renew by itself (12.9, 21).**
₹19,457 is above the ₹15,000 limit for automatic payments, so the customer must approve each renewal.
*Suggestion:* sell it as a one-time payment for 12 months, with reminders. All the other plans are under the limit.

**16. An unlocked phone can get past the fingerprint check (10.4, 14.3, 17.1).**
Once "Always allow" is set, someone holding the phone can move or delete PC files with no fingerprint. Having a file read aloud never needs one.
*Suggestion:* always ask for a fingerprint before a risky action from the phone, and once per conversation before reading files.

**17. Windows first, or Windows and Android together? (1.2, 19.1)**
Section 1 launches Windows first. Section 19 launches both together, which means no sales until the Android app is finished.
*Suggestion:* decide before Phase 8.

**18. Some students may be too young for the AI services (1.3, 3.3, 9.1).**
Google allows them only in products that are not aimed at people under 18, nor likely to be used by them ([terms of 23 March 2026](https://ai.google.dev/gemini-api/terms)). Students are your second group of customers, and the stronger planner is a Google model. OpenRouter, which carries everything, also asks for users of 18 or older ([its terms](https://openrouter.ai/terms), 2).
*Suggestion:* sell Beckon to people of 18 or older, and say so at sign-up and in the terms. The other way is hard: no Google models, and a written yes from OpenRouter.
**Decided on 26 December 2026:** only 18 and older ([decision 0005](decisions/0005-only-adults.md)).

---

## 3. What I will do unless you object

These have an obvious safe answer, so I would use it and mention it at the gate.

| Phase | Point | What I will do |
|---|---|---|
| 0 | Test commands need made-up answers to work with | Give each test its own prepared reply, and aim for zero false actions |
| 0 | No web search service is named or costed (9.6) | Use OpenRouter's search with the same key and add its price to the sums. Qwen cannot use its own search and the PC tools together |
| 0 | Sample weather replies leave out the source the rules require (7.6, A.3) | Correct the examples |
| 0 | The draft instructions miss two rules for handing work to the planner, and forbid opening programs although the action list allows it with approval (9.2, 10.3, Appendix A) | Bring the instructions into line with the action list |
| 1 | Backups are kept 8 weeks, but deletion is promised within 30 days (12.10, 12.12) | Keep 14 daily and 4 weekly copies |
| 1 | The quick bar must not take focus, yet you should be able to just type in it (7.9, 13.1) | Tapping the shortcut gives it focus, and closing it hands focus back. The wake word never takes focus |
| 1 | "Only ports 80, 443 and SSH open" could cut off your other services (12.12) | Beckon opens only 80 and 443. Ports already in use stay as they are |
| 1 | Some messages between phone and PC are missing (Appendix C) | Add a "PC is locked" state now. Undo, open report and the result of a quick control come with the phone in Phase 8, when it is clear what they have to carry |
| 2 | A typed message is sent to two different models in two places (8.4, 8.9) | Send it to the low-cost model and answer on screen |
| 2 | Conversation summaries and task plans have no deletion date (12.10) | Delete them after 30 days, like the text |
| 2 | The server's daily spending cap stops only voice (12.12) | Make it cover all AI spending |
| 2 | Typed chat is the last resort but shares a supplier with the backup voice (8.7) | Give it a second supplier |
| 2 | The small orb looks the same idle and listening (15.6) | Add a listening look and a muted look |
| 2 | Nothing says what happens while Windows is locked | Microphone and wake word go off |
| 2 | Pasted text would count as your own order (17.2) | Mark pasted text as outside text |
| 3 | The file-creating actions are in both Phase 3 and Phase 4 (19.1) | Build them in Phase 3 |
| 3 | A hidden instruction in a file could send its contents out inside a web address (10.4, 17.2) | After reading outside text, open only addresses you gave or that came from a search. Ask about any other |
| 3 | A hidden instruction could save a false memory or routine | Show the exact words and ask first |
| 3 | One stray click on "Always allow" is permanent, while allowing once needs a hold (10.4) | Use the same hold for both |
| 3 | "Always allow" has no effect after a file or page has been read (10.4) | Hide it then, with one line explaining why |
| 3 | Nothing says how long Beckon remembers that it has read outside text (10.4) | The mark stays with the conversation, its summary and any task started from it |
| 3 | A picture of your screen would stay in the live voice conversation (9.6) | Use a separate model for pictures, so it really is used once |
| 3 | The small card and phone card leave out what "Always allow" covers (10.4, 16.5, 16.8) | Add that line and a link to the full list of files |
| 3 | A scheduled routine could take or send screenshots (10.4) | Bar screen, clipboard, file-reading, file-sending and typing actions from schedules |
| 3 | "Lock the PC in ten minutes" has no delay to use (11.1) | Run it as a one-time routine with a Cancel |
| 3 | A long PDF read aloud floods the voice conversation (8.4) | Let the low-cost model read it and pass on a short extract |
| 3 | Gmail and Outlook on the web cannot be handed an attachment (10.3) | Open the draft, show the file, and say it must be dragged in |
| 3 | The PC reports which app you are using, and the promises do not mention it (17.7) | Send it only when a conversation starts on the PC, never to the phone |
| 3 | The hidden-instruction tests first run in Phase 9 (18.9) | Start them in Phase 3 and repeat them before every model change |
| 3 | Brightness and Bluetooth cannot be tested in a virtual machine (18.4) | You will need one Windows 11 and one Windows 10 laptop |
| 4 | Nothing says what a task does when you refuse a step | Skip that step and anything depending on it. If you do not answer in time, pause |
| 4 | The pictures ask for approval before the step is due (16.2) | Ask when the step is due |
| 4 | "Hard" means more than 8 steps, but plans are limited to 8 (9.3, Appendix D) | Judge it after the plan is written and allow longer plans |
| 4 | Tasks may move or delete files you did not mention (11.3) | Always show the approval card for those |
| 4 | A task can ask a question, but nothing carries your answer back | Add a "waiting for your answer" state |
| 4 | A web page could steer the server's page reader into the server's own network (11.3) | Open only public addresses, and run the reader in its own container |
| 4 | With the PC off, a research report has nowhere to be saved (10.3) | Offer an answer now, or a report saved when the PC is back, and say which |
| 5 | "No setting can hide the orb", but one does (13.2, 17.8) | Keep the setting and correct the promise. *Phase 5:* the setting is there. "Only while active" shows the orb as soon as something happens, and for ten seconds after it |
| 5 | The frosted glass of the main window did not show on your PC: plain white lay behind the green tint, although a dark window stood behind it. And over white, the tint of the design leaves small text with a contrast of 3.8, while the specification asks for 4.5 (13.3, 15.2) | The window is solid until then. In Phase 5, find the reason on your PC. Two are likely: Windows wants its frame to reach into the whole window, or it had taken the glass away because another window was active. A tint of at least 77% is dark enough. *Phase 5:* the most likely reason is removed, the app looks by itself whether the glass is there, and it stays solid if not ([decision 0020](decisions/0020-phase-5-working-choices.md)). Only the owner's PC can show whether it works |
| 5 | The main window does not fit a full-HD laptop screen at 150% scaling (13.1) | Open it to fit, with a compact layout. *Phase 5:* done, down to 640 by 480 |
| 5 | Activity can be cleared only by deleting the account or waiting 30 days (17.7) | Add a "Clear activity" button. *Phase 5:* done |
| 6 | Staging and the live system share one server and one allowance (12.12) | Keep staging small, and ask you for one more web address |
| 6 | The live address `api.beckon.jainavinfotech.in` has two levels below the domain, and your server lets in only what comes through Cloudflare, whose free certificate covers one level (3.1, 12.12) | Measure in Phase 2 how much time the way through Cloudflare costs. If it is little, call it `beckon-api.jainavinfotech.in`. If it is much, let everybody in on port 443, or give Beckon a server of its own. *28 December 2026:* it is much, about 0.35 seconds there and back on the owner's PC ([decision 0012](decisions/0012-gate-2.md)). The server now notes whether that is Cloudflare's detour |
| 6 | Deleting the account from the phone needs no fingerprint | Ask for a fingerprint or a fresh sign-in |
| 7 | The wake word test needs 10 different people (18.8) | Please line them up early. They can also be beta testers |
| 8 | A hacked server could slip into phone pairing or change an approval question (12.3, 12.8) | Put a secret in the QR code that the server never sees, and use it to prove each question is genuine |
| 8 | The spec never states that an unpaired phone is refused (12.3) | Refuse every request until the phone is paired |
| 8 | Windows can hide the "screenshot sent" notice (17.8) | Beckon draws its own notice for 5 seconds |
| 8 | The My PC card lists a processor meter the picture does not have (14.2) | Follow the picture |

---

## 4. Outside facts

Rows marked **official** were read on the provider's own page on 25 December 2026. The others come from search extracts and other published sources, checked twice.

| The spec says | What was found |
|---|---|
| Qwen3.8 Omni Flash Realtime, Singapore | **Official.** It exists there, and the audio prices match ($0.93 in, $1.87 out per million). The text of each spoken reply is charged as well, and so is the whole conversation again on every reply. The first million tokens are free for 90 days. One voice is described as British, a woman; no British man, so Sterling may need a neutral one. ([Alibaba](https://www.alibabacloud.com/help/en/model-studio/qwen3-8-omni-flash-realtime), [technical report](https://arxiv.org/pdf/2609.25611)) |
| Qwen can trim an interrupted reply to what was heard (8.5) | **Official.** Cancelling works. There is no way to trim: the model will believe it said the whole reply. |
| Qwen can look at a picture in the live session (9.6) | **Official.** Only as a JPEG of at most 1080p and about 190 KB, which is small for reading a full screen of text. A separate picture model is the better choice. |
| Gemini Live 1 | **Official.** It exists, and the prices match. Repeated history is now discounted by 95%, so long talks may cost less than the spec's estimate, but new speech alone is still above Standard's budget. ([Google changelog](https://ai.google.dev/gemini-api/docs/changelog)) |
| DeepSeek V4.1 Flash, about ₹1 a task | **Official.** It exists, but on 25 December OpenRouter charges $0.13 and $0.59, not $0.05 and $0.48, and the price changes often. A task may cost two to three times the spec's figure. ([OpenRouter](https://openrouter.ai/deepseek/deepseek-v4.1-flash)) |
| Gemini 3.8 Flash at $0.75 and $3.75 | **Official.** Right until 31 December 2026, then $1.50 and $7.50. ([Google](https://ai.google.dev/gemini-api/docs/pricing)) |
| ₹86 to the dollar | About ₹93 on 24 December 2026. ([daily rate data](https://www.npmjs.com/package/@fawazahmed0/currency-api)) |
| Razorpay fee 2% plus GST | **Official.** Correct, but card subscriptions add 0.9%. ([Razorpay pricing](https://razorpay.com/pricing.md)) |
| Limits on automatic payments | **Official.** ₹15,000 a charge without the customer's approval. ([RBI](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13374)) |
| Ctrl + Alt + Space, Ctrl + Alt + M | Both are in use. ([Microsoft's list for Claude](https://github.com/microsoft/PowerToys/blob/main/src/modules/ShortcutGuide/ShortcutGuide.Ui/Assets/ShortcutGuide/Manifests/Anthropic.Claude.en-US.yml), [JetBrains keymap](https://github.com/JetBrains/intellij-community/blob/master/platform/platform-resources/src/keymaps/$default.xml)) |
| Windows glass on every surface | It turns solid when a window is not active. ([Microsoft](https://github.com/MicrosoftDocs/windows-dev-docs/blob/docs/hub/apps/design/style/acrylic.md)) |
| Windows 10 22H2 | Tauri and WebView2 still support it. Microsoft ended normal support in October 2025. Home PCs that enrol get security updates until October 2027. ([Microsoft](https://www.microsoft.com/en-GB/windows/extended-security-updates)) |
| Installer without an administrator prompt | Possible with Tauri's standard per-user setting. |

---

## 5. Checked and fine

- All prices, GST amounts, yearly totals and the reference budgets in 6.6.
- The 36 actions are all there, and every section reference points to a real section.
- Every logo file named in 15.5 is in the pack, and the iPhone icon has no transparency.
- The orb formulas in Appendix F match the design source.
- The sizes and positions of the quick bar, floating orb, small card and main window match the pictures.
