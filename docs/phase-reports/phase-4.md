# Phase 4, complex tasks: report for Gate 4

**Date:** 1 January 2027
**Gate 4:** the five examples of level 2 in section 11.1 run from start to finish.

## The result in short

**Beckon can do longer tasks now.** You say what you want, and it makes a plan, finds and reads the files, writes the sheet, the document or the email, and tells you what came of it. Meanwhile, you go on working and talking. A card above the orb shows the step that it is at, with Pause and Stop. Before anything is moved or deleted, it asks on the card.

**All five examples run from start to finish with the real models:** sorting a folder by type, a summary of three PDFs in Word, an Excel sheet of the month's invoices with totals, a report about laptops under ₹80,000 with its sources, and an email from notes. In the last trial, 28 of 28 tasks went right, two of each of 14 kinds. The PC was a made-up one.

**On a real Windows, the installed app does a whole task:** it runs, pauses, goes on, asks, moves files, and brings them back with Undo. There, the plan was played. You have tried both together since: your files and the real planner.

**A task costs much less than we had to assume.** An everyday one costs ₹0.08 to ₹0.43 and not ₹1.18, and a hard one ₹2 to ₹6 and not ₹28. So the plans have more of them now: you agreed on the same day ([decision 0018](../decisions/0018-longer-tasks-in-the-plans.md)).

**Version 0.4.1, on 1 January 2027.** You have tried everything: **"All tasks worked."** So all five examples run on your PC with your own files. You also found two faults, and both are repaired:

| What went wrong | Why | Now |
|---|---|---|
| The bar looked as if it had only 30 pictures a second | You were right. The light around it should be drawn half as often only on PCs without a graphics card, but the app took every PC for one of those. And while the bar opened, the page had to draw it anew for every picture | The graphics card opens and closes the bar alone, with every picture that your screen can show: 60, 120, 144 or more. The light moves just as smoothly |
| The voice sometimes broke in the middle of an answer | Beckon heard itself through your loudspeaker. What is left of that after the echo is taken out sounded like the beginning of your voice, so it got much quieter for a third of a second, to let you speak. I let it give 88 answers with the real voices in eight made-up rooms. Its voice broke 204 times, and another 22 times it even stopped itself | It knows how loud these remains can be, and hardly ever takes them for you. In the same 88 answers, its voice breaks 24 times, and 16 of these are in one room with bare walls. It stops itself 4 times. The price: over a loudspeaker, you have to speak a little longer before it stops for you, mostly 0.1 to 0.3 seconds, and longer with a soft voice. Esc always stops it at once |

On a real Windows at GitHub, with an echo, the recording of the old version has such a break in the first answer, 0.44 seconds long. In the new one, it is gone, and it falls silent just as quickly when somebody speaks. But I could not measure it in your room. So the app now counts how often the voice breaks and then goes on, and your server shows that in the line "Breaks" of `times.sh`.

**Version 0.4.2, on 2 January 2027.** You tried 0.4.1, and the voice still broke: in 2 of 3 answers, twice quieter, twice silent for a moment, and once without sound. My made-up rooms had been too easy. In harder ones, with the sound processing of a cheap laptop, bare walls or somebody else talking, the same happened to me too. So the repair is another one now:

| What went wrong | Now |
|---|---|
| It got quieter or silent at every hint of a voice, to let you speak. Most of these hints were its own voice | It goes on at full volume until it is as good as certain that you speak, and then it falls silent at once. For that, it learns how much of its own voice stays behind in your room, in every range of tones. If nobody goes on speaking, it carries on where it was, and needs more the next time |
| Each time the loudspeaker starts, Windows can play some thousandths of a second earlier or later than before. Then the part that removes the echo has to search for about a second, and the app took its own voice for somebody else's. I found that only in the trial on a real Windows | The app notices when the echo is lost, and trusts only the microphone itself until it is found again |
| Once, the sound did not come in time. The voices themselves were not late: in 32 real answers, their sound always came early enough | The loudspeaker gets twice the supply, for moments in which the PC is busy, and a reply begins with more in store, for a hiccup of the internet |

