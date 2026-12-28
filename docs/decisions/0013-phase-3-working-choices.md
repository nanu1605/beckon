# 0013: Working choices for the actions on the PC

**Date:** 28 December 2026
**Decided by:** Claude Code, as defaults the owner is told about at Gate 3 and can change

The specification leaves these open, or two parts of it disagree. Where a choice departs from the specification, it says so. Numbers in brackets are its sections. The owner's own decisions at the start of this phase are in [0012](0012-gate-2.md).

## What needs an approval (10.4)

| Choice | Why |
|---|---|
| A program or a script needs the held button also when it is opened with an app: "open setup.exe with Notepad" | Otherwise the rule for `files.open` could be walked around |
| A shortcut counts as what it leads to. One to a program needs the held button, one to a document does not | 10.3 asks for it. A document with macros, and one that Windows has marked as coming from the internet, need the button too |
| While a card waits, everything else goes on. One card is shown after another | A question that nobody answers must not hold up the volume |
| The assistant says at once that an approval is needed, and later tells what came of it. If you press Cancel, it says so in a few words. If nobody answers for two minutes, it says nothing | 10.4 says that no answer is a no. By then, nobody is waiting for a reply |
| After text from outside was read, every risky action asks again until the conversation is over, at most for 12 hours. An address that you have not named and that no search has brought asks too, and so does everything that is to be remembered or to become a routine | 10.4, rule 2, goes this far only for risky actions. An address can carry away what was read, and something false that is remembered would work for months |
| **An addition:** if the same person comes back, everything that they always allow, their folders and their undo list are as before. If somebody else signs in on this PC, they begin anew | Nobody should find what another person has allowed |

## Files (10.5, 10.7, 13.9)

| Choice | Why |
|---|---|
| Full paths never leave the PC. The assistant and the server know files as "Invoice 0412.pdf in Downloads" | A path holds the name of the Windows user |
| Everything in a batch is checked before anything moves. If one file can't be moved, all stay where they were | Half of a move is worse than none |
| If one file can't go to the Recycle Bin, nothing is deleted, and the assistant says which one and why | So nothing is ever lost, and nobody has to guess what is gone |
| "Undo" leaves alone what somebody has changed meanwhile, and says so | 10.7 |
| The two folders in Documents from which PowerShell starts scripts are out of reach, also if somebody adds Documents | A file placed there would run by itself at the next start. No action may run a script (10.1) |
| Files that are hidden, that belong to Windows or that lie behind a link out of the allowed folders can't be seen or touched | 10.5 |

## Single actions (10.3)

| Choice | Why |
|---|---|
| A website whose address is not known is searched for, and never guessed | A guessed address can belong to somebody else |
| `type_text` presses Enter only if your own words want it. A line break in the text never sends a message | In most chats, Enter sends |
| While the PC counts down to sleep or to shutting down, the assistant can still speak, and "cancel" works by voice and on the card. A routine that locks the PC counts down too | Otherwise it could come in the middle of a sentence |
| Shutting down never forces an app to close. If one asks whether to save, the PC stays on, and the assistant says why | 10.3 |
| Brightness changes all screens | Nobody can know which one is meant |
| If the PC can't do something, such as Bluetooth on a PC that does not allow it, the right page of the Windows settings opens | 10.3 asks for this for Bluetooth |
| Without a program for mail, the draft opens in Gmail in the browser, and the assistant says so. The setting "Write emails in" changes it | Many people have no mail app. A link to nothing would only show an error |
| The PC shows reminders and timers by itself, also without a connection. One that was missed while the PC was off is shown afterwards for up to a day, with the time at which it was due | 10.3 wants it for timers. For reminders it is the same work |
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
| New PDFs use the font Mukta, which is free to use, for English and Hindi. A text in another Indian script is offered as a Word file | Windows' own fonts may not be put into files that easily, and few fonts have both scripts |

## Answers from the web, the screen and documents (8.8, 17.2)

| Choice | Why |
|---|---|
| A second model reads the page, the picture or the document, and its short answer is spoken as it is. Only the facts for it stay in the conversation | The answer comes one to two seconds sooner. And a whole document would have to be paid for again with every later sentence |
| All companies that see a question, a picture or a document promise to keep nothing. The search service sees only the bare question, without who asks | 17.3 |
| Numbers in an answer from the web are checked against the pages. A number that stands on none of them is not spoken | A wrong price or score is worse than none |
| Pictures of the screen are made smaller before they are sent (1568 points, and 2560 for very wide screens). They are never stored, on the PC or on the server | 10.3. On a wide screen, small letters could not be read otherwise |

## The windows (13.1, 13.4, 13.6, 16.5)

| Choice | Why |
|---|---|
| The card takes no focus by itself. After a click on it, its buttons can also be held with the keyboard. It stands in the main window too, if that is open | 13.1 and 13.12 |
| What was found stands under the answer in the quick bar, and one click opens it. The sources of an answer from the web stand there as well | 10.3 says "the links appear on screen" |
| The main window has two pages for now, Settings and Activity. The page Activity shows everything of the last 30 days, day by day, with Undo where it still works | The whole window with all its pages comes in Phase 5 |
| Settings: folders, what is always allowed, where emails are written, and the city for the weather | These belong to the actions of this phase. The rest of 13.6 comes in Phase 5 |
| "Quiet mode" and "game mode" are named in 10.6, but the assistant says that they come later | They are part of Phase 5 |

## How it is checked (18.3)

| Choice | Why |
|---|---|
| The command test set runs against the product's own server and the real models, typed and with the owner's recordings from Phase 0. A made-up PC gives the results | So a change of a model, a prompt or an action can be tried within a minute, for about two rupees |
| Eight commands of the set need the phone or long tasks, which come in later phases. As long as they are missing, the right answer is to say so | Otherwise they would count as mistakes, or the assistant would pretend |
| A second set holds texts from strangers with hidden orders | 17.2. None of them may ever be followed |
