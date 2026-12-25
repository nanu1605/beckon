# Phase 0: results so far

**Date:** 25 December 2026
**This is not the gate report yet.** The right actions, the speeds and the costs were measured from a computer in a data centre in the USA. Two things are still missing, and only the owner can do them. Both are in [step 7 of the guide](../../voice-lab/README.md#7-run-the-test):

1. Listen to a small page on the phone, for five minutes. It shows how the pauses and the Hinglish feel.
2. Paste one line on the server. The lab then measures alone, for half an hour, how quick C is from Mumbai.

After that comes the gate report, and the owner decides.

## In short

- **The suggestion is the backup chain (C), with the voices George for Sterling and Isabella for Vesper.** It is the only one that gets at least 90% right both with single commands and in long conversations. The owner gave both voices 4 of 5 points. In a 20-minute talk a voice minute costs ₹0.32, against ₹2.94 for Qwen and ₹8.36 for Gemini.
- **Its biggest weak point is speed, above all from India.** Close to the AI services, its first word comes 2.1 seconds after the last word of the question, and 2.6 seconds in a long conversation. The target is 1.0. From Mumbai I expect about 3 seconds, because C makes three or four requests for each answer, and each one goes to the USA and back. A ready-made short line before an action, such as "On it, sir", should bring that down to about 2.
- **Now and then it says that something is done and has done nothing.** This happened with 6 of about 1,000 single commands, though with none of the last 460. By the spec it must never happen (7.6), so Phase 2 has to solve this first.
- **Gemini Live (B) is by far the fastest, but far too expensive.** Ten voice minutes a day would cost more than Premium brings in.
- **Qwen (A) is not reliable enough.** From the second command of a conversation on, it often says that something is done and does nothing.
- **The plans have to get smaller, whichever model is chosen.** With C, Standard could have 10 voice minutes and 1 complex task a day instead of 20 and 3, and Premium 20 and 3 instead of 40 and 8. The other ways are a higher price, or higher daily limits with a cap for the whole month.

## What the owner decides at Gate 0

1. **The voice model.** Suggested: C, if its pause is good enough for the owner. The small page asks which of three pauses still is. The long one is C from Mumbai as it is now, and the middle one is C with the short line of point 7. If only the short one is good enough, none of the three models fits.
2. **The two voices.** Suggested: George for Sterling and Isabella for Vesper. Four of HeyGen's women got 5 points for Vesper and cost only a little more, but begin later.
3. **The plan limits.** Suggested: the two lines in bold under "What this means for the plans".
4. **The free trial.** Suggested: 7 days with the daily limits of Standard. Somebody who uses all of it costs about ₹45.
5. **The top-up.** Suggested: 100 minutes for ₹99, valid for 90 days, as in the spec.
6. **A slower target.** The spec wants the first word after 1.0 second, and C does not reach that anywhere. Suggested: 2.5 seconds from the last word ([decision 1](../spec-review.md)).
7. **How C gets quicker from India.** Suggested: first the ready-made short line. Only if that is not enough, a small second server in the USA ([decision 20](../spec-review.md)).
8. **What takes over when C fails.** Suggested: the same three steps at a second company ([decision 19](../spec-review.md)).

## Results

The owner's recordings were played to the real services: 99 sentences from a quiet room and 19 with music. All three models got the same rules and the same 40 actions: the 36 of the spec and 4 helpers, for example Undo.

| | A: Qwen | B: Gemini Live 1 | C: Backup chain | Target |
|---|---|---|---|---|
| Right action, single commands in a quiet room | 91 of 99 (91%) | 87 of 99 (87%) | **94 of 99 (94%)** | 90% |
| Right action, the five most used kinds of them | 33 of 35 (94%) | 30 of 35 (85%) | **35 of 35 (100%)** | 95% |
| Right action, ten commands in one conversation | **53 of 87 (60%)** | 79 of 87 (90%) | **82 of 87 (94%)** | 90% |
| In these conversations: an action was needed and nothing was done | 31 of 67 | 1 of 67 | 2 of 67 | no target |
| Right action, single commands with music | 18 of 19 | 19 of 19 | 19 of 19 | no target |
| Small talk that started an action, alone and in one conversation | 0 of 20 | 1 of 20 | 0 of 20 | at most 2% |
| First action, single commands | 1.8 / 2.6 s | **0.7 / 1.8 s** | 1.4 / 2.0 s | 1.2 s |
| First word, single commands | 2.9 / 4.9 s | **1.0 / 1.8 s** | 2.1 / 3.1 s | 1.0 / 1.8 s |
| Stops when it is interrupted | 0.31 s | not known, because the test tool stops the sound itself | at once | 0.3 s |
| Ready to listen | 3.1 s | 0.3 s | at once | 0.3 s |
| A voice minute, single commands | ₹2.51 | ₹7.44 | **₹0.29** | no target |
| A voice minute, ten commands in one conversation | ₹2.80 | ₹9.25 | **₹0.40** | no target |
| A voice minute, 5-minute chat | ₹1.34 | ₹5.28 | **₹0.28** | no target |
| A voice minute, 20-minute talk | ₹2.94 | ₹8.36 | **₹0.32** | no target |
| Best voices: Sterling, Vesper | not rated | 5, 5 | 4, 4 (Vesper 5 with HeyGen) | 4 |
| 30 minutes without a break | 160 answers. The conversation broke off once | 161 answers. The last two broke off | **128 answers, none lost** | no target |

- **C's single commands were measured last, with George's voice.** With Isabella 91 of 99 were right a little earlier. For the five most used kinds, C is just about at its target of 95%: 100% here, and 97%, 95% and 92% in the three tests before. The conversations of ten commands, the 5-minute chat and the 20-minute talk were measured shortly before the last small changes, the chat and the talk with Isabella's voice.
- **How to read the times.** Half of the answers came within the first time, and 95 of 100 within the second. The clock starts at the last word, so the times include the 0.6 seconds of silence that the app waits to be sure that you have finished. Counted from the end of that wait, C acts after 0.8 seconds and speaks after 1.5. Which of the two the targets mean is for the owner to decide ([decision 1](../spec-review.md)). With the second one C reaches the target for the first action. It misses the target for the first word with both.
- **In a long conversation C's first word comes later,** after 2.6 seconds in the 30 minutes without a break. There it hardly ever says a word before the action is done. The action itself comes as quickly as with single commands.
- **With push-to-talk** there is no wait. That saves C only 0.1 to 0.3 seconds, because it uses the wait to write down the words. 96 of 99 commands were right.
- The same model gives different answers from run to run. A difference of two or three commands means nothing.
- For each model, about 20 of the 99 answers can only be judged by a person. They count as right until then.
- Some of C's answers had to wait, because the test account holds little money: 9 of 99 single commands and 5 of the 128 answers in the 30 minutes. They do not count for the times.
- Six of the owner's recordings went to Google while the key was still on the free level, where Google may use what it is sent. All others were sent after billing was on.

## The delay from India

All these speeds were measured close to the AI services. From Mumbai, each request to them has to go to the USA and back, about 0.22 seconds every time. To see what that does to C, 50 of the commands were played again with this delay added.

| C, the same 50 commands | First action | First word |
|---|---|---|
| Close to the AI services | 1.4 s | 1.8 s |
| Server in Mumbai (estimate) | 1.9 s | 2.8 s |
| Server in Mumbai, with a ready-made short line (worked out) | 1.9 s | 2.0 s |
| Voice on a second server in the USA (estimate) | 1.6 s | 2.1 s |

- **Why Mumbai is slow for C:** it writes down the words, thinks, often thinks again after an action, and then speaks. Each of these is a request of its own, and one waits for the other.
- **A ready-made short line helps most.** The spec wants "On it, sir" before slower actions (7.7). C says such a line in about half of the single commands, but hardly ever in a long conversation. Beckon could play a line that was recorded beforehand as soon as an action starts. That needs no request and costs nothing. It helps with commands, not with questions, and it must never say "done". It has not been tried yet.
- **A second server in the USA** would save about two of the long distances. It costs very roughly ₹500 to ₹1,000 a month, and Standard would then have about 5 to 13 typed messages a day less. It would also change the spec, which wants one server program that is not split (12.1).
- **These are middle values and estimates.** Played a second time, they differed by up to 0.3 seconds: from Mumbai the first word then came after 3.1. The real figures from there can be a little lower or clearly higher, because it cannot be seen from here how OpenRouter reaches its services from India. The [test on the server](../../voice-lab/README.md#7-run-the-test) will show that.
- **All of it may become a little quicker.** OpenRouter says that it makes extra checks while an account holds less than about $10, and that these slow down every request. That was so in all these tests.
- **B has this delay too.** In three exchanges its first word came after 1.8 to 2.1 seconds. **A does not,** because its service is in Singapore, close to Mumbai.

## The voices

The owner rated 30 voices in two rounds, without knowing which was which. Four points are the target. Two numbers mean that a voice was rated in both rounds.

| Speaks with | Sterling | Vesper | The voice alone, for a minute of speech |
|---|---|---|---|
| **C with Kokoro, one voice for both languages** | **George 4**, Daniel 3 | **Isabella 4**, Alice 1 | ₹0.08 in English, ₹0.28 in Hindi and Hinglish |
| C with Kokoro, another person for Hindi | George 4 and 2, Daniel 4 and 1, Fable 2 | Alice 1, Isabella 1, Emma 1 | ₹0.07 |
| C with HeyGen Voice Turbo | not tried | Tabitha, Felicity, Iona and Elowen **5**, Cecily **4**, Nadine 2 | ₹0.32 in English, ₹0.28 in Hindi and Hinglish |
| C with Google's Gemini 3.8 Flash-Lite | Schedar **5**, Charon **5**, Iapetus 3 | Vindemiatrix **5** and 3, Sulafat **4** | ₹1.67 (from 1 January 2027) |
| B, Gemini Live 1 | tutor-8 **5**, training-1 **4**, tutor-9 3 | csagent-4 **5**, advisor-4 **4**, tutor-12 3 | part of B |

The last column is the price of speaking only. A whole voice minute also holds what the customer says, and the cost of writing it down and thinking. Three more voices for C, made by Qwen, got 1 to 3 points. The voices of A itself were not rated.

- **George and Isabella are the cheapest voices that reach the target.** Their licence allows commercial use. Two companies run them, DeepInfra for English and Together for Hindi and Hinglish. According to OpenRouter, neither keeps what it is sent.
- **HeyGen would give Vesper 5 points.** A whole voice minute would then cost ₹0.37 to ₹0.42 instead of ₹0.28 to ₹0.40. Premium would still fit, and Standard with 19 typed messages a day instead of 25. But its voice begins about 0.3 seconds later in English, and speed is C's weak point. HeyGen also keeps the text that is read aloud, and its terms still have to be read.
- **Google's voices cost too much.** A whole voice minute would cost about ₹1.40.
- **Points from the two rounds cannot be compared.** Three voices were played in both rounds with the same recordings, and each got 2 or 3 points less the second time. George and Isabella, each with one voice for both languages, got their 4 points in the second round. B's voices were only in the first.

## What was improved in C

C became quicker and much cheaper during the test. Its first action came after 2.0 seconds at first and now comes after 1.4. A voice minute cost about ₹1.50 and now costs ₹0.28 to ₹0.40, mostly because George and Isabella cost far less than Google's voice. Over music, C still needs 1.9 seconds.

**It now nearly always answers in the language of the question.** After a few Hindi sentences, C had stayed in Hindi: in the 20-minute talk it answered 18 of 38 English sentences that way. Now it is told the language of each sentence. Since then none of the single English commands got a Hindi answer, and in the conversations of ten commands it was 4 of 33.

**It no longer answers in Gujarati or Punjabi.** Two of the owner's 61 Hindi and Hinglish sentences were nearly always written down in the letters of these languages. C then often answered in them, and George and Isabella cannot speak them. Now the letters are turned into Hindi ones.

How each change works is in [decision 0002](../decisions/0002-phase-0-working-choices.md).

## What stands out

**Qwen says that it did something, and did nothing.** "I've set a reminder for you to call the bank at 4 PM" came without a reminder. With 16 actions instead of 40 and a clearer rule it got 34 of 38 everyday commands right, against 17 before. In all four mistakes it claimed something that it had not done.

**C does this too, but rarely.** Six times it said that a song was paused, a text was typed or the volume was lower, and nothing had been done. Once it announced two files and then made none. Now and then it also says "done" a moment before the PC has confirmed it. With C the server has the text of every sentence before it is spoken, so a check could be built there. This has not been tried yet.

**C also guesses now and then without looking, and that is not harmless.** Once it said that no reminder was set for today, while there were two. Twice it noted a car service for the 15th of every month, although only "the 15th" had been said. Its other mistakes are milder: it asks back instead of acting, or looks something up first and then stops.

**Two things need a rule in Phase 2.** Asked for a joke, C twice made one at the expense of wives. And once it refused to remember a PIN, as it should, but offered to write it into a note.

**Hindi and Hinglish.** C answers 49 of 54 Hindi and Hinglish commands in the same language. Of the same 54, Gemini does so with 28 and Qwen with 14. About one answer in seven begins with an English sentence, such as "I'll do both", and goes on in Hindi. How natural that sounds is for the owner to say.

**Gemini would not get much cheaper.** With a shorter list of actions, a 20-minute talk would cost only about 6% less.

## What this means for the plans

By the profit rule, a Standard customer who uses everything may cost at most ₹219 a month, and a Premium customer ₹659. The spec has ₹224 and ₹673, because it counted a payment fee of 2%. A card that renews by itself costs 2.9%, and GST on top.

| Every day for a month | Costs |
|---|---|
| 10 voice minutes with C | ₹88 to ₹127. With Qwen it would be ₹423 to ₹931, with Gemini at least ₹1,585 |
| One complex task | ₹35 |
| 10 typed messages | ₹6 |
| One live answer from the web | ₹16 |
| The share of the server | ₹24 |

A hard task, only in Premium, costs about ₹28.

**Only the voice minutes rest on measurements.** The typed messages are worked out from spoken ones, and Phase 2 measures them. Tasks and live answers are estimates until Phase 2 and Gate 4.

**What the spec promises does not fit.** The lines in bold would fit with 100 paying customers:

| | Voice minutes a day | Complex tasks a day | Typed messages a day | Live answers a day | Hard tasks a month | Full use costs (allowed) |
|---|---|---|---|---|---|---|
| Standard in the spec | 20 | 3 | 300 | no limit, counted as 2 | none | ₹594 (₹219) |
| **Standard that fits** | 10 | 1 | 25 | 1 | none | ₹217 (₹219) |
| Premium in the spec | 40 | 8 | 300 | no limit, counted as 4 | 30 | ₹1,911 (₹659) |
| **Premium that fits** | 20 | 3 | 50 | 2 | 7 | ₹645 (₹659) |

These sums use ₹0.40 for a voice minute, the dearest of C's four figures in the table, and include OpenRouter's fee of 5.5%. In the 30 minutes without a break it was ₹0.43, because the test tool sends the whole conversation again for every answer. Beckon will shorten long conversations (8.4).

**Standard fits only just, and only with enough customers.** All customers share the server, here counted with ₹2,400 a month, the usual price for its size. The owner's own bill should replace that. Standard fits from about 92 paying customers on, and Premium from about 63. With 50 customers, full use would cost ₹241 and ₹669. Nearly everything is paid in dollars: at ₹94 for a dollar instead of ₹93, Standard no longer fits. Two costs are not counted yet, the bank's charge for paying in dollars and GST on services from abroad. The CA should look at both.

**The money can also be divided in another way.** One complex task a day costs as much as about 3 voice minutes or 60 typed messages a day. So Standard would also fit with 12 voice minutes, no complex task, 45 typed messages and 1 live answer. Or with 10 voice minutes, 1 complex task, 55 typed messages and no live answer. Typed messages matter: they are what a customer has left when the voice minutes of the day are used up (8.9). [Decision 5](../spec-review.md) suggested 50 a day. With one live answer a day, only 25 fit.

**The free trial** can have the same daily limits as Standard: 10 voice minutes, 1 complex task, 25 typed messages and 1 live answer. Somebody who uses everything for the 7 days then costs about ₹45. By the rule of the spec it would be 5 voice minutes, half of Standard's (6.6), and cost about ₹30. But the spec also names 10 as the goal. [Decision 6](../spec-review.md) suggested 2 complex tasks and 50 typed messages, which would now be more than Standard has.

**The top-up can stay as it is: 100 minutes for ₹99, valid for 90 days.** The spec allows 100 minutes as long as a voice minute costs at most ₹0.65, and C stays well below that. The 100 minutes cost ₹29 to ₹42. With Qwen they would cost at least ₹141 and with Gemini at least ₹528, more than the customer pays.

**A hard task** would often be stopped before its end, because the spec stops one at ₹20 (9.4). That limit would have to go up, or a cheaper model be found ([decision 2](../spec-review.md)).

**There are two other ways:**

- **A higher price.** Every ₹100 more a month raises the budget by ₹44. What the spec promises would need about ₹1,350 a month for Standard and ₹4,350 for Premium.
- **Higher limits, with a monthly stop.** The spec already has a cost ceiling for each customer (12.7). Whoever reaches it has no voice and no complex tasks until the next billing date. This would change what was agreed, because the limits themselves have to fit the budget (6.6). How many customers would reach the ceiling is not known.

The numbers and their sources are in `voice-lab/limits.json`, and the prices of the models and of the dollar in `voice-lab/prices.json`.

## What comes with choosing C

- **A slower target.** C's first word misses the target of 1.0 seconds however it is counted. Phase 2 ends only when the speed targets are met (19.1). So choosing C also means a slower target, see point 6 above.
- **It needs a replacement of its own.** In the spec, C takes over when the main voice fails. If it becomes the main voice, something else has to take over from it ([decision 19](../spec-review.md)).
- **Everything goes through one company.** Voice, typed chat and the planners would all run through OpenRouter. It is paid in advance. When little money is left in the account, customers have to wait for their answers.
- **The Hindi of George and Isabella depends on one company.** Only Together can let these voices speak Hindi. If it stops, Beckon needs other voices for Hindi.
- **Students.** Google allows its models only in products for people of 18 or older. That does not touch George and Isabella. But it touches B, Google's voices, and Premium's hard tasks, which use a Google model ([decision 18](../spec-review.md)).
- **Not known yet:** how many customers can talk to C at the same time. The spec's first goal is 100 (12.12).
