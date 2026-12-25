# The voice lab

This is the test that chooses Beckon's voice (Phase 0). You talk to three voice models and play the same recorded commands to each of them. The lab measures how quickly they answer, how often they do the right thing, and what they cost.

Nothing really happens on your PC. When a voice says "Chrome is open", the lab has only pretended.

The lab runs on your server in Mumbai, so that the delays are real. Only you can reach it, and it is removed again at the end.

**It costs** about US$25 in all, paid to two AI services. The server costs nothing extra.

**You need:** a Windows PC with a microphone, Chrome or Edge, the address and login of your server, and a bank card that works for payments abroad.

**The steps**

1. [Accounts and keys](#1-accounts-and-keys)
2. [Record the commands](#2-record-the-commands)
3. [Look at the server](#3-look-at-the-server)
4. [Start the lab](#4-start-the-lab)
5. [Open the tunnel](#5-open-the-tunnel)
6. [Open the page](#6-open-the-page)
7. [Run the test](#7-run-the-test)
8. [Save a backup](#8-save-a-backup)
9. [Remove everything](#9-remove-everything)

If a step does not go as described, look at [If something goes wrong](#if-something-goes-wrong).

## 1. Accounts and keys

Two services are needed. Each one stops when the money you pay in is used up.

| Service | What it tests | Pay in |
|---|---|---|
| OpenRouter | A (Qwen) and C (the backup chain) | $14, plus a fee of $0.80 |
| Google AI Studio | B (Gemini Live) | $10 |

Tax may be added. Think of the money as spent: OpenRouter gives refunds only within 24 hours, and Google gives none.

You do not need an Alibaba account. Alibaba refuses accounts from India, so its Qwen voice is reached through OpenRouter ([decision 0003](../docs/decisions/0003-qwen-through-openrouter.md)).

A **key** is a long password that lets the lab use a service. Whoever has it can spend your money. So:

- Keep both keys in a password manager until step 4. OpenRouter shows a key only once.
- Type them only into the file on your server in step 4, or into a secure form that I open for you. Never send a key in a chat or an e-mail, not even to me.

The pages below were checked against the official help pages on 25 December 2026.

### OpenRouter

Pay in a few days before the test. For the first days after that, a new account may send only a few requests a minute to some models.

1. Create an account at <https://openrouter.ai>.
2. Open <https://openrouter.ai/settings/credits>, click **Add Credits** and buy **$14**. Leave automatic top-up switched off.
3. Open <https://openrouter.ai/keys> and create a key. Name it `beckon voice test` and set its credit limit to **14**. That is the cap: when it is used up, the key stops working.
4. Copy the key. It starts with `sk-or-`.

If OpenRouter already made a key for you when you signed up, do not use it. Its limit is $100.

### Google AI Studio

1. Open <https://aistudio.google.com/api-keys>, sign in with a Google account and accept the terms.
2. Next to your project, click **Set up billing**. Choose your country, fill in your details and your card, and pay in **$10**, or the same in rupees. If you may choose between Prepay and Postpay, take **Prepay**. Leave auto-reload switched off.
3. Open <https://aistudio.google.com/spend>. Under **Monthly spend cap**, click **Edit spend cap** and enter **10**.
4. Go back to <https://aistudio.google.com/api-keys>, click **Create API key**, choose the same project and copy the key.

The free level is not enough. It allows only 20 requests a day, and Google may use what you say there to improve its products.

## 2. Record the commands

You read about 100 short sentences aloud, and 20 of them a second time with noise in the background. It takes about an hour. You need no server for this, and you can stop at any time and carry on later.

1. I send you the file `recorder.html` in the chat. Save it on your PC, for example on the desktop, and open it with a double click. It has to open in Chrome or Edge.
2. Press **Switch on the microphone**. When the browser asks, choose **Allow**.
3. Press the Space key and read the sentence on the screen, the way you would say it to a person. The recorder notices when you have finished, keeps it and shows the next one. Press Space again and go on. If something was wrong, it says what to do.
4. After the last sentence, press **Start round 2**. Switch on a fan, or play music without singing, as loud as you normally have it, and read the 20 sentences again.
5. Press **Download my recordings**. The Downloads folder now has a file whose name starts with `beckon-recordings`. Keep it for step 7.

To carry on later, open the same file in the same browser. Your recordings stay on your PC until you bring them to the lab yourself.

## 3. Look at the server

Other programs already run on your server, so we look before we touch anything.

Open PowerShell on your PC: press the Windows key, type `powershell` and press Enter. Log in to the server. Put your own user name and address in the place of the two words in capitals:

```
ssh YOUR-USER@YOUR-SERVER
```

The first time, it asks whether you trust this server. Type `yes`. Then type the password of the server. Nothing appears while you type it, which is normal. The line then starts with your user name on the server, and everything you type in this window happens there.

Fetch the lab:

```
git clone https://github.com/nanu1605/beckon.git
```

This makes one new folder called `beckon` and changes nothing else. After a few lines you can type again.

Now make the report:

```
sudo bash beckon/infra/look-and-report.sh
```

It may ask for the password once more. It only reads. After about three seconds you see what the server is, what runs on it, and at the end whether the lab can run there. It leaves out keys, network addresses and web addresses, but read it once yourself.

Mark the whole report with the mouse, copy it with a right click, and paste it to me in the chat. **Wait for my answer before you go on.** If Docker is missing, we decide together, because installing it changes the server.

## 4. Start the lab

If you have closed the window in the meantime, log in to the server again as in step 3. Go into the folder of the lab:

```
cd ~/beckon/voice-lab
```

Make your own settings file from the example:

```
cp .env.example .env
```

Make it readable for you alone:

```
chmod 600 .env
```

Open it:

```
nano .env
```

A small editor opens. Move with the arrow keys, and paste with a right click.

- After `LAB_PASSWORD=`, type a password that you make up now: at least 12 letters, digits and dashes.
- Paste your two keys straight after `OPENROUTER_API_KEY=` and `GEMINI_API_KEY=`.
- Leave everything else as it is.

Save with Ctrl + O and Enter. Leave with Ctrl + X. Then build and start the lab:

```
sudo docker compose up --build --wait --wait-timeout 90
```

The first time takes a few minutes and prints a lot. It is ready when the last line ends with `Healthy`.

It now runs until you remove it, also after the server restarts. To change a key later, open the file again and repeat this last command.

When I tell you that there is a newer version, fetch it first and then repeat the last command too:

```
git pull
```

## 5. Open the tunnel

The lab is not open to the internet. Your PC reaches it through a tunnel inside your ssh login.

Open a **second** PowerShell window on your PC. Put in your user name and address again:

```
ssh -N -o ServerAliveInterval=30 -L 8787:127.0.0.1:8787 YOUR-USER@YOUR-SERVER
```

Type the password of the server. After that nothing more appears, and you cannot type a new command. That is right: the tunnel is open for as long as this window is.

You need the tunnel every time you use the lab. The first window can be closed.

## 6. Open the page

Open this address in Chrome or Edge:

<http://localhost:8787>

Type the password that you made up in step 4 and press **Sign in**. Later, when the browser asks for the microphone, choose **Allow**.

`localhost` means your own PC. The tunnel carries it on to the server.

## 7. Run the test

Plan about two hours for each of the three models. For half of that time the lab works alone, and you can spread it over several days.

**Bring in your recordings.** On the **Record** tab, open **Keep a copy, or bring recordings in** and choose the zip file from step 2.

**Try the lab without spending anything.** On the **Talk** tab, choose the voice model **Stand-in (no real voice, no cost)**. Press **Connect**, then **Start listening**, and say something. You hear a tone in place of a voice. That proves that the microphone, the tunnel and the lab all work.

**Then do this for A, for B and for C:**

1. On the **Talk** tab, talk for about five minutes, in English, in Hindi and in both at once. Speak over the assistant a few times. Press **Keep this reply** under the three best ones. Then press **End the talk** and give your ratings.
2. On the **Voices** tab, listen to every voice and rate it.
3. On the **Test set** tab, choose the voice model again at the top, because every tab has its own list. Then press **Run the test** three times:
   - recordings **Quiet room**, turn ends **Hands-free**
   - recordings **Quiet room**, turn ends **Push-to-talk**
   - recordings **With noise**, turn ends **Hands-free**

   The first two take about 15 minutes each. Keep the page in front, or the test pauses. Afterwards the lab shows the replies that only a person can judge.

   For A and B, play **Quiet room**, **Hands-free** once more with **The voice model** under **Who decides that you have finished**. It shows whether the model itself notices sooner that you have finished. C cannot do this.
4. Still on that tab, press **Run the interruption check** once.

**Let the lab work alone.** The last measurements run on the server. Log in to it as in step 3 and go into the folder:

```
cd ~/beckon/voice-lab
```

Once only, let a computer voice speak the lines for two scripted conversations. It takes a few minutes and costs less than ₹30:

```
sudo docker compose exec lab node src/cli/main.ts prepare-scripts
```

Now measure what a voice minute costs. This takes about half an hour, and you do not have to listen. For the other models, change the `A` at the end to `B` or `C`:

```
sudo docker compose exec lab node src/cli/main.ts cost --candidate A
```

Then let the lab play your commands once more, ten in each conversation. Some models do the first thing they are asked and only say that they did the next ones. This takes about a quarter of an hour. Change the letter in the same way:

```
sudo docker compose exec lab node src/cli/main.ts batch --candidate A --together 10
```

Last, let the lab talk to the model for 30 minutes without a break, to count lost connections:

```
sudo docker compose exec lab node src/cli/main.ts soak --candidate A
```

Leave the window open while they run. Each one ends with a line that starts with `Saved as`.

If the window closes or the connection breaks, do not start the command again. It goes on by itself on the server. After half an hour its result is on the **Results** tab, under **Saved runs**.

**Look at the results.** The **Results** tab compares all models with the targets. When everything is measured, print the numbers for the report, and paste them to me in the chat. They hold nothing that was said:

```
sudo docker compose exec lab node src/cli/main.ts report
```

## 8. Save a backup

On the **Results** tab, scroll to the end and click **Download everything the lab has stored**. You get one zip file whose name starts with `voice-lab`. It holds your recordings, all results, your ratings and the replies you kept.

Save it in a private folder. It has your voice in it, so never put it on GitHub: the repository is public. Do this after every day of testing, not only at the end.

## 9. Remove everything

Do this when the voice is chosen and the backup is safe on your PC. Log in to the server as in step 3 and go into the folder:

```
cd ~/beckon/voice-lab
```

Remove the lab with everything it stored:

```
sudo docker compose down --volumes --rmi all
```

Every line ends with `Removed`. Your recordings and results are now gone from the server.

Remove the older versions that updates may have left behind:

```
sudo docker image prune --force --filter label=com.docker.compose.project=beckon-voice-lab
```

Clear what Docker kept from building it:

```
sudo docker builder prune --all --force
```

This stops nothing and deletes no other program. If something else is built on this server, its next build takes longer.

Leave the folder:

```
cd ~
```

Delete it, with your keys in it. Type this one exactly:

```
rm -rf ~/beckon
```

Last, switch the keys off, so that nobody can ever use them: delete them at <https://openrouter.ai/keys> and at <https://aistudio.google.com/api-keys>. Close the window with the tunnel.

Docker itself stays on the server. Beckon needs it again later.

## If something goes wrong

| You see | Do this |
|---|---|
| `ssh` is not recognized | Windows has it switched off. Press the Windows key, type `optional features`, open it and add **OpenSSH Client**. Then open PowerShell again. |
| `Connection timed out` | The address is wrong, or the server is off. |
| `Permission denied` after the password | The user name or the password is wrong. Nothing is broken. Try again. |
| `git` or `docker` with `command not found` | That program is not on the server. Stop here and tell me. |
| `required variable LAB_PASSWORD is missing a value` | The settings file has no password yet. Go back to `nano .env` in step 4. |
| The start does not end with `Healthy` | Ask the lab what is wrong, with the command below this table. |
| `cannot listen to port: 8787` | A tunnel is already open in another window. Close that window and try again. If that does not help, restart your PC. |
| The browser cannot open the page | The tunnel is closed. Repeat step 5, then reload the page. |
| The page is open and says that the lab server does not answer | The tunnel is closed. Repeat step 5. Do not reload the page: press **Continue** or **Save it again**. |
| A model cannot be chosen, and something is "not set on the server" | Its key is missing. Put it into the file as in step 4 and start the lab again. |
| A message says that credit or a limit is used up | Stop, and tell me before you pay in more. What was measured so far is saved. Qwen needs about $1 in the OpenRouter account just to start. |

This shows the last lines the lab wrote. They never hold a key or anything you said, so you can send them to me:

```
sudo docker compose logs --tail 20
```

## Not needed now: an account at Alibaba

If Alibaba ever accepts your account, the lab can reach its Qwen voice directly. It then appears in the lists as a second Qwen model, "straight from Alibaba". Everything has to be in the region **Singapore**.

1. Set the cap first: open <https://modelstudio.console.alibabacloud.com/costing-balance/budget>, click **Set Budget**, enter the amount and switch on **Stop Service When Budget Reached**.
2. Make a key at <https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key>. It is shown only once and goes into `DASHSCOPE_API_KEY`.
3. Copy the **Workspace ID** of the workspace that the key belongs to, from <https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/workspace>. It goes into `DASHSCOPE_WORKSPACE_ID`. A new workspace needs the scope **International**, because this voice is offered only there.
