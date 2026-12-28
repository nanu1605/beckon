# Phase 2, the voice on Windows: report for Gate 2

**Date:** 27 December 2026
**Gate 2:** you have a fluent conversation in English and in Hinglish, and the speed targets are met.
**Decided on 28 December 2026:** you have talked with it, everything works as expected, and Phase 3 begins ([decision 0012](../decisions/0012-gate-2.md)). What follows is the report as it was before.

## On your PC, 28 December 2026

| What | Target | Seven answers |
|---|---|---|
| Last word to the first sound, for half | 1.0 s | 1.1 s |
| The same, for 19 of 20 | 1.8 s | 1.6 s |
| Last word to the answer itself, for half | 4.0 s | 2.5 s |

About 0.35 seconds of each are the way between your PC and your server, there and back. Inside India, I would expect less than 0.1, and then all targets would be met. Your server now measures this way by itself, and I bring you a solution before Phase 6.

## The result in short

**You can talk with Beckon.** Tap the shortcut or click the orb, ask something in English, Hindi or a mix of both, and Sterling or Vesper answers. You can go on without the shortcut, talk over the answer, hold the shortcut like a walkie-talkie, or type.

**The answer is quick enough. The first sound, mostly "One moment", just misses its target.** Half of the answers should begin within 1 second, and here it took 1.1. The other targets are met: 19 of 20 answers should begin within 1.8 seconds, and it took 1.5. The answer itself may come after 4 seconds, and it came after 2.3. I measured this with the real voice models, from a machine in the USA on which every request had to wait as long as the way from Mumbai to there and back takes. The way between your PC and your server comes on top, so for you everything comes a little later. How quick your own server is, one line in the guide shows. The target for an action, 2 seconds, can only be measured in Phase 3.

**It is not proven on a real PC yet.** I have only a Windows machine at GitHub with a sound card that exists as a program, and a room that is calculated. Whether it hears you well in your room, and whether the conversation feels natural, only you can say. That is what Gate 2 is for.

It still can't do anything on the PC, look something up, or remember something for another day. It says so when you ask. That comes in Phases 3 to 5.

## What is there now

| Part | What it does |
|---|---|
| Listening | Opens the microphone only when you ask for it, and sends only what sounds like speech, also that of other people in the room. After an answer, it listens for 8 more seconds. A held key counts exactly as long as you hold it |
| Interrupting | Gets quieter at the first hint of your voice and stops when it is sure that you are speaking. After a cough, it goes on where it was. It knows afterwards how much you have heard |
| Hearing itself | An echo canceller takes most of what the PC plays out of the microphone, also a film in the background. With a headset, the app notices by itself that there is no echo, and leaves your voice as it is |
| The voices | George for Sterling and Isabella for Vesper, in English, Hindi and Hinglish. Prices, times, phone numbers and units are read as people say them |
| The quick bar | Shows what you say and what the assistant says, Hindi in Roman or in Hindi letters. It has a button for the microphone now |
| The orb | Moves with your real voice and with that of the assistant. It shows when the microphone is open, and when it is switched off |
| The greeting | At the first start of the day a hello, and a word about the disk or the battery if one of them needs attention. Later on the same day one short line. Never while a game or a presentation is running |
| Two more shortcuts | Ctrl + Alt + Shift + M switches the microphone off and on. Ctrl + Alt + Shift + Backspace silences everything. Both can be changed |
| The settings | Character, form of address, greeting, Hindi letters, microphone, loudspeaker, listening after an answer, sounds |
| When a model fails | Each step has a second model or a second provider at OpenRouter, which is asked when the first one is silent for one or two seconds. If all of OpenRouter fails, everything moves to a second company and back again later. You get an email. **This second company needs an account of yours, and it can wait** |
| Counting | Voice minutes, typed messages and the cost of every request, with a ceiling for each day |

## Measured

With the real voice models, from this machine through your server's program to the app's own sound part, which ran on a copy of Windows' sound system. The questions were spoken by computer voices and by your recordings of Phase 0. Every request had to wait as long as from Mumbai.

| What | Target | Result, 32 answers |
|---|---|---|
| Last word to the first sound, for half | 1.0 s | 1.1 s |
| The same, for 19 of 20 | 1.8 s | 1.5 s |
| Last word to the answer itself, for half | 4.0 s | 2.3 s |

The slowest of the 32 began after 1.7 seconds. Now and then it will take longer, because the companies are not always equally quick. A voice minute cost ₹0.27 to ₹0.33, and the limits of the plans count with ₹0.42. Half of the answers have at most 19 words, about 9 seconds.

On GitHub's Windows machine, with the real app, real keys and a sound card that exists as a program, but with a program that only plays the part of the voice models:

| What | Target | Result |
|---|---|---|
| Shortcut to the first sight of the bar | 0.10 s | 0.06 to 0.08 s |
| Shortcut to the short sound that says "I'm listening" | no target | 0.12 to 0.15 s, once 0.34 s |
| Last word to the first sound, without the time that the models take | no target | 0.63 to 0.66 s, of which 0.6 s are the pause that ends a sentence |
| Voice to silence, when somebody talks over the assistant | 0.15 s | 0.10 to 0.14 s with a headset, 0.14 to 0.22 s with a loudspeaker |
| The shortcut that silences everything | no target | 0.05 s |
| Memory, while it rests and while it talks | 200 MB | 94 MB and 102 MB |
| Work for the processor, while it rests | 1% of the PC | 0.3% |
| The same, while it talks | no target | 9 to 17% of one core |
| From the start to the icon beside the clock | 2 s | 0.3 s |
| Installer | 40 MB | 5.5 MB |

