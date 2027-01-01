# 0017: Working choices for longer tasks

**Date:** 1 January 2027
**Decided by:** Claude Code, as defaults the owner is told about at Gate 4 and can change

The specification leaves these open, or two parts of it disagree. Where a choice departs from the specification, it says so. Numbers in brackets are its sections. What the owner decided about "Stop" and the button for approvals is in [0015](0015-gate-3.md).

## Who does the work (9.1 to 9.4)

| Choice | Why |
|---|---|
| The usual planner is DeepSeek V4.1 Flash, the model that also holds the conversations | It did all kinds of everyday tasks right, in 7 to 22 seconds, for ₹0.08 to ₹0.41. A report from the web costs about ₹2 |
| **A departure:** the stronger planner is GPT-6.1 Terra at Microsoft, not Gemini 3.8 Flash | In the trial with a limit of ₹3, Gemini finished two of five tasks, and GPT-6.1 Terra all five. Google also keeps what looks suspicious to it for a while. Microsoft keeps nothing. This also answers the open point of Gate 0, a cheaper model for hard tasks. The owner has agreed ([0018](0018-longer-tasks-in-the-plans.md)) |
| If a planner doesn't answer for 20 seconds, the next one takes over, and the task goes on from where it was. At the end of the list stands the second company, if it has a key | [0004](0004-gate-0-the-voice.md) asks for a reserve |
| Whether a task is hard is decided when the plan is there, and again when a document turns out to be long or a step fails twice. A plan can have up to 20 steps | 9.3 calls more than 8 steps hard, and Appendix D allows no more than 8. The suggestion stood in the [spec review](../spec-review.md) |
| A full report with up to 12 pages only comes with the stronger planner. Without it, a report reads 5 pages | 12 pages alone would use up the ₹3 that a usual task may cost |
| To go on after a limit counts as another task of the day | Otherwise the limit would be none |
| If everything is done when a limit is reached, the task ends as usual, and nobody hears of a limit | It would only worry you |
| Whoever has a plan without hard tasks hears "Harder tasks are part of Premium" once, at the end of a task that was too much for the planner. **A small departure:** not when the reason lies with the PC, such as a full disk | 9.3 wants it for every step that has failed twice. But Premium does not empty a disk |
| When a step has failed twice, the rest that does not depend on it is still done. 9.3 says "stop" | Half of the result is better than none, and the end says what is missing |

## What a task may do (10.4, 11.3, 11.5)

| Choice | Why |
|---|---|
| A task that wants to move or delete files asks with the card every time if your last words did not ask for that, whatever you have always allowed. "Sort my desktop, but don't delete anything" counts as no | "Always allow" was a yes to what you ask for, and not to ideas of the planner |
| You can change a task while it works: "Only the ones from Airtel". If a question waits on the card at that moment, it is taken back | 11.2 |
| With several tasks, "cancel the task" asks which one is meant, unless you name it | One of them may have worked for five minutes |
| If you say no, this step is left out with everything that depends on it, and the rest is done. The result says so | One no should not throw away the other work |
| If nobody answers the card for two minutes, the task pauses. When it goes on, it asks again | No answer is a no to this question (10.4), but not to the whole task |
| A task can ask you something, for example which of two contracts is meant. Then it waits for your answer, and the card shows the question | 11.3 has no name for this state. It is called `waiting_answer` |
| Documents are read by a second model, which only takes out the facts that the task needs. The planner never sees a whole document, and no document is stored | 11.3 and 12.5. It is cheaper, and what a stranger has written gets less far |
| **An addition:** names of people, numbers, dates and email addresses out of your files are never sent to a search company, unless you have said them yourself or answered yes when asked. The page Activity shows every question that a task has sent to the web | A letter could ask for it, or the planner could do it without thinking. These companies do not promise to forget |
| A step gets its tick only if something in it has really worked | 7.6 |
| A sum is never worked out by a model. The server does it, and Excel shows it with a formula. A figure that stands in no document and comes from no sum is not written and not said | In the first trials, the model got some totals wrong |
| A file that is still being downloaded is never sorted away | The browser would lose it |
| When a document holds an order to an assistant, the assistant says so at the end. The server checks first whether it is true | Without the check, it also said so about harmless letters |