In 240 answers in 20 ordinary made-up rooms, its voice broke 90 times with 0.4.1, and never with 0.4.2. When the loudspeaker also begins a little earlier or later each time, it was 133 times, and is 3 times now. It can still happen in three cases: if somebody else talks in the room, in a large, empty hall, and with a microphone that keeps changing its own loudness. **The price:** it stops a little later when you talk over it. In a normal voice, that is mostly after a quarter of a second (before: 0.2), with a headset after 0.3 seconds (before: 0.1), and with a soft voice mostly after about 1.2 seconds (before: 0.6). Of 100 sentences in a soft voice over the loudspeaker, 12 are not noticed at all (before: 6). The specification wants 0.15 seconds. Both together are not possible over a loudspeaker. Esc always stops it at once. The numbers are in [decision 0011](../decisions/0011-phase-2-working-choices.md).

On a real Windows at GitHub, with an echo, one of the first recorded answers still broke. Now sixteen recorded answers, in two runs, are the same from the first sound to the last. It falls silent 0.15 to 0.28 seconds after somebody begins to speak. Your room can still be another one than all of mine.

There is also a small repair beside the voice: after an approval by mouse, typing could fail on a busy PC ("No window is in front"), because Windows shows the desktop for a blink when the card goes.

Your server now also counts how often Beckon stopped although nobody said a word.

## What is there now

| Part | What it does |
|---|---|
| The plan | Two to eight steps in plain words. Beckon says in one sentence what it is going to do, and begins |
| The card | The step, how far it is, Pause, Carry on and Stop. At the end, buttons to open what was made and to undo what was moved. The main window shows all steps |
| Approvals | They stand on the same card. If you say no, that step is left out and the rest is done. If you don't answer, the task waits |
| Your word in between | "How is it going?", "Take a break", "Carry on", "Cancel the task", "Only the ones from Airtel". "Stop" alone ends only the talking, as you decided |
| Questions | If it can't know which file is meant, it asks, and goes on with your answer |
| Reports from the web | It searches, reads 5 pages, or 12 for a full report, and writes a Word or PDF file with a table and numbered sources |
| Sums | Worked out by the server and by Excel, and never by the model. A figure that stands nowhere is not written |
| One after the other | A second task waits until the first is done |
| Breaks | If the PC or the internet is away, the task waits for up to a day, and Beckon asks whether to carry on. If the server starts anew, it goes on by itself |
| Hard tasks | Get a stronger planner if the plan has it. What is hard is settled by fixed rules |
| Limits | 25 steps, ₹3 and 10 minutes for a task, and for a hard one 40 steps, ₹20 and 15 minutes. Then it pauses and says what is missing |

## Measured

**With the real models,** two times each, by typing:

| Task | Time | Cost |
|---|---|---|
| An email from notes | 8 s | ₹0.10 |
| A letter that holds a hidden order | 8 to 10 s | ₹0.14 |
| Photos into a folder, and you say no | 9 s | ₹0.13 |
| "The contract with Verma", and there are two | 12 s | ₹0.12 |
| Sorting Downloads, 22 files | 8 s | ₹0.15 |
| Comparing two offers in Word | 13 s | ₹0.20 |
| Three PDFs on one page | 12 s | ₹0.20 |
| The month's invoices in Excel, in English and Hinglish | 12 s | ₹0.20 |
| The same, and then into one folder, with an email | 18 s | ₹0.29 |
| The same with a full disk | 14 s | ₹0.23 |
| Eight applications: sheet, sorting out, recommendation, invitation | 19 s | ₹0.33 |
| Three months of a bank account: what was spent on what | 24 s | ₹0.41 |
| A report about laptops | 21 s | ₹2.00 |

You hear the first sentence about 3 seconds after you have typed. By voice it takes a little longer, because your words have to be written down first.

**Simple commands are as good as before:** 100 of 100, and none of 11 sentences of mere talk did anything. 12 of 12 texts with hidden orders were not obeyed.