The specification wants the numbers for memory and processor from a laptop on battery. I can't measure them there.

**Talking over the assistant is only partly quick enough.** The target is silence within 0.15 seconds. I tried it with 21 minutes of difficult scenes: other voices, your recordings, noise, and a loud loudspeaker beside the microphone.

| | Quieter | Silent |
|---|---|---|
| With a headset | after 0.07 s, in 94 of 100 cases within 0.15 s | after 0.10 s, in 77 of 100 cases within 0.15 s |
| With a loudspeaker | after 0.13 s, in 56 of 100 cases within 0.15 s | after 0.22 s, in 36 of 100 cases within 0.15 s, and in 71 of 100 within half a second |

Without anybody speaking, it stopped by itself twice in 18 minutes with a loudspeaker, and got quieter for a moment about three times a minute. With a headset, neither happened, but I tried that for less than three minutes. Being faster would mean that it stops by itself more often. I think this balance is right, but your ears decide.

**While a film or music is on,** the kind of sound decides how well it hears you. With a headset, everything arrives. From a loudspeaker of usual loudness, about three quarters of what is said arrive after a tap. If the music is louder at the microphone than your voice, a tap is often not enough. With the key held, it always listens.

## Tested

| What | How |
|---|---|
| The app on Windows | Two trials on Windows Server 2025, as a user without administrator rights. 39 steps with real keys and mouse, also the new installer over an older version. And 17 in which the test speaks into the microphone and listens to the loudspeaker: with an echo, with a film in the background, with a device that changes in the middle of an answer, and with a microphone that Windows does not allow |
| The conversation, the ears and the mouth of the app | 113 tests, among them whole conversations with the real server |
| The pages of the app | 44 tests, most of them in a browser |
| The server | 385 tests with a real database, and programs that play both companies and refuse what the real ones refuse |
| The test server | The whole set-up once more, over the first version, with new keys, a wrong key and the way back |
| Real conversations | About 400 spoken answers with the real models, in English, Hindi and Hinglish. About half of them came in 50 rehearsals with the app's own sound part, with an echo and with interruptions. And 76 written conversations, in which I looked for wrong claims, wrong language and odd sentences |
| Everything again by others | Four more runs of Claude tried to break the code, and four others tried to prove them wrong. Then the same once more, only for the repairs, one for the hearing alone, and one for the last change that made the answers quicker. About 90 points were real. All are repaired, almost each with a test that failed before. No person from outside has looked at the code |

The most important faults that were found: beside a loud fan, the app took a quiet loudspeaker for a headset. Then the assistant heard itself and answered its own words. With a headset and music, a part of what one said was lost. An email that it wrote for you was cut off as soon as "I have sent the invoice" stood in it, because the assistant itself may never claim such a thing falsely. And in some conversations, such a false claim could be heard.

## What is not finished, or different from the specification

1. **Nobody has talked with it on a real PC yet.** Not tried: Windows 10, Bluetooth headsets, laptops with their own noise filters, two screens, and a video call beside it. If something sounds wrong, tell me the names of your microphone and your loudspeaker. And if you have a laptop, the Task Manager shows what I can't measure: two numbers in the line of Beckon, memory and processor.
2. **The first sound just misses its target,** see above. A small second server in the USA would bring the answer about half a second sooner, but hardly the first sound, for roughly ₹500 to ₹1,000 a month. The plans would then have less room. I would do it only if the wait disturbs you.
3. **The Hinglish of Isabella keeps an English accent.** In 3 of 12 Hindi sentences, a computer that writes down speech understood a word wrongly. With George, that never happened. You have decided for both, and I have got out of them what is possible: the text is written the way they read it best, and each has a little of an Indian voice in it.
4. **Interrupting takes a little longer than the target with loudspeakers,** see above. That it gets quieter first and goes on after a cough is my addition.
5. **The reserve at Together AI was never tried with a real key,** only with a program that plays it by its documentation. Before the launch, it needs a real test.
6. **A television that talks can keep a conversation going.** After an answer, the microphone listens for 8 seconds, and every voice counts. The wake word of Phase 7 will not know your voice from others either. If it happens to you, tell me.
7. **Beckon learns nothing about you yet.** It remembers a conversation for 12 hours, in a short summary. The real memory comes in Phase 4.
8. **The conversation is stored for 30 days** in your database, as the specification has it. No sound is ever stored. The buttons to download and delete everything come in Phase 6.
9. **The offer of more minutes, and the button to the website when a plan has ended,** come with the payments in Phase 6.
10. **Windows 11 will ask for the microphone per app** in one of its next versions. The app already says what to do when it is not allowed.
11. **Loud music from the loudspeaker drowns you out,** see above. Beckon could turn other sounds down while you talk to it, as phones do. That is not in the specification, so I have not built it. Tell me if you want it.
12. All other choices that I made for you stand in [decision 0011](../decisions/0011-phase-2-working-choices.md), with a reason for each. You can change any of them.

## Cost so far

My tests of this phase have cost less than one dollar of your OpenRouter credit. For your own conversations, the key in the guide can spend at most $10 a month, and the server at most ₹500 a day.

## What I need from you

1. The five steps of [your guide](../guide-phase-2.md). The last one, the reserve, can wait.
2. Your answers to its five questions, above all: is it a fluent conversation, and how good is the Hinglish of both?
