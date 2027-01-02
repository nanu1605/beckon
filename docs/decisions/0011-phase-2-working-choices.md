# 0011: Working choices for the voice on Windows

**Date:** 26 December 2026
**Decided by:** Claude Code, as defaults the owner is told about at Gate 2 and can change

The specification leaves these open, or two parts of it disagree. Where a choice departs from the specification, it says so. Numbers in brackets are its sections. The numbers of the server are settings in its database. Those about hearing and about the small windows stand in the app, each with a name and a reason at the top of its file.

## The voice models (8.6, 8.7)

| Choice | Why |
|---|---|
| The reserve runs at **Together AI**, with an account of its own. Whisper Large v3 writes down the words, DeepSeek V4.1 Flash thinks, and Kokoro speaks | [Decision 0004](0004-gate-0-the-voice.md) wants a second company for all three steps. Of four that were compared, only this one can also blend George and Isabella with a Hindi voice, so the voices stay the same. The owner opens the account ([guide](../guide-phase-2.md)) |
| Inside OpenRouter, each step has a second model or host. It is asked when nothing has come after 1 second (after 1.2 seconds for thinking), or at once when the first one fails | In Phase 0, a single host that fell silent cost 10 to 20 seconds. Voxtral is the second for the words, two more hosts for thinking, and the other host for speech. From as far away as Mumbai, 19 of 20 requests are answered by then |
| The slower of two such requests is not broken off. It runs to its end, and nobody hears it | Breaking it off closes its connection. The next question then had to wait for a new one, up to 0.6 seconds from as far away as Mumbai |
| English is spoken by two hosts. What the user waits for goes to the quick one, which speaks Hindi too and costs four times as much. What is made while an earlier sentence is still being heard goes to the cheap one | The cheap one now and then needs several seconds. So the answer comes half a second sooner, and a voice minute still costs about ₹0.29. The plans count with ₹0.42 |
| If only the host with the blended voices fails, the plain Hindi voices Omega and Alpha speak the Hindi sentences | They sound like other people, but the assistant does not fall silent. 8.7 allows a reserve voice that sounds different |
| "Too slow" means more than 6 seconds to the answer, three times in a row | 8.7 says 4 seconds. The answer itself usually comes after 2 to 3 seconds, and decision 0004 asked for a new number |
| The health check asks the text model every 30 seconds. It asks hearing and speaking only if they have not worked for 5 minutes | Asking all three every 30 seconds would cost about $3 a month for nothing |
| The owner gets an email when the voice changes over, when the reserve does not work, when nobody can speak, when the money for the day is used up, and when a setting in the database cannot be right. The same news comes at most once in six hours | 8.7 and 12.12. The admin panel comes in Phase 6. A service that fails and recovers all day would otherwise fill the mailbox |
| All users together may cost ₹500 a day. Then the assistant answers nobody until midnight in India | The ceiling of 12.12. The number is a guess for the test |
| **An addition:** a single user may cost at most ₹100 a day | An hour of talking and 200 typed messages stay below ₹60. It stops a changed app that would use up the money of everybody. The monthly ceiling for each user (12.7) comes in Phase 6 |

## Conversations (7.3 to 7.7, 8.4, 8.9)

