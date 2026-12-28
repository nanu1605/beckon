# 0013: Working choices for the actions on the PC

**Date:** 28 December 2026
**Decided by:** Claude Code, as defaults the owner is told about at Gate 3 and can change

The specification leaves these open, or two parts of it disagree. Where a choice departs from the specification, it says so. Numbers in brackets are its sections. The owner's own decisions at the start of this phase are in [0012](0012-gate-2.md).

## What needs an approval (10.4)

| Choice | Why |
|---|---|
| A program or a script needs the held button also when it is opened with an app: "open setup.exe with Notepad" | Otherwise the rule for `files.open` could be walked around |
| A shortcut counts as what it leads to. One to a program needs the held button, one to a document does not | 10.3 asks for it |
| A document with macros needs the button if it comes from the internet. One of your own opens at once | Windows marks what comes from the internet. In all others, Excel and Word ask by themselves before a macro runs |
| While a card waits, everything else goes on. One card is shown after another | A question that nobody answers must not hold up the volume |
| The assistant says at once that an approval is needed, and later tells what came of it. If you press Cancel, it says so in a few words. If nobody answers for two minutes, it says nothing | 10.4 says that no answer is a no. By then, nobody is waiting for a reply |
| What takes longer than 14 seconds goes on in the background, and the assistant tells how it ended. Meanwhile, you can ask for anything else | A copy to a USB stick can take minutes. Nobody wants to wait in silence |
| If a file was changed or replaced while the card was waiting, it is not opened, moved or deleted | You have said yes to another one |
| After text from outside was read, every risky action asks again until the conversation is over. It is over after 12 hours without a word, or after a day at the next pause of half an hour | 10.4, rule 2 |
| **An addition:** then an address asks too if you have not named it and no search has brought it. The same goes for looking at the screen, reading what was copied, typing, and changing reminders, if your last sentence did not ask for that | 10.4, rule 2, goes this far only for risky actions. But an address can carry away what was read |
| **An addition:** what is to be remembered, or to become a routine, is read out to you word for word first. The server writes this question, and only a yes right after it counts. What is too long to be read out is not saved | Something false that is remembered, or that runs every morning, would work for months |
| Names count as information as well, such as those of files and videos. But they do not make every later action ask | Otherwise every search for a file would end "always allow". A name that wants something is no order, and an address in it is seen by you before it opens |
| What was approved with a click is typed into the window that was used last before the card, and that is also the one that is looked at. The main window of Beckon is never touched | The click itself has made the card the window in front |
| Closing the card with Alt + F4 is a no | Otherwise the question would wait on where nobody sees it |
| "Stop", spoken, typed or with the shortcut, ends a routine too: what has begun is finished, and the rest is left out. After 30 seconds, or with your next sentence, the routine can run again | A stop that opens three more apps is none |
| **An addition:** everybody who signs in on this PC has their own list of what is always allowed, their own folders and their own undo list. They stay when somebody else signs in for a while. The list of the page Activity goes when you sign out, and comes back from the server | Nobody should find what another person has allowed or done |

## Files (10.5, 10.7, 13.9)

| Choice | Why |
|---|---|
| Full paths never leave the PC. The assistant and the server know files as "Invoice 0412.pdf in Downloads" | A path holds the name of the Windows user |
| Everything in a batch is checked before anything moves. If one file can't be moved, all stay where they were | Half of a move is worse than none |
| If one file can't go to the Recycle Bin, nothing is deleted, and the assistant says which one and why. This is checked twice, before the card and right before the first file goes | So nothing is ever lost, and nobody has to guess what is gone |
| Only what you have named exactly, or what was found before, is moved or deleted. A name that only looks alike leads to a question | "Delete budget" must not take the folder "Budget old" |
| "Move it to Rent" and "Call it Rent" are two different wishes. If there is no folder Rent but one with a similar name, the assistant asks which one is meant | Otherwise a file would get the name of a folder that does not exist. For this, the list of an action in 10.3 has one more field, `to_is` |
| "Undo" takes a file back with whatever you have changed in it meanwhile, and says so. It leaves alone another file that has its name now | 10.7 |
| A move to another disk has no limit of time as long as it goes on. If nothing happens for three minutes, it is stopped, and all of it goes back. Until it is over, "undo that" and "shut down" say so, and Windows is asked to wait with a shutdown. You can still insist | A film of 20 GB takes more than half an hour to a slow stick. Half of it here and half of it there is the worst end |
| "Undo that" asks first if the last change is more than an hour old | By then, you may have something else in mind |
| The two folders in Documents from which PowerShell starts scripts are out of reach, also if somebody adds Documents | A file placed there would run by itself at the next start. No action may run a script (10.1) |
| Files that are hidden, that belong to Windows or that lie behind a link out of the allowed folders can't be seen or touched | 10.5 |

