# 0020: Working choices for the full Windows app

**Date:** 2 January 2027
**Decided by:** Claude Code, as defaults the owner is told about at Gate 5 and can change

The specification leaves these open, or two parts of it disagree. Where a choice departs from the specification, it says so. Numbers in brackets are its sections. The owner's own wishes for the look are in [0016](0016-light-and-movement.md).

## What is not shown yet

A switch that does nothing would be a lie. So the settings (13.6) have only what works today.

| What | Comes in |
|---|---|
| The wake word with its sensitivity, and the switch for it in games | Phase 7 |
| The group Phone, and the offer to pair one on the first day (13.5) | Phase 8 |
| "Manage plan", top-ups, "Download my data", "Delete everything" | Phase 6, with the website |
| Anonymous crash reports, "Check for updates", "Restart to update" | Phase 9 |

## The glass (13.3)

| Choice | Why |
|---|---|
| **A departure:** the dark tint covers 85% and not 72% | Over a white window, small grey text on the tint of the design has a contrast of 3.4 to 3.9. The specification itself wants at least 4.5 (15.2). With 85%, every text in both colours has it, also on rows and in the chosen item on the left. A test looks at every page |
| The white that lay behind the window on the owner's PC came most likely from a picture of its own that Windows keeps for each window, and that nobody ever cleared. The window has none any more | That is how Windows Terminal does it. No machine for tests has a graphics card, so only the owner's PC can show whether it works |
| The app looks by itself whether the glass is there: at 64 points in the middle of its own title bar, after the window has opened. If there is white or a sharp picture behind the tint, it tries a second way once, and then the window is solid until the next start | Nobody should see a window that can't be read. The points are used for one sum and kept nowhere |
| Glass only on Windows 11 from version 22H2 on. On Windows 10 and older ones, the window is solid | The way for Windows 10 is one that Microsoft advises against, and with it a window lags behind the mouse |
| The glass stays when another window is active | Windows would take it away. The window goes on telling Windows that it is active, as Firefox and Electron do |
| The round corners of the window have 8 px and not 16 (15.4) | Windows itself cuts them, with the same size for every app. On Windows 10 they are square |
| The energy saver of Windows 11 counts like the battery saver | 13.3 knows only the older one |

## The main window (13.4, 16.1, 16.2)

| Choice | Why |
|---|---|
| A click on the microphone button or on the large orb talks in the main window, without the quick bar. The shortcut still opens the bar | 13.2 says that the shortcut shows only the bar. In the main window, everything that the bar shows stands there already |
| The hint under the greeting names the shortcut and the orb, and no wake word | 16.1 leaves it out as long as it is off |
| "Your PC" looks every five seconds, and only while one sees the page | It costs nothing otherwise |
| "Try saying" begins with what was never used | So does a tip (13.8) |
| The page Research lists the files that are in the folder for reports, and not what the server remembers | A report that you have deleted is gone from the list, and one from last year still stands there |
| What you change on a page is known to the assistant at once, and stands on no line of Activity. Running a routine does | Activity shows what the assistant has done |
| **An addition:** "Clear activity" | Otherwise, one could only wait for 30 days ([spec review](../spec-review.md)) |
| "Clear activity" and "Delete all conversations" also delete the longer tasks that are over. An open one keeps what it was asked for, and goes when it is over | What you have asked for stands there in your own words |
| Close hides the window, as everywhere. It is made anew each time | A hidden one would cost memory (13.10) |
| On a small screen, the bar moves to the left when a card stands beside the orb | The card lay over its right end |

## The first run (13.5, 16.4)

| Choice | Why |
|---|---|
| The samples of both voices are part of the app. They were made with the product's own voices | They are there at once, and cost nothing when somebody listens again and again |
| Whoever signs in on a PC for the first time goes through the three steps, also with an account that exists already. What was chosen before is there | 13.5 says "first run after install". With this version, it also comes once on the owner's PC |
| "Start with Windows" counts from the end of the first run on | Before, nobody has said yes to it |
| If you switch it off in the Task Manager, the app can't switch it on again. It opens the page of Windows for it | It is your word, and no program may write there |
| The try of the microphone ends after 40 seconds, and when Windows is locked or the microphone is muted. Nothing of it is sent | Nobody should leave a microphone open without knowing |
| The first greeting of all comes when the steps are done: the assistant says its name and offers one thing to try | 13.5 |

## Hints (13.8)

| Choice | Why |
|---|---|
| There are five kinds: the drive of Windows is nearly full (90%), more than 200 files lie in Downloads, a reminder comes in ten minutes, something that you have never used, and the end of the trial. Going on with a task is offered by the greeting and by its card | The examples of 13.8 |
| At least 45 minutes lie between two of them, and none comes in the first three minutes after the start | "Short, useful, and rare" |
| A reminder that was set less than half an hour before its time gets none | You have only just said it |
| "Not now" puts a kind off: the full drive for 3 days, Downloads for 7, tips for 1 | |
| The quiet hours are from 22:00 to 08:00, and can be changed or switched off. Then no hints come, and a reminder shows its notification with its sound, without the voice | 13.6 names them without a time |
| Quiet mode is the same by hand, until it is switched off. Then the greeting is not spoken either | 10.6 names it without saying what it does |

## Game mode (13.7)

| Choice | Why |
|---|---|
| It begins when Windows says that a game runs, or when the window in front covers its whole screen without a frame, for more than 1.5 seconds. So a film and a browser with F11 count too | Windows does not notice every game that runs in a window without a frame. And over a film, the orb would disturb as well |
| While you talk or the app does something, it takes its full power back | Otherwise the sound would break |
| The card of a longer task goes too, and what has come of it waits until the game is over. A question without which the task can't go on still comes | Nothing may lie over a game or a film, but nobody should find a task that has waited for hours |
| While files are being moved for longer than two seconds, the orb is there also in a game | Windows waits with a shutdown only for an app of which one sees something. Otherwise half of the files would be here and half of them there |
| "Game mode off", spoken, goes back to "Automatic" | Whoever ends a game does not want to forbid it for good |

## The greeting (7.4)

| Choice | Why |
|---|---|
| The weather comes as numbers and one word, which the server checks against the page that they come from. It makes its own sentence of them, with the name of the source | What a page says can hold a hidden order. This way, nothing of it reaches the conversation, and "always allow" goes on working after the greeting |
| A headline is text of a stranger. Whoever switches it on is asked about risky actions again for the rest of the conversation | 10.4, rule 2. It is off at the beginning, as in 7.4 |
| At most four of these look-ups a day for each user | Nobody should be able to spend more with a city that is changed again and again |
| Both are kept for two hours for all users, and left out if they are not there after 3.5 seconds | Nobody should wait for the weather, and it costs next to nothing |

## Nothing moves (13.12)

"Reduce motion" in the settings does the same as the switch of Windows. So does game mode.