| Choice | Why |
|---|---|
| What is typed is answered in writing only, by the same conversation | 8.4 and 8.9 disagree. Reading is quicker than listening, and it does not use up voice minutes |
| Spoken replies have at most about 25 words, and more only if the user asks for it | One or two sentences (7.7) still came to 13 seconds for half of the answers. Now it is about 10 |
| "Stop", "never mind", "ruk jao" and the like get no answer. The assistant stays silent and goes on listening for 8 seconds | 7.7 wants them to stop the speech. An answer would be the opposite |
| What was stopped before any answer came is forgotten, also if only the ready-made first words were heard, and so is a question that the voice model's host refuses. Whoever goes on speaking at once has only paused, and both parts are one sentence | Otherwise the assistant would answer the old question together with the next one |
| After a held key, the microphone stays closed | With the key, the user says exactly when to listen (8.3) |
| The last 6 entries of a conversation are kept in full. When it grows beyond about 4,000 tokens, everything before becomes a short summary. After 12 hours without a word, a new conversation begins | 8.4 leaves the numbers open |
| The greeting names only a disk that is nearly full (90%) and a battery that is nearly empty (20%). It also stands in the bubble | Weather, reminders and headlines come with their features (7.4). What cannot be known is left out |
| The assistant cannot do anything on the PC yet, look anything up or keep anything for another day. It says so in one short sentence | That comes in Phases 3 to 5. Every sentence that claims an action is held back and replaced (7.6) |
| "The window was open" counts as such a claim only if the user has asked for something on the PC, with an order or with a wish such as "I'd like to hear some music". "I've opened it for you" always does, except in a letter, a message or a translation that the user has asked for | A story, a sum or a letter says such things too, and was broken off in the middle |
| After bad news, good news and a "What?", there are no ready-made first words, so the answer begins about half a second later | "All right, sir." is the wrong answer to "My dog died" |
| Nothing but thanks is answered at once with "My pleasure" or "Koi baat nahin", without asking the model. Not after bad news or a refusal, and not when the assistant has just asked something | The model says the same, only one to three seconds later |
| Hindi is spoken and thought in Devanagari, and shown in Roman letters as Indians type it | The voices read Hindi only in its own letters. The list of spellings was written for this project (7.3) |
| The user's words appear at each pause and at the end, not letter by letter | Writing down the growing sentence every second would make this step three times as dear |

## Hearing, and being interrupted (8.1, 8.3, 8.5)

| Choice | Why |
|---|---|
| **Another way than 5.1 and 8.3:** Silero's speech detection is calculated by the app's own code, not by ONNX Runtime | The Rust package for ONNX Runtime has no finished version. Its library needs Windows 11 and a newer processor, and Microsoft's own adds 17 MB. The app's code gives the same results (difference below 0.0001) in 1.3 MB. Phase 7 can still choose ONNX Runtime for the wake word |
| The echo canceller of WebRTC, in Rust (`sonora`), and not the one of Windows | The one of Windows depends on the PC's maker, and on Windows 10 it often knows only the built-in loudspeaker |
| The canceller gets everything that the PC plays, not only the assistant | Otherwise every film in the background counts as somebody who speaks. This sound stays in memory for two seconds. It is never saved or sent |
| While somebody seems to speak, the assistant goes on at full volume until it is as good as certain. Then it falls silent at once. If the voice goes on for another 0.1 seconds, the rest of the answer is given up. If there is silence for 0.3 seconds, it goes on where it was | **This is slower than 8.5 and 8.8 want (0.15 seconds).** Until version 0.4.1, the assistant got quieter at the first hint of a voice, and fell silent at the second. Most of these hints were its own voice from the loudspeaker, a cough or somebody else in the room, and the owner heard the voice break, also after the first repair. *Since version 0.4.2* (2 January 2027), nobody hears anything of a mere hint. The price stands below |
| Over a loudspeaker, the speech detection alone decides nothing. In each range of tones, the app knows what it has just played, and learns how much of that usually stays behind in this room. Only what is louder than that is somebody (`core/src/over.rs`). If it was wrong, it needs more the next time | What stays behind of the assistant's voice sounds like a voice, so no speech detection can tell them apart. The user's voice is heard in the gaps of the other one. It is looked for before the last step of the canceller, which takes away a part of the user's voice too |
| For the first 1.5 seconds of speech from a new loudspeaker or with a new microphone, the voice alone cannot stop the assistant. Esc and the shortcuts can | The canceller first has to learn the room. With a headset, there is nothing to learn |
| The app finds out by itself whether the microphone hears the loudspeaker at all. If not, as with a headset, nothing is taken out of the user's voice | The canceller would swallow a part of the voice whenever music or a film is on. It takes one to three seconds until this is clear. If something is already playing at the first tap, what is said until then waits, and hardly anything of it is lost. If a headset is pulled out while the assistant speaks, that is noticed within one or two seconds, and beside a loud fan within five. Until then, the assistant stutters, and can take a few of its own words for a question |
| As long as it is not clear, the app takes it for a loudspeaker while the assistant speaks | It must never hear itself, also not from a quiet loudspeaker beside a loud fan. Whoever wears a headset is heard at once all the same, because they are much louder at the microphone than the assistant |
| Over a film from the loudspeaker, the user is heard more easily than over the assistant | The assistant must never stop itself. A film may be heard once too often. If the music at the microphone is louder than the voice, only a held key helps |
| The microphone is opened without the improvements of its maker, where Windows allows it, and the app evens out the loudness by itself | These improvements differ from PC to PC, and they disturb the canceller. If a microphone gives nothing this way, the app tries the usual way |
| The microphone of a Bluetooth headset is only used if there is no other, unless the user picks it | Opening it makes the sound of the headset as bad as on a telephone |