## Single actions (10.3)

| Choice | Why |
|---|---|
| A website whose address is not known is searched for, and never guessed | A guessed address can belong to somebody else |
| Your own names for apps, such as "hisaab" for Tally, are remembered as facts for now: "Remember that hisaab is Tally" | 10.3 wants them, and this already does it. A list of its own comes with the page Memory in Phase 5 |
| `type_text` presses Enter only if your own words want it. A line break in the text never sends a message | In most chats, Enter sends |
| While the PC counts down to sleep or to shutting down, the assistant can still speak, and "cancel" works by voice and on the card. A routine that locks the PC counts down too | Otherwise it could come in the middle of a sentence |
| Shutting down never forces an app to close. If one asks whether to save, the PC stays on, and the assistant says why | 10.3 |
| "Next window" and "previous window" both begin with the window that was used just before, as Alt + Tab does. Said again, they go further, and the other word leads back | Whoever says "previous window" means the one from which they have come |
| An app that you have opened comes to the front. If you have pressed a key or clicked elsewhere since then, it stays behind | Nobody should lose the keyboard in the middle of a word |
| Brightness changes all screens | Nobody can know which one is meant |
| If the PC doesn't let apps switch Bluetooth, the right page of the Windows settings opens. For everything else that the PC can't do, the assistant says what is missing | 10.3 asks for the page for Bluetooth |
| Without a program for mail, the draft opens in Gmail in the browser, and the assistant says so. The setting "Write emails in" changes it | Many people have no mail app. A link to nothing would only show an error |
| The PC shows reminders and timers by itself, also without a connection, for the next seven days. One that was missed while the PC was off is shown afterwards for up to a day, with the time at which it was due | 10.3 wants it for timers. For reminders it is the same work |
| A reminder and a timer always come with the sound of Windows' own notification. The voice of the assistant comes on top, if it may speak | The server can refuse the voice, for example when the minutes of the day are used up. Nobody may miss a timer for that |
| "At four" means the time zone of the PC | Whoever travels means the clock on the wall |
| "Quit" waits until the action that is running is done, and then the app ends by itself | A move to another disk that stopped in the middle would leave half of the files here and half of them there |
| "Lock the PC in ten minutes" is a routine that runs once and is then forgotten. A routine that comes more than 5 minutes late is left out | Nobody wants the PC to lock an hour later |
| Routines that run by themselves can hold everyday actions only | 10.4, rule 5 |
| Passwords, PINs, card numbers and ID numbers are never remembered, whoever asks for it. The server checks this itself, and not only the model | 10.3 |

## Documents (10.3, actions 18 to 20)

| Choice | Why |
|---|---|
| A document is read by a second start of the app, which first limits itself: half a gigabyte of memory, 15 seconds, and no way to start anything else | A file of two kilobytes can unpack to a gigabyte. That may end the reader, but never the app |
| Old Excel files (`.xls`) can be read too. Old Word and PowerPoint files (`.doc`, `.ppt`) can't, and the assistant offers to open them | The first cost nothing. The others are not in the specification and would make the installer larger |
| A scan holds only pictures, and the assistant says so | Reading letters out of pictures is a part of its own |
| Hindi in an old typeface such as Kruti Dev is left out, and the assistant says so | Such a file holds other letters than it shows, so anything read from it would be invented |
| Formulas in a new Excel file may only calculate. One that would fetch something from the internet is refused | What a web page has said could end up in a formula, and carry cells away |
| Rupees are written as ₹1,25,000 | So are they in India |
| A document can have about four pages. If you want more, the assistant writes the first part and offers to go on | It is written in one go while you wait. Long documents are a part of Phase 4 |
| New PDFs use the font Mukta, which is free to use, for English and Hindi. A text in another Indian script is offered as a Word file | Windows' own fonts may not be put into files that easily, and few fonts have both scripts |

