# Phase 0: results so far

**Date:** 25 December 2026
**This is not the gate report.** Everything here was measured from a computer in a data centre. Still missing for Gate 0: the test on the owner's PC, through the server in Mumbai, and the owner's decisions.

## In short

- **The suggestion is the backup chain (C), with the voices George for Sterling and Isabella for Vesper.** It gets the most commands right, also in a long conversation, and the owner gave both voices 4 of 5 points. In a 20-minute talk it costs a tenth of Qwen and a thirtieth of Gemini.
- **Its weak point is speed.** It acts 1.5 seconds after the last word (target 1.2) and can be heard after 1.7 seconds (target 1.0). From India it will be somewhat slower. The [test on the PC](../../voice-lab/README.md) will show by how much, and how it feels.
- **Gemini Live (B) is by far the fastest, but far too expensive.** Ten voice minutes a day would cost more than Premium brings in.
- **Qwen (A) is not reliable enough.** From the second command of a conversation on, it often says that something is done and does nothing.

## Results

The owner's recordings were played to the real services: 99 sentences from a quiet room and 19 with music. All three models got the same instructions and the same 40 actions.

| | A: Qwen | B: Gemini Live 1 | C: Backup chain | Target |
|---|---|---|---|---|
| Right action, five most used kinds | 33 of 35 | 30 of 35 | 33 of 35, then 32 | 95% |
| Right action, all commands in a quiet room | 91 of 99 | 87 of 99 | **93 of 99** | 90% |
| Right action, with music | 18 of 19 | 19 of 19 | 19 of 19 | none |
| Right action, ten commands in one conversation | **53 of 87** | 79 of 87 | **83 of 87** | 90% |
| There, an action was needed and nothing was done | 32 of 68 | 2 of 68 | 4 of 68 | none |
| Small talk that started an action | 0 of 11 | 1 of 11 | 0 of 11 | at most 2% |
| First action, from the last word: median / 95% | 1.8 / 2.6 s | **0.7 / 1.8 s** | 1.5 / 2.2 s | 1.2 s |
| First word when nothing had to be done: median / 95% | 2.1 / 2.7 s | **0.8 / 0.9 s** | 1.7 / 2.6 s | 1.0 / 1.8 s |
| Stops when it is interrupted | 0.31 s | the lab silences it at once; when Gemini itself stops is not reported | at once | 0.3 s |
| Opening a conversation | 3.1 s | 0.3 s | no connection needed | none |
| A voice minute, ten short commands | ₹2.80 | ₹9.25 | **₹0.40** | the plans assume ₹0.65 |
| A voice minute, 5-minute chat | ₹1.34 | ₹5.28 | **₹0.29** | |
| A voice minute, 20-minute session | ₹2.94 | ₹8.36 | **₹0.27** | |
| Best voices: Sterling, Vesper | not rated | 5, 5 | 4, 4 (or 5, 5 with a dearer voice) | 4 |
| 30 minutes without a break | being measured now | 161 answers, the last two broke off | 110 answers, none lost | recorded |

- The same model gives different answers from run to run. A difference of two or three commands means nothing.
- In the test the clock stands still, so C's host remembers the whole instructions from one conversation to the next. In real use the first command of a conversation costs about ₹0.07 more and is answered a little later. In Phase 2 this can be avoided by giving the time of day last.
- C is close to the target for the five most used kinds: 65 of 70 were right when each command was played alone, and all 46 in long conversations and with music.
- About 20 of the answers can only be judged by a person. They count as right until then.
- With music, C needs 1.9 seconds for the first action. See "What was improved in C".
- The 30 minutes of C were measured before its last improvements.
- Three sentences will be recorded again on the PC. Two takes hold only music, and "What's on my screen?" sounds like "What's an ice cream?" to every speech recogniser.
- **A correction.** An earlier version of this page counted a reply from the first piece of sound. C's voices begin with 0.25 to 0.5 seconds of silence, so C looked that much quicker than it was. Now the first word counts. Qwen begins with 0.09 seconds of silence and Gemini with 0.03, and their times have been corrected by that.
- Six of the owner's recordings went to Google while the key was still on the free level, where Google may use what it is sent. All others were sent after billing was on.

## The voices

The owner rated 30 voices in two rounds, without knowing which was which. Four points are the target. Two numbers mean that a voice was rated in both rounds.

| Speaks with | Sterling | Vesper | A minute of speech |
|---|---|---|---|
| **C with Kokoro, one voice for both languages** | **George 4**, Daniel 3 | **Isabella 4**, Alice 1 | ₹0.08 in English, ₹0.28 in Hindi and Hinglish |
| C with Kokoro, another person for Hindi | George 4 and 2, Daniel 4 and 1, Fable 2 | Alice 1, Isabella 1, Emma 1 | ₹0.06 |
| C with HeyGen Voice Turbo | not tried | Tabitha, Felicity, Iona and Elowen **5**, Cecily **4**, Nadine 2 | ₹0.32 in English, ₹0.28 in Hindi and Hinglish |
| C with Google's Gemini 3.8 Flash-Lite | Schedar **5**, Charon **5**, Iapetus 3 | Vindemiatrix **5** and 3, Sulafat **4** | ₹1.67 (from 1 January 2027) |
| C with Qwen Audio 3.1 Flash | Eric 3, Svar 1 | Emily 3 | ₹0.14 |
| B, Gemini Live 1 | tutor-8 **5**, training-1 **4**, tutor-9 3 | csagent-4 **5**, advisor-4 **4**, tutor-12 3 | part of B |