**How this was measured (2 January 2027).** 28 made-up rooms, among them a loudspeaker that distorts, one with its own sound processing, a microphone that changes its own loudness, bare walls, a fan, and a television. In each, twelve answers with the real voices, and 48 times somebody who speaks over them. Twelve of the rooms came only after the rule was finished, with other voices.

| | Version 0.4.1 | Version 0.4.2 |
|---|---|---|
| 20 ordinary rooms, 240 answers: quieter, silent for a moment, or stopped although nobody spoke | 90 times | never |
| The same 240 answers, when the loudspeaker begins some thousandths of a second earlier or later each time | 133 times | 3 times |
| 3 rooms with a microphone that changes its own loudness, 36 answers | 12 times | 5 times |
| A large, empty hall, 12 answers | 24 times | 2 times |
| 4 rooms in which somebody else talks, 48 answers | 50 times | 33 times |
| A normal voice over a loudspeaker: silence after | 0.17 s in half of the cases, 1.1 s in 9 of 10 | 0.23 s, 1.8 s |
| A soft voice over a loudspeaker | 0.56 s, 3.2 s. 6 of 100 sentences are not noticed | 1.2 s. 12 of 100 sentences are not noticed |
| With a headset | 0.07 s, 0.09 s | 0.27 s, 0.35 s |
| A single word such as "Stop!" in a normal voice over a loudspeaker is noticed | 80 of 108 times | 78 of 108 times |

The times are those in ordinary rooms. In one or two of a hundred cases, a whole sentence in a normal voice is not noticed, and Esc or the shortcut is needed.

The second row came from the trial on Windows: whenever the loudspeaker starts anew, Windows can play a little earlier or later than before. The canceller then loses the echo for about a second, and nearly the whole voice of the assistant is left. The app notices that, because in the tones in which the microphone hears as much as always, hardly anything is taken away any more. Until the canceller has found the echo again, only what the microphone itself hears counts.

## The app (7.9, 13.1 to 13.3, 13.13, 17.7)

| Choice | Why |
|---|---|
| While the microphone is open, the small orb has a bright ring, also while the assistant speaks. When it is muted, its bars are grey and crossed out, and so is the icon beside the clock | 17.7 promises that one can always see it. The pictures of the design do not show it |
| The greeting comes only within a minute after the start of the app, and never while the PC is locked | Later, for example when the internet comes back after an hour, it would only disturb |
| When Windows says that the user is busy, the app also looks whether something really fills a screen | On some PCs, Windows always says so. The greeting would never come there |
| If the microphone was forbidden and the user allows it, the app starts again by itself, without a greeting | Windows decides once for a program that is running. Otherwise, the user would have to quit the app first |
| While Windows is locked, the microphone is closed and the assistant is silent | Nobody expects it to listen then |
| "Mute" is remembered when the app starts again | Whoever has muted the microphone expects it to stay so |
| The quick bar stays open as long as the conversation goes on. A click elsewhere closes only the bar, and Esc also silences the assistant | 7.9 and 13.2 |
| The bar goes with an answer. After a mere remark, such as "Your microphone is muted", only the remark fades | The user may still want to type |
| Character, form of address, greeting, Hindi letters, devices, follow-ups, sounds and the three shortcuts can be set in the main window already | Without them, Phase 2 could not be tried. The real settings come in Phase 5 |
| The two short sounds are made by the app itself | No licence is needed for them |

## The test server (12.12)

| Choice | Why |
|---|---|
| Everybody who signs in there gets 400 days, 60 voice minutes and 200 typed messages a day | The limits of the trial would stop a test after ten minutes |
| `sudo /opt/beckon-staging/times.sh` shows how quick the answers were and what they have cost | The admin panel comes in Phase 6. It shows no words of anybody |
