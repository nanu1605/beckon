# 0018: Longer tasks in the plans, and who plans the hard ones

**Date:** 1 January 2027
**Decided by:** the owner

The owner has agreed with all three suggestions of the [guide for Phase 4](../guide-phase-4.md). Gate 4 itself is still open: the owner tries the five examples with their own files first.

| | Until now | From now on |
|---|---|---|
| Standard and the free trial: longer tasks a day | 1 | **2** |
| Premium: longer tasks a day | 3 | **8** |
| Premium: hard tasks a month | 7 | **30** |
| The planner for hard tasks | Gemini 3.8 Flash from Google, in the specification | **GPT-6.1 Terra at Microsoft** |
| The limits for one task | 25 steps, ₹3 and 10 minutes. For a hard one 40 steps, ₹20 and 15 minutes | They stay |

Standard and the trial still have no hard tasks. All other limits stay as in [decision 0004](0004-gate-0-the-voice.md).

## Why it can be more

At Gate 0, the cost of a task was a guess. Now it is measured with the real models: ₹0.21 for an everyday task in place of ₹1.18, and ₹2 to ₹6 for a hard one in place of ₹28.

What a customer costs in a month who uses up all tasks every day:

| | With the old limits and the guess | With the new limits, if every fifth task is a report from the web |
|---|---|---|
| Standard | ₹35 | ₹37 |
| Premium | ₹305 | ₹271 |

So the profit rule (6.6) holds as it did at Gate 0. A report costs about ten times as much as another everyday task. Whoever wants nothing but reports costs more than this, and the ceiling for each customer and month (12.7) has to stop that. It comes in Phase 6, before anything is sold.

## What this changes

- **3.2, 6.6 and 21, and decision 0004:** the numbers of tasks above. Premium is back at the numbers of the specification, and Standard has 2 where it says 3.
- **3.3, 9.1 and 22:** the stronger planner. GPT-6.1 Terra did all five tasks of the comparison within ₹3, and Gemini two. Microsoft keeps nothing of what it gets ([decision 0017](0017-phase-4-working-choices.md)).
- **9.4:** nothing. Its limits are confirmed.
- **9.3:** nothing. What counts as a hard task was not asked, and stays as it is.
- This settles what was still open of decision 2 in the [spec review](../spec-review.md).

The limits are rows in the database (`server/migrations/0008_task_limits.sql`). The test server gives its users 20 longer tasks a day, as before.
