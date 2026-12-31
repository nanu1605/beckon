# Phase 1, the foundations: report for Gate 1

**Date:** 26 December 2026
**Gate 1:** you install the app without an administrator prompt, sign in, and see the orb and the quick bar.
**Decided by the owner on 26 December 2026:** the app works on their PC with Windows 11, and Phase 2 begins ([decision 0009](../decisions/0009-gate-1.md)).

## The result in short

**The app and its server are built, and they work together.** At every change, GitHub installs the app on a Windows machine, as a user without administrator rights. It signs in with a code from an email and with Google's button, presses the shortcut with real keys, drags the orb, changes the shortcut and uninstalls the app again. All of it works.

**Your server runs, and it answers.** It stands on your machine in Mumbai, and Google, Resend and the storage accept your keys. Your first try stopped at the web address, because the machine does not answer strangers and my guide had led the address past Cloudflare. That was my mistake. Since your second try on the same day, the address goes through Cloudflare, and nothing had to be opened on your server ([decision 0008](../decisions/0008-through-cloudflare.md)). A look from outside then got the right answer to everything that was asked without signing in.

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
| Processor at rest, while the orb moves | below 1% | 0.1 to 0.6% |
| From the start to the icon beside the clock, when everything has to come from the disk | 2 s | 0.1 to 0.6 s |
| From the start to the orb | none | 3 to 4 s when everything has to come from the disk, otherwise 0.6 to 1.0 s |
| The very first start after the installation | none | 6 to 16 s, probably because Windows prepares its browser part for the first time |
| Installer | 40 MB | 4 MB |

The use of the graphics card could not be measured there.

## Tested

| What | How |
|---|---|
| The app on Windows | 36 steps on Windows Server 2025 with real keys and mouse, with a picture of each screen. The machine plays your server there, with its real name and a certificate |
| The pages of the app | 21 tests in a browser, also with the keyboard only, high contrast, still pictures and small windows |
| The app with the server | Signing in, moving to another PC, a broken connection, and messages that were missed meanwhile |
| The server | 77 tests with a real database: wrong and old codes, stolen tokens, floods of requests, and what stands in the log |
| The test server | The whole set-up beside another project and behind a stand-in for Cloudflare: new versions, the way back, a copy that is locked, lost, fetched and restored |
| Everything again by others | Four more runs of Claude tried to break the code, and four others tried to prove them wrong: 55 points were real, 15 of them important. Two fresh ones then read everything that had changed since, and found 18 more. All are repaired, except the ones named below. No person from outside has looked at the code |

The most important faults that were found: the way back to an older version would have failed after the first change to the database. A stranger could have used up all emails of a day. The main window grew a little with every opening. And the set-up could have disturbed your other projects: now it stops if anything looks different from what it expects.

## What is not finished, or different from the specification

1. ~~No PC has signed in to your server yet.~~ Yours has, and the connection that stays open between the app and the server works through Cloudflare too.
2. **With your real accounts, this was tried so far:** Google and Resend know your keys, you have signed in, and the first copy of the database is in the storage. Not yet: a copy that comes back from there, and the two alarms.
3. **On Windows 11, the first page, signing in and the quick bar were seen so far, on your PC. Windows 10 was never tried.** GitHub's machine has Windows Server 2025, which is built like Windows 11. Also not seen: a touch screen, two screens, and a screen that is set larger than 100%. For the last two, only the sums are tested. Please tell me what looks wrong.
4. **The app does not start together with Windows yet** (Phase 5). After a restart of your PC, start it yourself.
5. **The quick bar has no microphone button yet.** It comes with the voice in Phase 2.
6. **The main window is solid dark green, without the frosted glass.** On your PC, plain white lay behind the tint, and small text was hard to read. The glass belongs to Phase 5, and then it gets a test on your PC.
7. **The small windows have no soft shadow** as in the pictures. They are cut to their shape, so that a click beside them reaches the program below.
8. **Four weekly copies of the database are kept, not eight.** Deleted accounts have to be gone after 30 days, and an older copy would still hold them.
9. **The app is not signed yet** (Phase 9), so Windows warns before the installation.
10. **The Google button** needs Google's newest logo before Google checks the app in Phase 6. I could not fetch it from here.
11. **After three moves in 30 days, even the right owner cannot bring the account back to their own PC until the first of these moves is 30 days old.** Before that, only a change in the server's database helps. The website of Phase 6 needs a way for this.
12. **For Phase 6:** an account that was deleted leaves its email address behind in one table. The deletion has to clear that too, or the same person can never register again.

## Cost so far

Phase 1 has cost nothing: no AI service is used in it, and all accounts in your guide have a free plan that is large enough for now.

## What you decided on 26 December, and what follows from it

1. **The shortcuts.** You left the default to me, and everybody can change it. Talk is **Alt + Shift + Space**, because the Claude app already uses the one of the specification ([decision 0007](../decisions/0007-shortcuts-and-small-windows.md)).
2. **The small windows** stay nearly solid instead of frosted glass.
3. **The limits on your server** are 3 processor cores and 5 GB of memory. For a few seconds each night, the copy may use 1 core and 1 GB more. You said yes to this in the set-up. At rest, Beckon needs about 0.2 GB. *Since 31 December, the memory is limited to 1.2 GB ([decision 0014](../decisions/0014-memory-of-the-test-server.md)).*

## What I need from you

1. Give UptimeRobot the new address, if you have not done it yet (step 7 of [your guide](../guide-phase-1.md)).

You have answered everything else. The app also runs on Windows 10, in its last version. The microphone stays closed after the daily greeting. And the voices are George and Isabella for good, without HeyGen ([decision 0010](../decisions/0010-the-voices.md)). All tools still support Windows 10, and Microsoft [keeps the browser part up to date there](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-supported-operating-systems) until at least October 2028.
