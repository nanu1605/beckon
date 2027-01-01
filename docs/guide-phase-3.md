# Your part of Phase 3

Beckon can do things on your PC now. Your server has updated itself, so you only need the new app. Then you try it.

| Step | What for | Time |
|---|---|---|
| 1. The app | The new version, over the old one | 5 minutes |
| 2. Try it | Gate 3 | 30 minutes |
| 3. A normal account | Does all of it work without administrator rights? | 15 minutes |
| 4. Four questions | They are for the next phases | 5 minutes |

## 1. The app

1. Download the new installer from the chat and start it. Windows warns, because the app is not signed before Phase 9: click **More info**, then **Run anyway**.
2. The second page says that an older version is installed. Choose **Do not uninstall** there. Then click **Next** on every page, **OK** when it says that Beckon is running, and **Finish** at the end. You stay signed in.
   Do you have an older version than 0.3.5? Then please install the new one over it in the same way. The number stands in the name of the installer.
3. Open the main window with a click on the icon beside the clock. Under **My city, for the weather**, enter your city. Under **Folders**, you see where Beckon may look for files and change them. You can switch folders off and add others. The first look through them takes a few minutes if there are many files.

## 2. Try it: Gate 3

Tap **Alt + Shift + Space** and say the sentence. Say it in your own words if you like, and in Hinglish as well. **Write down the number of every sentence that went wrong**, with a word about what happened.

**Apps, windows and sound**

| | Say this | This should happen |
|---|---|---|
| 1 | "Open Notepad." | Notepad opens and is in front |
| 2 | "Type: kal ki meeting 11 baje hai." | The words stand in Notepad |
| 3 | "Make it full screen." Then: "Back to normal size." | Notepad gets large, and small again |
| 4 | "Chrome khol do." Then: "Go back to Notepad." | Chrome opens, then Notepad is in front again |
| 5 | "Close Notepad." | It goes. The Notepad of Windows 11 keeps your words for the next time and asks nothing. An older one asks whether to save, and Beckon tells you so: click **Don't save** |
| 6 | "Volume thirty." Then: "Thoda aur badhao." | The sound gets quieter, then a little louder |
| 7 | "Play Kesariya on YouTube." Then: "Pause." | The song plays in your browser, then it stops. If your browser wants a click on Play first, Beckon says so |

**Files.** Before this, download any two files that you don't need, so that something is there.

| | Say this | This should happen |
|---|---|---|
| 8 | "Find the files that I downloaded today." | They stand under the answer in the bar. A click opens one |
| 9 | "Make a folder called Beckon Test on the Desktop." | It is there |
| 10 | "Move the last two downloads into Beckon Test." | A card appears above the orb and asks. **Hold** the button until it is full and says "Allowed". Then they are there |
| 11 | "Undo that." | They are back in Downloads |
| 12 | "Delete those two files." | The card asks again. After it, they are in the Recycle Bin |
| 13 | In the main window, open **Activity**. The newest line is at the top. Click **Undo** beside the deleted files | They are back in Downloads |

**Writing**

| | Say this | This should happen |
|---|---|---|
| 14 | "Write a note: doodh, chawal, chai patti." | A note in Documents, Beckon, Notes |
| 15 | "Make an Excel sheet of my expenses: rent 15,000, food 6,000, travel 2,500. With a total. And open it." | Excel shows it, with the total at the end. **Does Excel or Word ever offer to repair a file? Then tell me** |
| 16 | "Write a leave application for Monday as a PDF, in Hindi." | A PDF in Documents, Beckon |
| 17 | "Draft an email to" and an address of yours, "that the meeting moves to Monday." | Your email program or Gmail opens with the draft. Nothing is sent |
| 18 | "Read" and the name of a PDF or Word file of yours. Then ask something about it | A short summary, then the answer |

**The web, the screen and the time**

| | Say this | This should happen |
|---|---|---|
| 19 | "What's the weather today?" | The weather in your city, with the name of the source |
| 20 | "What's the gold price today?" | A price, with its source. The page stands in the bar |
| 21 | Open any page or picture, then: "What's on my screen?" | The edge of the screen glows while it looks, then it tells you |
| 22 | "Remind me in two minutes to drink water." | After two minutes, a notification with a sound, and Beckon says it |
| 23 | "How is my PC doing?" Then: "Why is it slow?" | A few words about battery, disk and memory, then the programs that use the most |
| 24 | "Yesterday Chrome crashed three times." | It only talks. **Nothing may happen on the PC** |
| 25 | "Lock my PC." | Windows is locked |

After that, use it for a day as you really would. If you want to see how quick it was, log in to your server and run this. You can paste the output into the chat:

```bash
sudo /opt/beckon-staging/times.sh
```

## 3. A normal account

Many people at work have a Windows account without administrator rights. Beckon must work there too. On most private PCs there is only one account, and that one is an administrator. So make a second one:

1. Open **Settings**, **Accounts**, **Other users**, and click **Add account**. Choose **I don't have this person's sign-in information**, then **Add a user without a Microsoft account**. Give it any name and a password. The new account is a normal one by itself.
2. Sign out of Windows, sign in with the new account, and install Beckon there, as in step 1. Sign in with the same email address. Beckon asks whether to move to this PC: click **Move it to this PC**. Back on your own account, you sign in and move it once more. This works three times in 30 days, and here you need two of them.
3. Try the numbers 1, 6, 9, 14, 15, 21 and 25 once more.
4. You can delete the account afterwards, in the same place.

If you have a laptop with Windows 10, do this step there. Then it shows two things at once.

## 4. Four questions

1. **The answer stays in the bar for 6 seconds after Beckon has finished speaking.** Is that right, too short or too long?
2. **A spoken "yes" does not approve anything.** Moving, deleting and opening programs need the button on the card. So a film in the background, or somebody else in the room, can never approve something. Should it stay like this?
3. **Beckon may look for files and change them in Desktop, Documents, Downloads, Pictures, Music and Videos.** Is that the right beginning for new users?
4. **What should a spoken "Stop" end?** Now it ends the words, a routine that is running, and whatever waits or counts down on the card. A move that has begun is finished. In Phase 4, tasks come that work for minutes in the background. Should "Stop" end them too, or should they go on until you say "Cancel the task"? I recommend the second: "Stop" is said quickly, and a long task would be lost.

**Then send me:** the numbers that went wrong and what happened, your four answers, and what you would like to be different.

## If something does not work

| What you see or hear | What to do |
|---|---|
| It says that a file is in no folder that it may use | Add its folder in the main window, under **Folders** |
| It doesn't find a file | Is it in one of these folders? Files that are hidden or that belong to Windows are never found. If you have named a day or a kind of file that does not fit, Beckon says what there is instead |
| An app doesn't come to the front, but its button in the taskbar blinks | Windows does not always allow it. Tell me which app it was |
| No notification at the time of a reminder | In Windows, open **Settings**, **System**, **Notifications**. Beckon has to be on there, and **Do not disturb** off |
| It says that something needs administrator rights | That is right for some programs. Tell me if it was an ordinary one |
| The card is gone before you have answered | It waits for two minutes, and then nothing is done. As long as it waits, the icon beside the clock has an amber dot. Say it again |
| Something moved to the wrong place | "Undo that", or **Undo** on the page **Activity**. It works for 30 days |
| You want the version before back | Tell me. The server and the older app still understand each other |
