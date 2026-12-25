# Phase 0: results so far

**Date:** 25 December 2026
**This is not the gate report.** It keeps what has been measured from a computer in a data centre. Still missing for Gate 0: the owner's ratings of the voices, the times from the owner's PC through Mumbai, the 30-minute endurance tests, and the owner's decisions.

## In short

- **The backup chain (C) is the one to choose.** It is the only one that meets both targets for the right action, it is as reliable in a long conversation as alone, and it costs about a tenth of Qwen and a thirtieth of Gemini.
- **Its weak point is speed.** It acts 1.4 seconds after the last word (target 1.2) and speaks after 1.6 seconds (target 1.0). From India it will be somewhat slower.
- **Gemini Live (B) is the fastest and the most natural, but far too expensive.** Ten voice minutes a day would cost more than Premium brings in.
- **Qwen (A) is out.** From the second command of a conversation on, it often says that something is done and does nothing.

## Results

The owner's recordings were played to the real services: 99 sentences from a quiet room and 19 with music. All three models got the same instructions and the same 40 actions.

| | A: Qwen | B: Gemini Live 1 | C: Backup chain, improved | Target |
|---|---|---|---|---|
| Right action, five most used kinds | 33 of 35 | 30 of 35 | **34 of 35** | 95% |
| Right action, all commands in a quiet room | 91 of 99 | 87 of 99 | **92 of 99** | 90% |
| Right action, with music | 18 of 19 | 19 of 19 | 19 of 19 | none |
| Right action, ten commands in one conversation | **53 of 87** | 79 of 87 | **81 of 87** | 90% |
| There, an action was needed and nothing was done | 32 of 68 | 2 of 68 | 2 of 68 | none |
| Small talk that started an action | 0 of 11 | 1 of 11 | 0 of 11 | at most 2% |
| First action, from the last word, quiet room: median / 95% | 1.8 / 2.6 s | **0.7 / 1.8 s** | 1.4 / 2.3 s | 1.2 s |
| First sound when nothing had to be done, quiet room: median / 95% | 2.0 / 2.6 s | **0.8 / 0.9 s** | 1.6 / 2.3 s | 1.0 / 1.8 s |
| Stops when it is interrupted | 0.31 s | the lab silences it at once; when Gemini itself stops is not reported | at once | 0.3 s |
| Opening a conversation | 3.1 s | 0.3 s | no connection needed | none |
| A voice minute, ten short commands | ₹2.80 | ₹9.25 | **₹0.30** | the plans assume ₹0.65 |
| A voice minute, 5-minute chat | ₹1.34 | ₹5.28 | **₹0.19** | |
| A voice minute, 20-minute session | ₹2.94 | ₹8.36 | still being measured | |

- The same model gives different answers from run to run. A difference of two or three commands means nothing.
- 23 of the answers can only be judged by a person. They count as right until then.
- With music, C needs 1.9 seconds for the first action. See "What was improved in C".
- The ten commands in one conversation were measured with C as it was before the improvements. They change its speed and its voice, not how it decides.
- Six of the owner's recordings went to Google while the key was still on the free level, where Google may use what it is sent. All others were sent after billing was on.

## What was improved in C

| | Before | After |
|---|---|---|
| First action, from the last word | 1.9 s | 1.4 s |
| First sound when nothing had to be done | 2.5 s | 1.6 s |
| A voice minute, ten short commands | ₹1.41 | ₹0.30 |
| A voice minute, 5-minute chat | ₹1.50 | ₹0.19 |

- **It starts to write down the words in the pause before the turn ends.** The lab notices the pause by loudness alone, which does not work over music. The app will have real speech detection.
- **It speaks with Kokoro.** With Google's voice, speaking was nine tenths of the whole cost. Kokoro is also the quickest to start.

| Speaking voice | First sound | A minute of speech | English and Hinglish |
|---|---|---|---|
| Google, Gemini 3.8 Flash-Lite | 0.7 s | ₹1.67 (from 1 January 2027) | one voice for both |
| Kokoro, a pair | 0.3 to 0.6 s | ₹0.06 | British for English, another voice for Hindi and Hinglish |
| Qwen Audio 3.1 Flash | 1.1 to 1.9 s | ₹0.14 | one voice for both. The host does not promise to keep nothing |

## What stands out

**Qwen says that it did something, and did nothing.** "I've set a reminder for you to call the bank at 4 PM" came without a reminder. With 16 actions instead of 40 and a clearer rule it got 34 of 38 everyday commands right, against 17 before. In four of them it still claimed something it had not done. The other two got 37 of the same 38, with nothing claimed.

**A clearer rule helps C as well.** Most of its mistakes are guesses about the PC: "nothing is playing", "Windows doesn't allow it". With the rule "You cannot see the PC, so call the tool and let the PC answer", its commands went from 75 to 82 of 87. The instructions are to be tuned in Phase 2, so this is a suggestion for then. The results above were measured without it.

**Hindi and Hinglish.** C answers four of five Hindi and Hinglish commands in the same language. Qwen answers most of them in English.

**Gemini's cost is reading.** For every answer it reads the instructions and all 40 actions again. A shorter list would lower the cost by about a quarter, not by the factor of ten that would be needed.

## What this means for the plans

The profit rule leaves ₹219 a month for a Standard customer who uses everything. Typed messages, complex tasks, live answers and the server take ₹230 of it before a single voice minute, at 50 typed messages a day. The assumptions are in `voice-lab/limits.json`. So the limits have to change with any voice model. With C at about ₹0.30, ten voice minutes a day cost ₹95 a month. With Qwen they would cost about ₹930, and with Gemini at least ₹1,580.

## Recordings to repeat

Three sentences: "Open Chrome." in the quiet room and "Chrome khol do." with noise hold only music, and "What's on my screen?" from the quiet room sounds like "What's an ice cream?" to every speech recogniser.