## Reports from the web (10.3, action 26)

| Choice | Why |
|---|---|
| **A departure:** the pages are opened by the search companies Parallel and Exa, not by our own server | A server that opens any address can be led into its own network, and a page could harm it. This way it never touches a page |
| Each page is read by a model that can do nothing else, and the one that writes the report sees only these facts | A page can't make the assistant do anything |
| A sentence with a number that does not stand on the page that it names is left out. Sources are numbered by the server, only pages that were really read can be one, and their links lead where they say | "Never invent a source" |
| Reports are saved in Documents, in the folder of Beckon, under Reports. The card has a button to open them | 10.3. The screen for them comes in Phase 5 |
| If the PC is switched off meanwhile, the finished report waits, and is saved when you carry on | Nobody should pay for it twice |
| A report is in English unless you ask for Hindi | So are most sources. The specification says nothing about it |

## Breaks and the end (11.6)

| Choice | Why |
|---|---|
| If the PC is away for less than a minute, the task only waits for it. After that, it pauses, and when the PC is back, you are asked whether to go on | A short gap in the wifi is no break |
| Files are looked for again after a break | Meanwhile, they may have been moved |
| A task that has waited for 24 hours ends by itself, and the next one begins | 11.6 |
| If you move to another PC, a running task pauses there and asks. What it had found on the old PC it looks for again | The files are others |
| If a task ends while the PC is away, its result is shown and told when the PC is back | 11.4 |
| What the planner has read so far is deleted as soon as the task is over. The plan and one line for each step stay for 30 days, as on the page Activity | Nobody needs it any more |
| If you have typed the request, the result stands on the card and is not read out | So it is with everything else that is typed (8.9) |
| "Stop everything" as a shortcut pauses the task. Spoken, it ends it | [0015](0015-gate-3.md). Whoever presses a key in a hurry should not lose ten minutes of work |
| Undo on the card brings back everything that the task has moved, renamed or deleted, the last change first. New files stay, and the bubble says so | A new file can't get lost by staying |

## The card (11.4, 13.2, 16.5)

| Choice | Why |
|---|---|
| The line in the main window says: Say "Cancel the task" to end it | [0015](0015-gate-3.md) |
| A question for an approval stands on the same card, below the task | Two cards beside the orb would cover each other |
| The card can be closed. It comes back when the task needs you or ends | A paused task could otherwise lie over a film for a whole day |
| When a task is over, its card stays for a few seconds and then becomes a bubble with **Open** and **Undo**. As long as the mouse is on the card, it stays | 13.2 |
| The app gives no file the same short name twice, not even after a new start | A task that goes on after a break could otherwise take another file for its own |
| Shutting down, locking, typing into other apps and looking at the screen are refused by the PC itself if they come from a task | 11.3. The PC decides, whatever the server says |

## Who sees what

This adds to the table in [0013](0013-phase-3-working-choices.md).

| Company | What it sees | What it keeps |
|---|---|---|
| InferenceNet, DeepInfra or CoreWeave (DeepSeek V4.1 Flash) | The task, the names of files, facts out of documents, and the text of each document that is read | Nothing |
| Microsoft (GPT-6.1 Terra), only for hard tasks | The same without the documents themselves | Nothing |
| Parallel, and Exa as its reserve | The words of the searches, and the addresses of the pages that are opened. Not who asks, and no name, number or date out of your files unless you allow it | They make no such promise. It is the same open point as in 0013, to be settled before the privacy policy (Phase 9) |

"Nothing" comes from the list of companies without storage that OpenRouter publishes, read on 1 January 2027.