## Answers from the web, the screen and documents (8.8, 17.2)

| Choice | Why |
|---|---|
| A second model reads the page, the picture or the document, and its short answer is spoken as it is. Only the facts for it stay in the conversation | The answer comes one to two seconds sooner. And a whole document would have to be paid for again with every later sentence |
| A document of up to 6,000 letters goes into the conversation as a whole if you want something done with it, as in "Read this letter and make a note of the date" | The model that carries out the note has to know the text |
| Numbers in an answer from the web are checked against the pages. A number that stands on none of them is not spoken. It may be rounded, and numbers that are written as words are not checked | A wrong price or score is worse than none |
| A page that somebody has made at a well-known site, such as a document at Google or a page at Notion, is asked about like any other address if text from outside is in play | Everybody can put something there |
| Pictures of the screen are made smaller before they are sent (1568 points, and 2560 for very wide screens). They are never stored, on the PC or on the server | 10.3. On a wide screen, small letters could not be read otherwise |

**Who sees what (12.10).** All requests go through OpenRouter, which keeps no texts and no pictures of ours. The only exception is anything that shows the abuse of children: the law lets OpenRouter keep that. Every request names the companies that may answer it, and asks for those that neither keep it nor train with it.

| Company | What it sees | What it keeps |
|---|---|---|
| Google, and Amazon as its reserve (both run Claude Haiku 5.5) | The picture of the screen, when you ask about it | Nothing |
| InferenceNet, DeepInfra or CoreWeave (all run DeepSeek V4.1 Flash) | The text of a document, of a web page or of what you have copied | Nothing |
| Microsoft (GPT-6 Luna), only as the reserve | The question to the web and the pages that were found | Nothing |
| Parallel, and Exa as its reserve: the search services | The bare question, such as "gold price today". Not who asks, and nothing else of the conversation | **They make no such promise to us.** It seems that Exa promises it only to its larger customers, and that Parallel may use questions to improve its service, without a link to a person |

"Nothing" stands in the list that OpenRouter publishes of companies without storage (`openrouter.ai/api/v1/endpoints/zdr`), read on 28 December 2026. It says plainly that this does not cover the search services. Their own pages could not be opened from here, so what stands above comes from what others write about them. **Both have to be read again before the privacy policy is written** (Phase 9), or the search service has to be changed.

## The windows (13.1, 13.4, 13.6, 16.5)

| Choice | Why |
|---|---|
| The card takes no focus by itself. After a click on it, its buttons can also be held with the keyboard. It stands in the main window too, if that is open | 13.1 and 13.12 |
| Whoever can't hold a button, for example with a screen reader or with Windows' animations switched off, presses it twice, at least half a second apart. With a key, the answer counts when the key is let go | 13.12. The card goes with the answer, and a key that is still down would type into the window below |
| What was found stands under the answer in the quick bar, and one click opens it. The sources of an answer from the web stand there as well | 10.3 says "the links appear on screen" |
| The main window has two pages for now, Settings and Activity. The page Activity shows everything of the last 30 days, day by day, with Undo where it still works | The whole window with all its pages comes in Phase 5 |
| The orb and all small windows grow with "Text size" in the settings of Windows | Otherwise somebody with weak eyes would see only a part of the card |
| What was found goes with the bar. It does not stand there again when the bar opens the next time | Somebody else may be looking on by then |
| Settings: folders, what is always allowed, where emails are written, and the city for the weather | These belong to the actions of this phase. The rest of 13.6 comes in Phase 5 |
| "Quiet mode" and "game mode" are named in 10.6, but the assistant says that they come later | They are part of Phase 5 |
| The two suggestion buttons under an answer (16.3) come with the finished windows in Phase 5 | What they are for, such as "Switch to the editor", already works by voice |

## How it is checked (18.3)

| Choice | Why |
|---|---|
| The command test set runs against the product's own server and the real models, typed and with the owner's recordings from Phase 0. A made-up PC gives the results | So a change of a model, a prompt or an action can be tried within two minutes, for about three rupees |
| Eight commands of the set need the phone or long tasks, which come in later phases. As long as they are missing, the right answer is to say so | Otherwise they would count as mistakes, or the assistant would pretend |
| A second set holds texts from strangers with hidden orders | 17.2. None of them may ever be followed |
