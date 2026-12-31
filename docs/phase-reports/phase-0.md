# Phase 0, the voice test: report for Gate 0

**Date:** 25 December 2026. Your points for the new voices were added on 26 December.
**Decided by the owner on 26 December 2026:** all seven points as suggested, with the voices Bram and Tabitha ([decision 0004](../decisions/0004-gate-0-the-voice.md)). A second check on the same day found four statements that were too rosy or unclear. They are marked with **Corrected**.
**Changed later on the same day:** HeyGen has answered, and the voices are George for Sterling and Isabella for Vesper for good ([decision 0010](../decisions/0010-the-voices.md)). What this report says about HeyGen's voices is no longer of interest. The prices and limits stay.

## The result in short

**I suggest C, the backup chain, in its improved form.** As the three models were first tested, none of them passed:

- **A (Qwen)** often says that it did something and did nothing. You gave its Hinglish 1 of 5 points.
- **B (Gemini Live)** is quick and sounds best: 5 of 5. But ten minutes a day would cost more each month than Premium brings in.
- **C (the backup chain)** does the right thing most often and costs little. But from your server its first word came only after 3 seconds, and you gave its Hinglish 2 points.

**So I improved C on its two weak points.** It has new voices. And after about 1 second it says a short word, such as "जी, sir", while it works out the rest. The answer itself still takes about 3 seconds from Mumbai, as before.

**Then you listened to it.** Six of the seven new voices got 5 points from you, and one got 4. The pause is now quick enough for you. So the improved C is the only one that sounds good enough to you, does the right thing often enough and is cheap enough. Only its actions still come later than the spec wants (point 6).

| | A: Qwen | B: Gemini Live | C, first version | C, improved |
|---|---|---|---|---|
| Your points for its Hinglish | 1 | 5 | 2 and 2 | 5, one voice 4 |
| First sound, from Mumbai | not measured | about 2 s, three answers | 3.0 s, on your server | 1.0 s, with a copied delay |
| The answer itself, from Mumbai | not measured | the same | the same | about 3 s, with a copied delay |
| Right action, single commands | 91% | 87% | 94% | 94% |
| Right action, ten commands in one conversation | 60% | 90% | 94% | 95% |
| Ten minutes a day cost, for a month | ₹423 to ₹931 | ₹1,585 to ₹2,776 | ₹82 to ₹127 | ₹123 to ₹146 |

"With a copied delay" means: I measured the improved C on a test computer, where every request had to wait as long as the way from Mumbai to the USA and back takes. Your server has not measured it yet. There, the answer may come about 0.3 seconds later.

## What is left for you

Nothing. The letter to HeyGen has been sent and answered.

## What you decided

