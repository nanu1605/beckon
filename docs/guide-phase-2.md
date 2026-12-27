# Your part of Phase 2

The voice is built and tested. Your server needs one new key for it, and your PC the new app. Then you can talk with Beckon.

| Step | What for | Time |
|---|---|---|
| 1. A key for the voice | The server reaches the voice models | 5 minutes |
| 2. The server | The same line as in Phase 1, once more | 5 minutes |
| 3. The app | The new version, over the old one | 5 minutes |
| 4. Talk | Gate 2 | As long as you like |
| 5. The reserve | A second company, for when the first one fails. **It can wait** | 15 minutes, and at least $15 |

**Never paste a key into the chat.** Keep it in your password manager until step 2. The names of the buttons can differ a little from what you see here.

## 1. A key for the voice

1. Open [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys), and sign in with the account from the voice test.
2. Click **Create API Key**. Name it `Beckon test server`.
3. Enter **10** as the credit limit, and let it reset every month. So this key can never spend more than $10 a month, whatever happens.
4. Save the key. It starts with `sk-or-v1-`, and OpenRouter shows it only once.
5. Look how much credit is left, at [openrouter.ai/settings/credits](https://openrouter.ai/settings/credits). Best keep more than $10 there: below that, OpenRouter makes extra checks, and every answer gets slower. $10 are enough for more than 30 hours of talking.

## 2. The server

Sign in to your server and paste the line that you know from Phase 1:

```bash
d=$(mktemp -d) && git clone --quiet --depth 1 https://github.com/nanu1605/beckon.git "$d" && sudo bash "$d/infra/staging/set-up.sh"
```

1. If it asks for something from Phase 1 first, press only Enter. Then come three new things: the key from step 1 (**OpenRouter**), a key of **Together AI**, and your email address. You don't see a key while you paste it. At **Together AI, just press Enter**: that is step 5. The address is for news about the voice, for example that it has changed over to the reserve.
2. It says what it would change, and waits for your `yes`. This time, nothing changes for your other projects.
3. Wait for the word RESULT. That can take some minutes. **Copy everything from there on, and send it to me.** Nothing in it is secret. Next to "Voice" it should say "works". Next to "Reserve voice" it says "missing", and that is right for now.

## 3. The app

1. Download the new installer from the chat and start it. Windows warns again, because the app is not signed before Phase 9: click **More info**, then **Run anyway**.
2. Click **Next**. The second page says that an older version is installed. Choose **Do not uninstall** there. Then click **Next** on every page, **OK** when it says that Beckon is running, and **Finish** at the end. You stay signed in.
3. The app greets you at once. It does not listen yet.
4. The first time you talk, Windows may ask whether the app may use the microphone. Say yes.

## 4. Talk: Gate 2

Open the main window with a click on the icon beside the clock. There you can set **How to address me**, for example to "sir". Then try these. Each one shows something else.

| Do this | This should happen |
|---|---|
| Tap **Alt + Shift + Space**, or the shortcut that you chose in Phase 1. A click on the orb does the same. After the short sound, ask something: "What is the tallest mountain in India?" | About a second after your last word, you hear "One moment" or something like it, and one or two seconds later the answer. Only the very first one can take a little longer |
| Then just go on talking, without the shortcut: "And how long does it take to climb it?" | It knows what "it" is. After each answer, it listens for 8 more seconds |
| Hinglish: "Mujhe raat ko neend nahin aati, kya karun?" | It answers in Hinglish |
| Ask for a long story, let it speak for some seconds, then talk over it: "Wait, make it shorter." Then once more, with only: "Stop." | It gets quieter, then stops. With a loudspeaker, that can take half a second. After "Stop", it says nothing |
| **Hold** the shortcut, speak, and let go | The same, but it listens only while you hold it |
| Tap the shortcut and type instead | The answer comes in writing |
| **Ctrl + Alt + Shift + M** | The microphone is off, and the orb and the icon beside the clock are crossed out. The same keys switch it on again |
| **Ctrl + Alt + Shift + Backspace** while it speaks | It falls silent, and the bar closes |
| In the main window, choose **Vesper** | The next conversation is with her |
| Quit the app with a right click on its icon, and start it again | It greets you, and does not listen afterwards. If "Do not disturb" is on in Windows, it only moves the orb once |

**Then talk with it as you really would, for ten minutes or more,** in English and in Hinglish. Best once with the loudspeaker of the PC and once with a headset, if you can one with a cable. With a Bluetooth headset, Beckon listens with the microphone of the PC, unless you choose the other one in the main window.

It cannot do anything on your PC yet, look something up, or remember something for tomorrow. It says so when you ask. That comes in Phases 3 to 5.

**Then I need this from you:**

1. Can one have a fluent conversation with it, in English and in Hinglish?
2. How good is the Hinglish of George and of Isabella, from 1 to 5?
3. Did it stop when you talked over it? Did it ever stop by itself, or answer something that nobody had said?
4. What was odd, or what do you want to be different?
5. What this line says on your server, on the same day. It shows how quick the answers were and what they have cost, and none of your words:

```bash
sudo /opt/beckon-staging/times.sh
```

## 5. The reserve: Together AI

If OpenRouter fails, a second company takes over all three steps, with the same voices. The app works without it, but then a failure means silence. You need it before the launch at the latest.

1. Open an account at [api.together.ai](https://api.together.ai) with the company's email address.
2. Buy credit. The first purchase is at least $15. It takes credit and debit cards, but no prepaid or virtual ones. The credit does not expire.
3. **Leave the automatic recharge off.** There is no other brake here: when the credit is used up, the reserve stops, and you get an email.
4. Under **Settings**, **General**, **Privacy**, see that **Prompt Storage** is off. In June and July 2026, stored texts of some customers got out there. They came from models that Beckon does not use, and without storage there is nothing to get out.
5. Create an API key, and do step 2 once more. Now it asks for this key only.

I could not find out whether your card from India is accepted. If it is not, tell me.

## If something does not work

| What you see or hear | What to do |
|---|---|
| Voice: "does not work: the company does not know this key" | Do step 2 again with ` --ask-again` at the end of the line, and paste the key once more. Where you press only Enter, the present one stays |
| Voice: "there is no money left in the account, or the limit of the key is reached" | Add credit at OpenRouter, or raise the limit of the key |
| Next to "Voice" stands anything else but "works" | Send me RESULT |
| "The voice is not set up on this server yet" in the app | Step 2 is still missing, or the server has restarted a moment ago. Look at RESULT |
| "I can't hear you. Windows does not let me use the microphone." | Click the button beside it. In the settings that open, allow the microphone, also for desktop apps. The app then starts again by itself, and you can talk a few seconds later |
| "I can't hear you. The microphone is switched off ..." | Many laptops have a key for it, often with a crossed-out microphone |
| It hears you badly, or not at all | In the main window, choose the microphone by its name. Then tell me which one it is |
| Loud music comes from the loudspeaker, and it does not hear you | Hold the shortcut while you speak. With a headset, a tap is enough |
| It stops in the middle of an answer although nobody has spoken | Tell me which loudspeaker and which microphone you use. A headset helps until I have repaired it |
| It cuts you off when you think for a moment | Tell me. The pause of 0.6 seconds is a setting |
| "I can't talk at the moment" | Wait a few minutes. If it stays, send me RESULT |
| You want the version before back | On the server: `sudo bash /opt/beckon-staging/update.sh --back` |
