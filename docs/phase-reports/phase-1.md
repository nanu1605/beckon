# Phase 1, the foundations: report for Gate 1

**Date:** 26 December 2026
**Gate 1:** you install the app without an administrator prompt, sign in, and see the orb and the quick bar.

## The result in short

**The app and its server are built, and they work together.** At every change, GitHub installs the app on a Windows machine, as a user without administrator rights. It signs in with a code from an email and with Google's button, presses the shortcut with real keys, drags the orb, changes the shortcut and uninstalls the app again. All of it works.

**Two things are still missing before you can try it:** the server needs its place on your machine in Mumbai, and a few accounts need you. [Your guide](../guide-phase-1.md) has every step. Four of its eight steps are enough for the first try.

The app cannot talk or answer yet. Whoever types something gets a fixed sentence back from the server. The assistant itself comes in Phase 2.

## What is there now

| Part | What it does |
|---|---|
| The orb | Stands at the bottom right, moves gently, and can be dragged. Its place is remembered. When there is no connection, it is dimmed |
| The quick bar | Opens with the shortcut or a click on the orb, and one can type at once. Esc brings you back to the program where you were |
| The main window | Signing in with Google or a code by email, the question whether Beckon should move to this PC, the shortcut recorder, and signing out |
| The icon beside the clock | A click opens the main window. A right click offers to open or to quit the app. Closing the main window does not end the app |
| The shortcut recorder | Warns if another app or Windows has the shortcut, and names the programs that are known to use it |
| The bubble beside the orb | So far only says that another app has the shortcut |
| The installer | 4 MB, for one user, without an administrator |
| The server | Accounts, a 7-day trial, one PC and one phone for each account, three moves in 30 days, and the connection to the apps. It creates an account only for somebody who has confirmed to be 18 or older |
| The test server | One script sets it up beside your other projects and checks your keys. It fetches new versions by itself, and goes back by itself if one does not start. If one starts but has another fault, one line in your guide brings the version before back. Every night a locked copy of the database goes to a storage elsewhere |

## Measured

On a Windows machine at GitHub without a graphics card, where the processor has to draw everything. The specification wants these numbers from a laptop on battery, from Gate 2 on.

| What | Limit | Result |
|---|---|---|
| From the shortcut to the quick bar | 0.1 s | 0.05 to 0.08 s until one sees it. Then it fades in for 0.12 s, as the design has it |
| Memory with only the orb | 200 MB | 86 to 95 MB |
| Processor at rest, while the orb moves | below 1% | 0.3 to 0.6% |
| From the start to the icon beside the clock, when everything has to come from the disk | 2 s | 0.1 to 0.3 s |
| From the start to the orb | none | About 3 s when everything has to come from the disk, otherwise 0.6 to 1.0 s |
| The very first start after the installation | none | 6 to 16 s, probably because Windows prepares its browser part for the first time |
| Installer | 40 MB | 4 MB |

The use of the graphics card could not be measured there.

## Tested

| What | How |
|---|---|
| The app on Windows | 35 steps on Windows Server 2025 with real keys and mouse, with a picture of each screen. The machine plays your server there, with its real name and a certificate |
| The pages of the app | 21 tests in a browser, also with the keyboard only, high contrast, still pictures and small windows |
| The app with the server | Signing in, moving to another PC, a broken connection, and messages that were missed meanwhile |
| The server | 78 tests with a real database: wrong and old codes, stolen tokens, floods of requests, and what stands in the log |
| The test server | The whole set-up beside another project: new versions, the way back, a copy that is locked, lost, fetched and restored |
| Everything again by others | Four more runs of Claude tried to break the code, and four others tried to prove them wrong: 55 points were real, 15 of them important. Two fresh ones then read everything that had changed since, and found 18 more. All are repaired, except the ones named below. No person from outside has looked at the code |

The most important faults that were found: the way back to an older version would have failed after the first change to the database. A stranger could have used up all emails of a day. The main window grew a little with every opening. And the set-up could have disturbed your other projects: now it stops if anything looks different from what it expects.

## What is not finished, or different from the specification

1. **Your server, the web address and the accounts.** That is your guide. After the four steps for the first try, nothing is copied at night yet, and nobody looks at the server from outside. The specification wants both from the first day, so please add steps 4, 5 and 7 within a week.
2. **Nothing was tried with the real Google, Resend, Backblaze, UptimeRobot and Healthchecks.io, or over the internet.** Stand-ins play them in the tests. The first connection from a PC through your web server happens at your gate.
3. **Never run on Windows 11 or Windows 10.** GitHub's machine has Windows Server 2025, which is built like Windows 11. Also not seen: the windows of the installer, the frosted glass of the main window, a touch screen, two screens, and a screen that is set larger than 100%. For the last two, only the sums are tested. Please tell me what looks wrong.
4. **The app does not start together with Windows yet** (Phase 5). After a restart of your PC, start it yourself.
5. **The quick bar has no microphone button yet.** It comes with the voice in Phase 2.
6. **The small windows have no soft shadow** as in the pictures. They are cut to their shape, so that a click beside them reaches the program below.
7. **Four weekly copies of the database are kept, not eight.** Deleted accounts have to be gone after 30 days, and an older copy would still hold them.
8. **The app is not signed yet** (Phase 9), so Windows warns before the installation.
9. **The Google button** needs Google's newest logo before Google checks the app in Phase 6. I could not fetch it from here.
10. **After three moves in 30 days, even the right owner cannot bring the account back to their own PC until the first of these moves is 30 days old.** Before that, only a change in the server's database helps. The website of Phase 6 needs a way for this.
11. **For Phase 6:** an account that was deleted leaves its email address behind in one table. The deletion has to clear that too, or the same person can never register again.

## Cost so far

Phase 1 has cost nothing: no AI service is used in it, and all accounts in your guide have a free plan that is large enough for now.

## What you decided on 26 December

1. **The shortcuts.** You left the default to me, and everybody can change it. Talk is **Alt + Shift + Space**, because the Claude app already uses the one of the specification ([decision 0007](../decisions/0007-shortcuts-and-small-windows.md)).
2. **The small windows** stay nearly solid instead of frosted glass.

## What I need from you

1. Follow [your guide](../guide-phase-1.md), and send me what the set-up of the server prints after the word RESULT.
2. Try the app, and tell me what you think.
3. Two answers that the specification wants at this gate:

   | Question | My suggestion |
   |---|---|
   | Shall the app also run on Windows 10? | Yes, on its last version, 22H2. All tools still support it, and Microsoft [keeps the browser part up to date there](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-supported-operating-systems) until at least October 2028 |
   | May Beckon use up to 3 processor cores and 5 GB of memory on your server? | Yes. These are limits: at rest it needs about 0.2 GB. The nightly copy adds up to 1 core and 1 GB for a few seconds |

After your go-ahead, Phase 2 begins: the voice. It also needs HeyGen's answer to your letter.
