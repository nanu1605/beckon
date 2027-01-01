# 0004: Gate 0, the voice of Beckon

**Date:** 26 December 2026
**Decided by:** the owner

The voice test is finished, and the owner agreed with all seven suggestions of the [report for Gate 0](../phase-reports/phase-0.md). Phase 1 begins.

| | Decision |
|---|---|
| Voice model | The improved backup chain, candidate C. Microsoft's MAI-Transcribe 2.5 writes down the words, DeepSeek V4.1 Flash thinks, and HeyGen Voice Turbo speaks, all three through OpenRouter. A short ready-made phrase comes first |
| Voices | Bram for Sterling and Tabitha for Vesper. **Provisional:** HeyGen first has to agree in writing to the open points of [its rules](../licences.md#heygens-rules). Phase 2 needs that, Phase 1 does not. Other voices would cost more, and then the limits, the trial and the top-up have to be decided again |
| Free trial | 7 days with the daily limits of Standard, without hard tasks |
| Top-up | 100 voice minutes for ₹99, valid for 90 days |
| Speed targets | For half of the answers, counted from the user's last word: 1 second to the first sound, 2 seconds to the action, 4 seconds to the answer itself. Measured so far, at the server and with a copied delay: 1.01 to 1.05, 1.9 to 2.0 and 2.9 to 3.1 seconds. The way to the customer's PC comes on top, so Phase 2 has to win a little time |
| When C fails | The same three steps at a second company, with George and Isabella as voices. If that fails too, typed chat. Typed chat and the planners go through OpenRouter as well, so they also need a second company, with an account outside OpenRouter |
| Second server in the USA | Not now. It can be added later without a change in the apps |

| | Standard | Premium |
|---|---|---|
| Voice minutes a day | 10 | 20 |
| Typed messages a day | 15 | 50 |
| Live answers a day | 1 | 2 |
| Complex tasks a day | 1 | 3 |
| Hard tasks a month | none | 7 |

These numbers are settings and never stand in the code (5.4). They only just fit the profit rule: from about 94 paying customers on, and while a dollar costs no more than about ₹93. Gate 4 looks at the tasks again with measured costs, and Gate 6 at the typed messages (21).

## What this changes in the specification

Where this decision and the specification differ, this decision counts.

| Section | The specification says | From now on |
|---|---|---|
| 3.2, 6.6, 8.9, 21 | 20 and 40 voice minutes, 3 and 8 complex tasks and 300 typed messages a day, 30 hard tasks a month, and a trial with 10 voice minutes a day | The limits above. New is a limit for live answers |
| 3.2, 3.3 | Qwen3.8 Omni Flash Realtime is the voice of both plans | The improved backup chain |
| 8.7 | The backup chain takes over when the voice model fails | The backup chain is the voice model, and its replacement runs at a second company. The rule "over 4 seconds for three turns in a row" needs a new number in Phase 2, because the answer itself takes 3 to 5 seconds |
| 8.8 | 1.0 second to the first sound, and 1.5 seconds until a simple command is done | The first sound stays at 1.0 second and may be a ready-made phrase. The action has 2 seconds, and the answer 4 |

*Later the same day:* HeyGen answered, and the owner chose George for Sterling and Isabella for Vesper for good ([decision 0010](0010-the-voices.md)). So Kokoro speaks instead of HeyGen Voice Turbo, also through OpenRouter. Everything else on this page stays.

*At Gate 2,* on 28 December 2026, the first sound came after 1.1 seconds on the owner's PC, and the owner accepted that for now ([decision 0012](0012-gate-2.md)).

*At Gate 4,* on 1 January 2027, the owner raised the numbers of complex and hard tasks, because they cost much less than was assumed ([decision 0018](0018-longer-tasks-in-the-plans.md)).

This settles decisions 1, 3, 4, 5, 6, 19 and 20 of the [spec review](../spec-review.md), and decision 2 as far as the number of hard tasks goes. OpenRouter's answer about Qwen ([decision 0003](0003-qwen-through-openrouter.md)) is no longer needed.