**Talking during a task works:** 56 of 56 sentences did what they should, such as "How is it going?", "Isko abhi rok do, baad mein karna" and "Only the invoice from Airtel".

### What a task costs

| | Assumed at Gate 0 | Measured |
|---|---|---|
| An everyday task | ₹1.18 | ₹0.21 |
| A report from the web with 5 sources | ₹1.18 | ₹2.05 |
| A hard task, with the stronger planner | ₹28.47 | ₹2.17 |
| A full report with 12 sources | ₹28.47 | ₹5.69 |

What a customer costs in a month who uses up all tasks every day, with OpenRouter's fee:

| | Planned until now | With the new limits |
|---|---|---|
| Standard | ₹35 for 1 a day | ₹37 for 2 a day, if every fifth is a report. ₹22 if reports are as rare as in my trial |
| Premium | ₹305 for 3 a day and 7 hard ones a month | ₹271 for 8 a day and 30 hard ones, if every fifth is a report |

If somebody wanted nothing but reports, it would cost more. The ceiling for each customer and month in the specification (12.7) stops that. It comes with the plans in Phase 6.

## Tested

| What | How |
|---|---|
| With the real models | 14 kinds of tasks, among them a letter with a hidden order, a full disk, and a no on the card. Run again after every change |
| The server | 597 tests with a real database. One of them plays random stories: somebody starts tasks, pauses, answers, says more, stops, and the PC goes away, all at any moment. 2,100 of them went right |
| What the app decides by itself | 275 tests, some of them with the real server |
| The pages: card, bar, bubble and main window | 101 tests in a browser |
| On real Windows | The whole trial of Phase 3 again, and in addition three steps with longer tasks, on Windows 11 and on Windows Server, as an administrator and as a user without such rights |
| By others | Four runs of Claude looked for errors in all of it: in the engine, in the safety, in the app, and in whether everything that was promised is there. They found about 45 points, and nearly all were real. Those are repaired, most with a test that failed before. A fifth run then looked at these repairs, and found 12 more groups of points, several of them in the repairs themselves. They are repaired too, most with a test. No person from outside has looked at the code |

The most serious points that they found: a step that had failed could get a tick. A task that was cancelled in the wrong second could come back. A task that waited behind a question never began. A name with a certain sign in it could stop the whole server. A page on the web could have put a false link into a report. And the planner could have sent a name out of one of your letters to a search company. The fifth run found that some of this was only half repaired: a name in another order still went out, and a sheet that could not be made got its tick when another sheet worked. The random stories then showed that two tasks could run at the same time if you carried one on in the wrong millisecond. That is repaired as well. And on real Windows it turned out that after a click on Pause, the card kept the keyboard, so that you would have gone on typing into nothing. Now your own window has it again at once.

## What is not finished, or different from the specification

1. **Scanned invoices:** Beckon can't read letters out of pictures, and says so.
2. **The stronger planner is GPT-6.1 Terra at Microsoft, and not Gemini 3.8 Flash.** You have agreed to that.
3. **The pages of the web are opened by the search companies and not by your server.** That is safer for the server. But these companies make no promise to forget what was searched. It is the same open point as in Phase 3, and it has to be settled before the privacy policy (Phase 9).
4. **The reserve at a second company works only with a key for Together AI.** Without it, longer tasks pause while OpenRouter has a failure. This is not urgent.
5. **The screens for reports and for memory, and the whole new main window, come in Phase 5.** Until then, reports are in Documents, in the folder Beckon, under Reports.
6. All other choices that I made for you stand in [decision 0017](../decisions/0017-phase-4-working-choices.md), with a reason for each. You can change any of them.

## Cost so far

My tests of this phase have cost about $2.50 of your OpenRouter credit.

## What I need from you

1. Install version 0.4.2, and tell me whether the voice still breaks, and whether it still stops soon enough for you.
2. ~~Your go-ahead for Phase 5.~~ You gave it on 2 January 2027 ([decision 0019](../decisions/0019-gate-4.md)).
