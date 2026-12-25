# Phase 0: first results from real conversations

**Date:** 25 December 2026
**This is not the gate report.** It keeps what has been measured so far. The report for Gate 0 (`phase-0.md`) follows when Gemini Live has been tested in full and the times have been taken from the owner's PC.

**How it was measured.** The owner's recordings were played to the real services from a computer in a data centre: 99 sentences from a quiet room and 19 with music in the background. The commands, the instructions and the 40 actions were the same for all three models. Times from the owner's PC through Mumbai will be different.

## Results

| | A: Qwen, through OpenRouter | B: Gemini Live 1 | C: Backup chain | Target |
|---|---|---|---|---|
| Right action, each command alone, quiet room | 91 of 99 | 5 of 6 (see below) | 89 of 99 | 90% |
| Right action, with music | 17 of 19 | not measured | 19 of 19 | none |
| Right action, ten commands in one conversation | **53 of 87** | 18 of 20, typed | **80 of 87** | 90% |
| An action was needed, and nothing was done | 32 of 68 | 0 of 14, typed | 2 of 68 | none |
| Small talk that started an action | 0 | 0 | 0 | at most 2% |
| First action, from the last word (median) | 1.7 to 1.9 s | 0.7 s | 1.9 s | 1.2 s |
| First sound when nothing had to be done (median) | 2.0 s | 0.6 s, one turn | 2.5 s | 1.0 s |
| Opening a conversation (median) | 3.1 s | 0.3 s | no connection needed | none |
| Hindi and Hinglish commands answered in Hindi or Hinglish | 28 of 116 | 6 of 18 | 62 of 77 | the owner's rating |
| A voice minute, ten short commands | ₹2.80 | about ₹6.50 to ₹9.70 | see below | the plans assume ₹0.65 |
| A voice minute, 5-minute chat | ₹1.34 | not measured | see below | |
| A voice minute, 20-minute session | ₹2.94 | not measured | see below | |

- **B** could only be tested a little. Its key belongs to a Google project without billing, which allows 20 requests a day, and on that level Google may use what it is sent. After six of the owner's recordings no more were sent. The longer conversations were typed, with sentences that hold nothing personal.
- **C**: its three cost sessions are still running. Single commands came to about ₹1.60 a voice minute.
- The same model gives different answers from run to run. A difference of two or three commands means nothing.

## What stands out

**Qwen says that it did something, and did nothing.** The first command of a conversation goes well: 9 of 9. From the second one on it often only claims success. "I've set a reminder for you to call the bank at 4 PM" came without a reminder, and once it made up the weather. These repairs were tried on the same conversations:

| Repair | Right |
|---|---|
| As it is | 53 of 87 |
| A rule at the end of the instructions to act on every request | 58 of 87 |
| The same reminder attached to every single reply | 16 of 20 (13 of 20 without) |
| Its own spoken sentences deleted after every turn | 23 of 40 |

The specification tests each command in a conversation of its own (6.4), which cannot show this. The lab now has a test for it: `batch --together 10`.

**Qwen answers Hinglish in English.** A rule at the end of the instructions raised its Hinglish answers to Hinglish commands from 5 of 32 to 19 of 41.

**No model comes near the cost the plans assume.** Every answer makes the model read all instructions and all 40 actions again, 8,000 to 9,000 tokens. With Gemini that is almost the whole cost.

**OpenRouter's realtime service** worked through about 330 conversations with one lost line. It allows 20 new conversations a minute for the whole product, and opening one takes three seconds.

**The recordings.** Two sentences hold only music and are still missing ("Open Chrome." in the quiet room, "Chrome khol do." with noise). "What's on my screen?" from the quiet room sounds like "What's an ice cream?" to every speech recogniser and should be recorded again.

## Corrections to the test set after these runs

Three expected answers were too strict and now accept what the user would have been content with: "I'll" for "I will" in a dictated sentence, and a first date in the past for two reminders that repeat. Four commands now allow a look at the files before the work is handed over. None of this changes the picture above.