- **George and Isabella are the cheapest voices that reach the target.** Their licence allows commercial use, and both hosts keep nothing of what they are sent.
- **One voice for both languages is what makes the difference.** With another person for the Hindi, Isabella got 1 point, and George 4 in the first round but 2 in the second.
- **HeyGen would give Vesper 5 points.** A voice minute would then cost about ₹0.38 instead of ₹0.27. HeyGen keeps the text that is read aloud, and its terms still have to be read.
- **Google's voices cost too much.** A voice minute would cost about ₹1.40. Google also allows them only in products for people of 18 or older.

## What was improved in C

| | At first | Now |
|---|---|---|
| First action, from the last word | 1.9 s | 1.5 s |
| First word when nothing had to be done | about 2.8 s | 1.7 s |
| A voice minute, ten short commands | ₹1.41 | ₹0.40 |
| A voice minute, 5-minute chat | ₹1.50 | ₹0.29 |
| A voice minute, 20-minute session | ₹1.49 | ₹0.27 |

- **It starts to write down the words in the pause before the turn ends.** The lab notices the pause by loudness alone, which does not work over music. The app will have real speech detection.
- **It leaves out the silence before each sentence.**
- **It keeps its connections open.** They were closed after four seconds, and every new one cost 0.23 seconds.
- **It always asks the same host to think.** Eighteen hosts sell the text model at very different prices, and the cheap ones are as quick as the others. A host that is asked every time remembers what it has read before. Then a turn costs a quarter, and the first word comes 0.3 seconds sooner.
- **It writes Hindi only in the script that its voice can read.** Before, the instructions asked for two scripts at once, and the voice read many Hindi words as if they were English.
- **It speaks with Kokoro.** With Google's voice, speaking was nine tenths of the whole cost. Kokoro is also the quickest to start.

**Other text models did not help.** Fourteen low-cost ones were timed for the thinking step. The quickest, Nemotron 3.5 Lightning, needs 0.3 seconds for a command instead of 0.75, but got only 55 of 87 right, against 83 for DeepSeek with the same words. The others were not clearly quicker, or cost about ten times as much.

**What is left are three steps of about half a second each:** writing down the words, thinking, and beginning to speak. Gemini does all three in one model, which is why it is quicker.

## What stands out

**Qwen says that it did something, and did nothing.** "I've set a reminder for you to call the bank at 4 PM" came without a reminder. With 16 actions instead of 40 and a clearer rule it got 34 of 38 everyday commands right, against 17 before. In four of them it still claimed something it had not done. The other two got 37 of the same 38, with nothing claimed.

**A clearer rule helps C as well.** Most of its mistakes are guesses about the PC: "nothing is playing", "VS Code doesn't appear to be open". With the rule "You cannot see the PC, so call the tool and let the PC answer", its commands went from 75 to 82 of 87. The instructions are to be tuned in Phase 2, so this is a suggestion for then. The results above were measured without it.

**Hindi and Hinglish.** C answers about three of four Hindi and Hinglish commands in the same language, Vesper more often (53 of 61) than Sterling (41 of 61). Qwen answers most of them in English. Clearer instructions in Phase 2 should help here too.

**Gemini's cost is reading.** For every answer it reads the instructions and all 40 actions again. A shorter list would lower the cost by about a quarter, not by the factor of ten that would be needed.

## What this means for the plans

The profit rule leaves ₹219 a month for a Standard customer who uses everything, and ₹659 for a Premium customer. With C, this is what they can buy. The assumptions are in `voice-lab/limits.json`.

| Every day for a month | Costs |
|---|---|
| 10 voice minutes with C | ₹86 to ₹127. With Qwen it would be up to ₹930, with Gemini at least ₹1,580 |
| One complex task | ₹35 |
| 10 typed messages | ₹12 |
| One live answer from the web | ₹16 |
| The share of the server | ₹24 |

A hard task, only in Premium, costs ₹28 each.

**As the spec has it, Standard would cost up to ₹473,** more than twice its budget: 20 voice minutes and 3 complex tasks a day, here with 50 typed messages and 2 live answers. So the limits have to change with any voice model. This would fit, also for somebody who gives only short commands, which are the dearest voice minutes:

| | Voice minutes a day | Complex tasks a day | Typed messages a day | Live answers a day | Hard tasks a month | Full use costs |
|---|---|---|---|---|---|---|
| Standard | 10 | 1 | 14 | 1 | none | ₹218 of ₹219 |
| Premium | 20 | 3 | 50 | 2 | 6 | ₹644 of ₹659 |

There are two other ways, and all of this is for the owner to decide at Gate 0:

- **A higher price.** It raises the budget by half of what it brings in.
- **Higher limits, with the monthly cost ceiling of 12.7 as the stop.** Hardly anybody uses everything every day. The few who do would then reach the ceiling before the month is over.

The top-up of 100 minutes for ₹99 fits. Its minutes cost ₹28 to ₹42.
