# Phase 1, the foundations: report for Gate 1

**Date:** 26 December 2026
**Gate 1:** you install the app without an administrator prompt, sign in, and see the orb and the quick bar.

## The result in short

**The app and its server are built, and they work together.** GitHub installs the app on a real Windows at every change, as a user without administrator rights. It signs in with a code from an email, presses the shortcut with real keys, drags the orb, changes the shortcut and uninstalls the app again. All of it works.

**Two things are still missing before you can try it:** the server needs its place on your machine in Mumbai, and a few accounts need you. [Your guide](../guide-phase-1.md) has every step. Four of its eight steps are enough for the first try.

The app cannot talk or answer yet. Whoever types something gets a fixed sentence back from the server. The assistant itself comes in Phase 2.

## What is there now

| Part | What it does |
|---|---|
| The orb | Stands at the bottom right, moves gently, and can be dragged. Its place is remembered. When there is no connection, it is dimmed |
| The quick bar | Opens with the shortcut or a click on the orb, and one can type at once. Esc brings you back to the program where you were |
| The main window | Signing in with Google or a code by email, the question whether Beckon should move to this PC, the shortcut recorder, and signing out |
| The shortcut recorder | Warns if another app or Windows has the shortcut, and names the programs that are known to use it |
| The bubble beside the orb | So far only says that another app has the shortcut |
| The installer | 4 MB, for one user, without an administrator |
| The server | Accounts, a 7-day trial, one PC and one phone for each account, three moves in 30 days, and the connection to the apps. It creates an account only for somebody who has confirmed to be 18 or older |
| The test server | One script sets it up beside your other projects. It fetches new versions by itself and goes back by itself if one does not work. Every night a locked copy of the database goes to a storage elsewhere |

## Measured

On a Windows machine at GitHub without a graphics card. Your own PC still has to confirm it.

| What | Limit | Result |
|---|---|---|
| From the shortcut to the quick bar | 0.1 s | 0.05 to 0.08 s until it begins to appear, 0.1 s until it is there in full |
| Memory with only the orb | 200 MB | 86 to 92 MB |
| Processor at rest | below 1% | 0.1% or less |
| From the start to the orb | 2 s | 0.8 to 1.0 s |
| The very first start after the installation | no limit in the spec | 7 to 9 s, because Windows prepares its browser part for the first time |
| Installer | 40 MB | 4 MB |

## Tested

| What | How |
|---|---|
| The app on Windows | 29 steps on a real Windows with real keys and mouse, with a picture of each screen |
| The pages of the app | 20 tests in a browser, also with the keyboard only, high contrast and small windows |
| The app with the server | Signing in, moving to another PC, a broken connection, and messages that were missed meanwhile |
| The server | 73 tests with a real database: wrong and old codes, stolen tokens, floods of requests, and what stands in the log |
| The test server | The whole set-up beside another project: new versions, the way back, a copy that is locked, lost, fetched and restored |
| Everything again by others | Four independent reviewers read the code and tried to break it, and four others tried to prove them wrong. More than 50 points were real, 17 of them important. They are repaired, except the ones named below |

The most important ones they found: the way back to an older version would have failed after the first change to the database. A stranger could have used up all emails of a day. The main window grew a little with every opening. And the set-up could have disturbed your other projects: now it stops if anything looks different from what it expects.

## What is not finished, or different from the specification

1. **Your server, the web address and the accounts.** That is your guide.
2. **Nothing was tried with the real Google, Resend, Backblaze and Healthchecks.io.** Stand-ins play them in the tests. The first real sign-in happens at your gate.
3. **Not seen on your PC, on Windows 10, with two screens, or with a screen that is set larger than 100%.** The sums for these are tested, the look is not. Please tell me what looks wrong.
4. **The small windows have no soft shadow** as in the pictures. They are cut to their shape, so that a click beside them reaches the program below.
5. **The app is not signed yet** (Phase 9), so Windows warns before the installation.
6. **The Google button** needs Google's newest logo before Google checks the app in Phase 6. I could not fetch it from here.
7. **After three moves in 30 days, even the right owner cannot take an account back to the own PC.** Until the website is there (Phase 6), only a change in the server's database can help.
8. **For Phase 6:** an account that was deleted leaves its email address behind in one table. The deletion has to clear that too, or the same person can never register again.

## Cost so far

Phase 1 has cost nothing: no AI service is used in it, and all accounts in your guide have a free plan that is large enough for now.

## What you decided on 26 December

1. **The shortcuts.** You left the default to me, and everybody can change it. Talk is **Alt + Shift + Space**, because the Claude app already uses the one of the specification ([decision 0007](../decisions/0007-shortcuts-and-small-windows.md)).
2. **The small windows** stay nearly solid instead of frosted glass.

## What I need from you

1. Follow [your guide](../guide-phase-1.md), and send me what the set-up of the server prints after the word RESULT.
2. Try the app, and tell me what you think.

After your go-ahead, Phase 2 begins: the voice. It also needs HeyGen's answer to your letter.