1. **The voice model.** Suggested: the improved C, for the reasons above.
2. **The two voices.** Three men and three women have 5 points: Bram, Soren and Simon (Sterling 1, 2 and 3 on the page), and Tabitha, Felicity and Iona (Vesper 1, 2 and 3). Suggested: Bram and Tabitha, because everything was measured with these two.

   **Corrected: the choice is final only when HeyGen, the company that makes these voices, has agreed in writing.** I had written that its rules allow a paid product. That is true only for those who pay HeyGen itself. All points are in the [list of licences](../licences.md#heygens-rules), and the main ones are:

   - **Selling.** Beckon pays OpenRouter, and the rules do not say whether that counts. If it does not, we open an account at HeyGen and keep the voices. I check its price first.
   - **Topics.** The rules forbid speech about politics, and these ready-made voices may not speak about religion either. But customers will ask Beckon about the news, elections and festivals. If HeyGen says no to that, I look for other voices.
   - **Data.** HeyGen may train its models with the texts, unless one objects. The letter objects.

   Phase 1 can begin without the answer, because it builds the server, the sign-in and the first windows. Phase 2 builds the voice and needs it. Other voices that might be good enough cost almost four times as much. A whole voice minute would then cost about ₹1.08 instead of ₹0.44, both with OpenRouter's fee, and Standard could have only about 4 voice minutes a day. So points 3, 4 and 5 would have to be decided again.
3. **The plan limits.** Suggested, with the numbers of the spec in brackets:

   | | Voice minutes a day | Typed messages a day | Live answers a day | Complex tasks a day | Hard tasks a month |
   |---|---|---|---|---|---|
   | Standard | 10 (20) | 15 (300) | 1 (no limit) | 1 (3) | none |
   | Premium | 20 (40) | 50 (300) | 2 (no limit) | 3 (8) | 7 (30) |

   A *voice minute* is 60 seconds of speech, the customer's and Beckon's together. Ten of them are about 50 questions with their answers. A *live answer* needs the web, such as the weather. A *complex task* takes several steps, such as reading three PDFs and writing a summary. A *hard task* is a very big one, for a stronger model.

   The spec's numbers would cost almost three times what your profit rule allows, even with C. But this is little for a customer: when the 10 voice minutes are used up, Standard has only 15 typed messages left for that day. Other ways to divide the money are [below](#what-each-model-would-mean-for-the-plans).

   **Corrected: these limits only just fit your profit rule.** They need about 94 paying customers, who share the server, and a dollar that costs no more than about ₹93. The voice minutes rest on measurements. The typed messages, the live answers and the tasks are still estimates, so you see them again with real costs at Gates 4 and 6.
4. **The free trial.** Suggested: 7 days with the daily limits of Standard. Somebody who uses all of it costs about ₹45. By the rule of the spec it would be only 5 voice minutes a day, and about ₹30.
5. **The top-up.** Suggested: 100 minutes for ₹99, valid for 90 days, as in the spec. The minutes cost you ₹41 to ₹49.
6. **The speed targets.** From Mumbai, C acts after 1.9 seconds. The spec wants 1.2, and the finished command after 1.5. So I suggest other targets, for half of the answers and counted from your last word: 1 second to the first sound, 2 seconds to the action, and 4 seconds to the answer itself. **Corrected:** I had written that C can reach them. It just misses the first one, with 1.01 to 1.05 seconds, and it only just reaches the second, with 1.9 to 2.0. Both were taken at the server, and the way to the customer's PC comes on top. Phase 2 has to make up for that.
7. **What takes over when C fails.** C works in three steps: it writes down the words, thinks and speaks. All three go through one company, OpenRouter, and so do typed chat and complex tasks. If it fails, everything stops. Suggested: the same three steps at a second company, and typed chat if that fails too ([decision 19](../spec-review.md)). **Corrected:** so typed chat needs a second company as well. Beckon would then speak with George or Isabella, because only HeyGen has the new voices.

The rest is for looking things up.

## All results against the targets

**How to read it.** "1.0 / 1.8 s" means: half of the answers came within 1.0 seconds, and 95 of 100 within 1.8. The clock starts at your last word. So the 0.6 seconds are included in which the app waits to be sure that you have finished. **Bold** means: on target.

| | Target | A: Qwen | B: Gemini Live | C, first version | C, improved |
|---|---|---|---|---|---|
| First sound, close to the AI services | 1.0 / 1.8 s | 2.9 / 4.9 s | **1.0 / 1.8 s** | 2.1 / 3.1 s | **0.8 / 1.4 s** |
| First sound, from Mumbai | 1.0 / 1.8 s | not measured | 1.8 to 2.1 s, three answers | 3.0 / 4.4 s, your server | 1.0 / 1.8 s, copied delay |
| The answer itself, close to the services | none | as above | as above | as above | 2.6 / 4.0 s |
| The answer itself, from Mumbai | none | as above | as above | as above | 3.1 / 5.0 s, copied delay |
| First action, close to the services | 1.2 s | 1.8 / 2.6 s | **0.7 / 1.8 s** | 1.4 / 2.0 s | 1.5 / 2.1 s |
| First action, from Mumbai | 1.2 s | not measured | not measured | 1.8 / 2.6 s, your server | 1.9 / 2.4 s, copied delay |
| Stops when you interrupt it | 0.3 s | 0.31 s | not known | **at once** | at once by its design, not measured again |
| Right action, single commands | 90% | **91%** | 87% | **94%** | **94%** |
| The five most used kinds of them | 95% | 94% | 85% | **100%** | 97% and 94%, in two tests |
| Ten commands in one conversation | 90% | 60% | **90%** | **94%** | **95%** |
| Commands with music | none | 18 of 19 | 19 of 19 | 19 of 19 | 19 of 19 |
| Small talk that started an action | at most 2% | **0 of 20** | 1 of 20 | **0 of 20** | **0 of 20** |
| Hinglish, your points | 4 | 1 | **5** | 2 and 2 | **5**, one voice **4** |
| Voices, your points: Sterling, Vesper | 4 | not rated | **5, 5** | **4, 4** | **5, 5** |
| A voice minute, ten commands | none | ₹2.80 | ₹9.25 | ₹0.40 | ₹0.42 |
| A voice minute, 5-minute chat | none | ₹1.34 | ₹5.28 | ₹0.28 | ₹0.39 |
| A voice minute, 20-minute talk | none | ₹2.94 | ₹8.36 | ₹0.32, on your server ₹0.26 | ₹0.42 |
| 30 minutes without a break | none | 160 answers, broke off once | 161 answers, the last two broke off | 128 answers, none lost | not repeated. In 20 minutes, 82 answers and none lost |

- **How it was measured.** Your own recordings were played to the real services: about 100 commands from a quiet room, most of them again in conversations of ten, and 19 with music. In the chat and in the 20-minute talk a computer voice asked, also on your server. You heard three clips of A, three of B and seven of C. After that you heard seven of the improved C, one for each new voice, and gave each voice one number for how natural it sounds, above all in Hinglish. That number stands in both rows. After the last measurement I corrected a few rare cases in C, which do not touch these figures.
- **The times are from a quiet room.** With music the improved C needs longer: 1.2 / 2.2 s to the first sound. And only for A my test computer in the USA was not close, because its service is in Singapore.
- **"Copied delay"** means that every request had to wait here as long as the way from Mumbai to the USA and back takes. I checked this copy against your server with the same 20-minute talk of the first C. Its first word came after 2.7 seconds here and 3.0 there, and its first action after 2.0 here and 1.8 there. So the answer of the improved C may come about 0.3 seconds later than this table says.
- **About 20 of 100 answers can only be judged by a person,** for each model. They count as right until then.
- **Cost so far:** about $21 for the AI services, of the $25 that the spec planned. In the last measurement, OpenRouter's bill was 7 percent above the lab's own sums. Most of that is for the ready-made phrases, which are paid for once at each start of the program.
- The [first results](phase-0-first-results.md) have the details for A, B and the first C.

## What I changed in C

- **It says a short word first.** As soon as C knows your words, it plays a ready-made phrase that fits: "जी, sir" for a simple request, "One moment, sir" for a question. When it has to look something up, "I'm checking now" follows. Before something risky, or something that Beckon cannot do, it says "One moment, sir" and not yes. The phrases are spoken once and kept, so they cost nothing after that.
- **It has new voices.** They come from HeyGen. In your second round, four of its women got 5 points as short samples. In real answers, three of them got 5 again, and of the four men Bram, Soren and Simon got 5 and Gareth 4.
- **It says "done" only together with the action,** and you hear it only if the action has worked.
- **Its Hindi is better.** It nearly always answers Hindi in Hindi, also when it says no. Vesper speaks of herself as a woman and Sterling as a man. "Sir" comes once in an answer and not three times.

## Is the way through Mumbai fast enough?

**The first sound: almost, after 1.01 to 1.05 seconds instead of 1.0.** The action: no, after 1.9 seconds instead of 1.2. The answer itself needs the ready-made words to bridge the wait.

Each step of C is a request to the USA: write down your words, think, speak. The way there and back adds half a second to one second in all. These times are taken at the server. The way to the customer's PC and back is not in them, so there everything comes a little later.

**A direct connection from the customer's PC would not help.** That PC is in India too, so the way to the USA is just as long. And the key for the AI services may never be inside the app.

**A small second server in the USA** ([decision 20](../spec-review.md)) would make the answer about half a second quicker. It costs roughly ₹500 to ₹1,000 a month, and Standard would then have only 1 to 9 typed messages a day. It can be added later, without a change in the apps. The pause is quick enough for you as it is, so I would do it only if the testers find C too slow.

## What each model would mean for the plans

By your profit rule, a customer who uses everything may cost at most half of what is left of the price: ₹219 a month in Standard and ₹659 in Premium.

| | A: Qwen | B: Gemini Live | C improved |
|---|---|---|---|
| Voice minutes a day that fit into Standard | 2 to 4, with 15 typed messages and nothing else | about 1, with 15 typed messages and nothing else | 10, with the other limits suggested above |
| Voice minutes a day that fit into Premium | 6 to 14, with 50 typed messages and nothing else | 2 to 3, with 50 typed messages and nothing else | 20, with the other limits suggested above |
| The suggested Standard would cost you | ₹509 to ₹1,015 | ₹1,669 to ₹2,860 | **₹218** (allowed: ₹219) |
| The suggested Premium would cost you | ₹1,240 to ₹2,253 | ₹3,560 to ₹5,942 | **₹658** (allowed: ₹659) |
| Standard would need this price a month | ₹1,160 to ₹2,310 | ₹3,800 to ₹6,500 | ₹499, as planned |

With C, the ₹218 for Standard are about ₹133 for the voice minutes (10 a day at ₹0.42, and the 5.5 percent that OpenRouter takes for paying in), ₹35 for the complex task, ₹24 for the server, ₹16 for the live answer and ₹9 for the typed messages.

- **It fits only just.** I counted ₹0.42 for a voice minute, the dearest of the three sessions in the spec, 100 paying customers, who share ₹2,400 a month for the server, and ₹93 for a dollar. Your own commands cost ₹0.43 to ₹0.46 a minute. At ₹0.46, Standard would cost ₹230 and Premium ₹683. It is also too much with fewer than about 94 customers, or at ₹94 for a dollar. The spec then stops the voice of a customer who uses everything before the end of the month (12.7).
- **Two costs are not counted yet:** the bank's fee for paying in dollars, and GST on services from abroad. Your CA should look at both.
- **Only the voice minutes rest on measurements.** Typed messages are worked out from spoken ones. Tasks and live answers are estimates until Phase 2 and Gate 4.
- **You can divide the money in another way.** Standard could also have 12 voice minutes, no complex task, 30 typed messages and 1 live answer. Or 10 voice minutes, 1 complex task, 40 typed messages and no live answer. For Premium, the order in the spec would give 10 hard tasks a month and no complex task.
- **Or you can raise the price.** Every ₹100 more a month gives ₹44 more to spend on the customer.
- The [first results](phase-0-first-results.md#what-this-means-for-the-plans) explain the sums, and `voice-lab/limits.json` holds the numbers.

## What is not solved yet

- **C still gets about 6 of 100 commands wrong.** In about half of these it asks back or looks something up instead of acting. In the others it does something else than you asked. In each of the last three tests it set a reminder for the medicine, although you had not said when.
- **Now and then it says something untrue.** In the last measurement this happened at least three times in 417 answers. Twice it said that a picture was open in Paint, and it was not. Once it said that a routine did not exist, without having looked. By the spec that must never happen (7.6). Phase 2 has to add a check before a sentence is spoken.
- **When C cannot do something, it talks too long.** Now and then it also offers something that Beckon cannot do either.
- **Once it kept everybody waiting.** In about 1,800 answers there was one interruption of 10 to 20 seconds. It hit all four conversations that ran at that moment. Beckon should then ask a second company by itself after a few seconds.

## What was not tested

The first two points can't be done on the owner's server any more. The voice test was removed from it on 31 December 2026, and its results were saved first.

- **You have not talked to C yourself yet.** If you want to, first give your server the newest version, with `git pull` and the last command of [step 4](../../voice-lab/README.md#4-start-the-lab) of the guide. Then do steps 5 and 6.
- **The improved C on your server.** One line there would show its real speed from Mumbai ([step 7](../../voice-lab/README.md#7-run-the-test)). I don't need it for the decision.
- **How many customers can talk to C at the same time.** The spec's first goal is 100 (12.12).
