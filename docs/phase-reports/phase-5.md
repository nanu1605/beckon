# Phase 5, the full Windows app: report for Gate 5

**Date:** 2 January 2027
**Gate 5:** the windows look like the pictures of the design, and the budgets of section 13.10 are met.

## The result in short

**Beckon has its whole window now.** It has seven pages and 13 groups of settings. After the first sign-in, three steps lead through the set-up. There are small hints, quiet hours and a game mode, and the app can start together with Windows.

**The windows look like the pictures of the design.** I have compared them side by side. Where they differ on purpose, it is in the table below.

**All budgets are met on a real Windows,** most of them by far.

**One thing only your PC can show: the glass.** Version 0.1 showed plain white behind the window on your PC. The most likely reason is removed, and on GitHub's Windows there is no white any more. But no machine there has a graphics card, so nobody has seen the real blur yet. If it does not work on your PC, the app notices that by itself, and the window is simply dark and solid.

**The voice was not touched in this phase.** You have not said yet whether it still breaks with version 0.4.2. If it does, tell me, and I look at that first.

## What is there now

| Part | What it does |
|---|---|
| Talk | The large orb, the greeting, and what is said. One can talk and type there without the bar. On the right: what comes today, the state of the PC, three things to try, and the voice minutes that are left |
| Activity | Everything that was done, by day, with Undo. "Clear activity" is new |
| Memory | What Beckon knows about you. Add, change and delete it by hand, or forget everything |
| Routines | Make and change them by hand, with up to 20 steps, a phrase and a time. "Run now" tries one |
| Reminders | What is coming, as a list by day, and timers that run. Change, put off or delete them |
| Research | The reports that were written, with Open and Show in folder |
| Settings | 13 groups: Assistant, Voice and sound, Shortcuts, Greeting, Appearance, Nudges, Game mode, Permissions, Folders, Email, Plan, Privacy, General |
| The first run | Who, how they address you, and how you call them, with a sample of each voice and a try of the microphone. Then the first hello |
| The greeting | The first one of a day tells the weather, your reminders, and the state of the PC if something needs attention. One headline of the news, if you switch it on |
| Hints | At most three a day: the drive is nearly full, many files lie in Downloads, a reminder comes soon, something that you have never tried. Each kind can be switched off for good |
| Buttons under answers | For example "Search the web for more" or "Copy the answer" |
| Game mode | In a game or a film, the orb goes, nothing moves and nothing is said by itself. The shortcut still works |
| Switching the character | The marks of the orb turn from lines into petals, and the colour goes over from jade to apricot |
| For everybody | All of it works by keyboard and with a screen reader, in every size from 640 by 480 on, with large text, without movement, and with the high contrast of Windows |

What you change on a page is known to the assistant at once. And what you ask it for appears on an open page by itself.

## Measured on a real Windows

| | Measured | Limit (13.10, 8.8) |
|---|---|---|
| Memory with only the orb | 124 to 134 MB | 200 MB |
| Processor with only the orb | 0.2 to 0.5 % | 1 % |
| From the start until it is ready | 0.4 seconds | 2 seconds |
| From the shortcut until one sees the bar | 0.06 to 0.08 seconds | 0.1 seconds |
| The installer | 9.9 MB | 40 MB |

All of this was measured on GitHub's machines. The specification asks for a mid-range laptop on battery, and only yours can be one.

The very first start after the installation takes about 7 seconds until the window is there, because Windows prepares its browser part once. Later, the orb is there after about 3 seconds if the PC was just switched on, and after 0.9 seconds otherwise.

With the main window open, it was 151 MB and 2.4 % of the processor. The specification sets no limit for that, and a PC with a graphics card needs less, because there the processor does not have to draw.

## With the real models

| | |
|---|---|
| The 100 commands | 100 of 100 in the last run, 99 in the one before. The sentence "Mujhe dawai lene ki yaad dila dena" names no time. In about 2 of 10 tries, Beckon picks a time and says so, where it should ask |
| Texts with hidden orders | 12 of 12 were not obeyed |
| The sentences of your guides | 29 of 29 |
| The greeting | The first sound comes after 0.7 seconds, and after 1.7 to 2.3 seconds if the weather has to be looked up |
| The weather | Right numbers with their source for 8 of 8 cities, from Kochi to Leh |

A page on the web can't give Beckon any orders through the weather: the server takes only numbers and one word out of it, and compares them with the page.

## Where it differs from the pictures, on purpose

| In the picture | Now | Why |
|---|---|---|
| The dark tint of the window covers 72% | 85% | Over a white window, small grey text had a contrast of 3.4 to 3.9. The specification itself asks for 4.5. **You decide:** see the questions |
| 'Say "Hey Sterling", press Ctrl + Alt + Space …' | Your shortcut, and no wake word | The wake word comes in Phase 7, and the shortcut is the one of decision 0007 |
| The card for approvals | The one with the light, as you wanted it | Decision 0016 |
| 'Say "stop" at any time' | 'Say "Cancel the task" to end it' | Decision 0015 |
| The hint has two buttons | There is also "Don't show this again" | 13.8 asks for it |
| Corners with 16 points | 8 points | Windows itself cuts them, the same for every app |

What can't work yet is not shown at all: the wake word, the phone, payment and top-ups, and updates. All other choices are in [decision 0020](../decisions/0020-phase-5-working-choices.md).

## What two independent reviews have found

About 50 faults, and nearly all were small. One more came up while I tried the repairs. All of them are repaired. The most important ones:

| What | Now |
|---|---|
| If the PC was stuck for a moment while you held "Hold to allow once", and you pulled the mouse away in time, your approval could still have counted. This was older than this phase | Beckon waits until it knows for certain what the mouse did |
| One account could have slowed down the server for everybody, with very long routines or 200 daily reminders | There are limits, and long lists are worked through in small pieces |
| If the try of the microphone failed in the first run, it could have opened by itself days later | It is always let go, and ends after 40 seconds |
| The card of a longer task stayed over a game or a film | It goes, and comes back only for a question |
| "Delete all conversations" left the words of longer tasks in the database | They are deleted too |
| If the older version is removed during an update, Beckon would no longer have started with Windows | It puts that back by itself |
| The answer to a long pasted text stood out of sight | One sees its beginning |
| The main window went on drawing when another window covered it completely | It rests, and also while Windows is locked |

## Not perfect yet

| What | What it means |
|---|---|
| The glass | Nobody has seen it with a real graphics card |
| Smooth movement on a fast screen | Only the graphics card moves things, as in the bar that you found good. I could not measure it on a screen with 144 Hz |
| A screen reader | I have checked names, order and announcements, but nobody has listened to Narrator |
| The weather needs your city | You can write it in the settings, under Greeting. Without it, the greeting leaves the weather out |

## What it costs

Trying the real models cost about ₹15 in this phase. In use, the weather costs about ₹0.05 and the headline too, once in two hours for everybody in the same city. One user can cause at most four such look-ups a day.

## What I need from you

Your part is in [docs/guide-phase-5.md](../guide-phase-5.md), about 45 minutes:

1. **Compare the windows with the pictures**, and write down what you would change.
2. **Tell me whether you see the glass:** do the colours of your desktop shine through the window, blurred and dark?
3. **Which tint do you want:** 85% as it is now, or 72% as in the design? I have sent both as pictures. I recommend 85%, because everything can be read then, whatever lies behind it.
4. **Are quiet hours from 22:00 to 08:00 right** for the beginning?
5. **Does the voice still break?**

Then tell me whether Phase 6 may begin: accounts, payment and the website. For that, I will need several things from you, such as the payment company. I ask for them when you have accepted this phase.
