# The voice lab

This is the test that chooses Beckon's voice (Phase 0). It compares three voice models: you talk to them, and your recorded commands are played to them. The lab measures how quickly they answer, how often they do the right thing, and what they cost.

Nothing really happens on your PC. When a voice says "Chrome is open", the lab has only pretended.

**Most of it is done.** I have measured all three models from a computer in a data centre, and you have rated the voices. The [results so far](../docs/phase-reports/phase-0-first-results.md) suggest C, the backup chain.

**Two things are left, both in [step 7](#7-run-the-test):**

1. **Listen to a small page** on your phone, for five minutes. You can do that at any time.
2. **Paste one line on your server** in Mumbai. The lab then works alone for half an hour and shows how quick C is from there. For this you need steps 1, 3 and 4, once.

Steps 2, 5, 6 and 8 are only for the long test, if you want to talk to C yourself for an hour. Nobody gets into the lab without your password, and step 9 removes it again.

**It costs** less than ₹100, out of the money that you have already paid in. The server costs nothing extra.

**You need** the login of your server. For the long test you also need a Windows PC with a microphone, and Chrome or Edge.

**The steps**

1. [Make two keys](#1-make-two-keys)
2. [Save your recordings](#2-save-your-recordings)
3. [Look at the server](#3-look-at-the-server)
4. [Start the lab](#4-start-the-lab)
5. [Give the page an address](#5-give-the-page-an-address)
6. [Open the page](#6-open-the-page)
7. [Run the test](#7-run-the-test)
8. [Save a backup](#8-save-a-backup)
9. [Remove everything](#9-remove-everything)

If a step does not go as described, look at [If something goes wrong](#if-something-goes-wrong).

## 1. Make two keys

A **key** is a long password that lets the lab use an AI service. Whoever has it can spend your money. The lab on your server gets two keys of its own. For the short test the first one, from OpenRouter, is enough:

- Keep both in a password manager until step 4. OpenRouter shows a key only once.
- Type them only into the file on your server in step 4. Never send a key in a chat or an e-mail, not even to me.

**OpenRouter**, for A and C: open <https://openrouter.ai/keys> and create a key. Name it `beckon server` and set its credit limit to **3**. That is the cap in dollars: when it is used up, the key stops working. The key starts with `sk-or-`.

**Google**, for B: open <https://aistudio.google.com/api-keys>, click **Create API key**, choose the project you set up billing for, and copy the key. If it asks for a name, type `beckon server`.

If you start from the beginning one day, [the accounts](#the-accounts) are described at the end.

## 2. Save your recordings

**Only for the long test.** I send you the file `beckon-recordings-checked.zip` in the chat. Save it on your PC and keep it for step 7. It holds 117 of your 120 recordings. The other three have to be made again, and the lab asks for them in step 7.

## 3. Look at the server

Other programs already run on your server, so we look before we touch anything.

Log in to the server the way you always do. Everything that you type in that window happens on the server.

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

If you have closed the window in the meantime, log in to the server again. Go into the folder of the lab:

```
cd ~/beckon/voice-lab
```

Fetch the newest version, because the lab may have changed since step 3:

```
git pull
```

Make your own settings file from the example:

```
cp .env.example .env
```

Make it readable for you alone:

```
chmod 600 .env
```

Let the server make up a password for the test page. This writes it into the file and shows it:

```
sed -i "s/^LAB_PASSWORD=.*/LAB_PASSWORD=$(tr -dc 'a-z0-9' </dev/urandom | head -c 20)/" .env; grep LAB_PASSWORD .env
```

Copy the 20 letters and digits after the `=` into your password manager. You need them in step 6. Then open the file:

```
nano .env
```

A small editor opens. Move with the arrow keys, and paste with a right click.

- Paste your two keys straight after `OPENROUTER_API_KEY=` and `GEMINI_API_KEY=`.
- Leave everything else as it is.

Save with Ctrl + O and Enter. Leave with Ctrl + X. Then build and start the lab:

```
sudo docker compose up --build --wait --wait-timeout 90
```

The first time takes a few minutes and prints a lot. It is ready when the last line ends with `Healthy`.

It now runs until you remove it, also after the server restarts. To change a key later, open the file again and repeat this last command. When I tell you that there is a newer version, type `git pull` and then this last command.

## 5. Give the page an address

**Only for the long test.** The lab runs now, but nobody can reach it from outside, not even you. This gives its page a temporary address on the internet:

```
sudo docker compose up --wait --wait-timeout 90 address
```

It is ready when the last lines end with `Healthy`. Now let the lab show you the address:

```
sudo docker compose logs address | grep -oE 'https://[a-z0-9]+-[a-z0-9-]+\.trycloudflare\.com' | tail -1
```

It looks like `https://four-random-words-here.trycloudflare.com`. This is what you should know about it:

- It comes from Cloudflare, free of charge, and is meant for tests like this one. No port of your server is opened, and none of your websites, domains or accounts is touched.
- Nobody can guess it. Whoever knew it would still need your password, and has to wait a minute after five wrong ones. Do not pass it on.
- What you say goes through Cloudflare on its way to your server.
- It stays the same until the server restarts. Then there is a new one, and the second command shows it.

When you stop for the day, you can switch it off. The lab and your results stay. To go on, start again with this step:

```
sudo docker compose rm --stop --force address
```

## 6. Open the page

**Only for the long test.** Open the address from step 5 in Chrome or Edge on your PC. If the browser cannot find it, wait a minute and reload the page: a new address takes a moment to be known everywhere.

Paste the password from step 4 and press **Sign in**. Later, when the browser asks for the microphone, choose **Allow**.

## 7. Run the test

I have already played your commands to C and let it talk for 30 minutes without a break, from the data centre. Two short things are left that only you can do.

**Listen for five minutes.** I send you the address of a small page in the chat. It works on your phone. You hear short exchanges: a computer voice asks, then comes the pause, then the real answer. The pauses are about as long as I expect them from India. Answer the five short questions, press **Copy my answers** and paste them to me.

**Let your server measure the delay from Mumbai.** For this you need steps 1, 3 and 4, once. Log in to the server and paste this line:

```
cd ~/beckon/voice-lab && git pull && sudo docker compose up --build --wait --wait-timeout 90 && sudo docker compose exec lab sh -c 'node src/cli/main.ts prepare-scripts && node src/cli/main.ts cost --candidate C --session long'
```

It fetches the newest version, starts the lab again, lets a computer voice speak a conversation, and then talks to C for 20 minutes. In all it takes about half an hour, and you need neither the page nor a microphone.

- The server may ask for your password once more. Stay until you see `lines to speak` or `spoken already`. That can take a few minutes. If the window closes before that, paste the line again.
- After that the work goes on by itself, even if the window closes. Only do not talk to a model on the page meanwhile, because two conversations at once would have to wait for each other.
- At the end you see a line with `voice minutes`, a small table and a line that starts with `Saved as`. Copy all three and paste them to me. They hold only numbers.
- If it ends in any other way, copy the last ten lines to me. Nothing is lost, and the same line can be pasted again.

Was the window closed? Then this shows the times half an hour later. Copy the table and paste it to me. If it says `not measured`, wait ten minutes and try it once more:

```
sudo docker compose -p beckon-voice-lab exec -T lab node src/cli/main.ts report | sed -n '/^## Times/,/^## Right/p'
```

That is all I need. It measures C only, between Mumbai and the AI services. The spec also asks for A and B, and for the way from your PC to the server. I would leave these out, because C is the suggestion. The long test shows them.

### The long test: on your PC

Plan about an hour. The lab keeps everything, so you can stop at any time and carry on later.

**Bring in your recordings.** On the **Record** tab, open **Keep a copy, or bring recordings in** and choose `beckon-recordings-checked.zip`. The lab then shows the first sentence that is missing. Press **Switch on the microphone**, then the Space key, and read it aloud. The lab notices when you have finished and shows the next one. Press Space again before each sentence:

- "Open Chrome." and "What's on my screen?" in a quiet room
- "Chrome khol do." with the fan or the music on. Press **Start round 2** for it.

Then switch the fan or the music off again. With music on, C answers about half a second later, and the times of your talk would be wrong.

**Try the lab without spending anything.** On the **Talk** tab, choose the voice model **Stand-in (no real voice, no cost)**. Press **Connect**, then **Start listening**, and say something. You hear a tone in place of a voice. That proves that the microphone, the connection and the lab all work. Then press **End the talk**. The lab asks for ratings now: press **Skip**, because there is nothing to rate here.

**Talk to C for ten minutes.** Still on the **Talk** tab, choose **C. Backup chain through OpenRouter**. Talk to Sterling for about five minutes, in English, in Hindi and in both at once. Speak over him a few times. Press **Keep this reply** under the three best ones. Then press **End the talk** and give your ratings. After that, choose the character **Vesper** and do the same.

**Compare how quick the others are.** Talk to **A** for about two minutes and to **B** for about two minutes. Keep three replies of each and give your ratings. If B says that its credit is used up, leave it out. Do not pay in more for it.

**Play your commands to C once more,** this time from your PC through Mumbai. On the **Test set** tab, choose C again at the top, because every tab has its own list. Then press **Run the test** twice:

- recordings **Quiet room**, turn ends **Hands-free**. It takes about 15 minutes.
- recordings **With noise**, turn ends **Hands-free**. It takes about 3 minutes.

Keep the page in front, or the test pauses. After each run the lab shows the replies that only a person can judge, about 20 after the first one. Listen to them and press **Yes** or **No** before you start the next run, because the next run clears the list. What you left out is still on the **Results** tab, but only as text.

**Send me the numbers.** This prints them on the server:

```
sudo docker compose -p beckon-voice-lab exec -T lab node src/cli/main.ts report | sed '/^## Plan limits/,$d'
```

Scroll up to the line that starts with `Made by the report command`, mark everything from there to the end, and paste it to me in the chat. It holds nothing that was said.

## 8. Save a backup

**Only for the long test.** On the **Results** tab, scroll to the end and click **Download everything the lab has stored**. You get one zip file whose name starts with `voice-lab`. It holds your recordings, all results, your ratings and the replies you kept.

Save it in a private folder. It has your voice in it, so never put it on GitHub: the repository is public. Do this after every day of testing, not only at the end.

## 9. Remove everything

Do this when the voice is chosen. After the long test, make the backup of step 8 first. Log in to the server and go into the folder:

```
cd ~/beckon/voice-lab
```

Remove the lab with everything it stored, and its address:

```
sudo docker compose --profile address down --volumes --rmi all
```

The lines end with `Removed`. Your recordings and results are now gone from the server, and the address leads nowhere.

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

Last, switch off the two keys of this server, so that nobody can ever use them: delete the ones called `beckon server` at <https://openrouter.ai/keys> and at <https://aistudio.google.com/api-keys>. The keys of the test in the data centre are other ones. I tell you when to delete those.

Docker itself stays on the server. Beckon needs it again later.

## If something goes wrong

| You see | Do this |
|---|---|
| `git` or `docker` with `command not found` | That program is not on the server. Stop here and tell me. |
| `no configuration file provided: not found` | You are not in the folder of the lab. Type `cd ~/beckon/voice-lab` and try again. |
| `required variable LAB_PASSWORD is missing a value` | The settings file has no password yet. Repeat the command of step 4 that makes one up. |
| The start does not end with `Healthy` | Ask the lab what is wrong, with the command below this table. |
| The first command of step 5 does not end with `Healthy` | Type it once more. If it fails again, send me what this shows: `sudo docker compose -p beckon-voice-lab logs --tail 20 address` |
| The browser cannot open the page | Wait a minute and reload it. If that does not help, let step 5 show you the address again: it may be a new one. |
| The page is open and says that the lab server does not answer | Check the internet connection of your PC. Do not reload the page: press **Continue** or **Save it again**. |
| A model cannot be chosen, and something is "not set on the server" | Its key is missing. On the server, type `cd ~/beckon/voice-lab` and then `nano .env`. Do not copy the example again, because that would empty the file. Put the key in, save, and repeat the last command of step 4. |
| The OpenRouter balance is "so low that this turn had to wait" | Nothing is wrong. Its delay does not count. If you see it in more than 10 of the 100 sentences, tell me before you pay in more. |
| A message says that credit or a limit is used up | Stop, and tell me before you pay in more. What was measured so far is saved. Qwen needs about $1 in the OpenRouter account just to start. |

This shows the last lines the lab wrote. They never hold a key or anything you said, so you can send them to me:

```
sudo docker compose -p beckon-voice-lab logs --tail 20 lab
```

## Not needed now: the whole test of a model

This is the way to test another model later. In the data centre, A, B and C went through the parts that need no person. **Push-to-talk** was tried only with C, and **The voice model** with none of them. It takes about two hours for each model, and for half of that time the lab works alone.

1. On the **Talk** tab, talk for about five minutes. Keep the three best replies and give your ratings.
2. On the **Voices** tab, listen to every voice and rate it.
3. On the **Test set** tab, press **Run the test** three times:
   - recordings **Quiet room**, turn ends **Hands-free**
   - recordings **Quiet room**, turn ends **Push-to-talk**
   - recordings **With noise**, turn ends **Hands-free**
4. For A and B, play **Quiet room**, **Hands-free** once more with **The voice model** under **Who decides that you have finished**. It shows whether the model itself notices sooner that you have finished. C cannot do this.
5. Still on that tab, press **Run the interruption check** once.

The rest runs on the server, in the folder `~/beckon/voice-lab`. Change the letter at the end for another model.

Once only, let a computer voice speak the lines for two scripted conversations. It takes a few minutes and costs less than ₹30:

```
sudo docker compose exec lab node src/cli/main.ts prepare-scripts
```

What a voice minute costs. It takes about half an hour:

```
sudo docker compose exec lab node src/cli/main.ts cost --candidate A
```

Your commands once more, ten in each conversation. Some models do the first thing they are asked and only say that they did the next ones. It takes about a quarter of an hour:

```
sudo docker compose exec lab node src/cli/main.ts batch --candidate A --together 10
```

30 minutes without a break:

```
sudo docker compose exec lab node src/cli/main.ts soak --candidate A
```

## The accounts

You have both already. These notes are for a new start. The pages were checked against the official help pages on 25 December 2026.

| Service | What it tests | Pay in for the whole test |
|---|---|---|
| OpenRouter | A (Qwen) and C (the backup chain) | $14, plus a fee of $0.80 |
| Google AI Studio | B (Gemini Live) | $12 |

Tax may be added. Think of the money as spent: OpenRouter gives refunds only within 24 hours, and Google gives none. Each service stops when the money is used up.

**OpenRouter:** create an account at <https://openrouter.ai>. Open <https://openrouter.ai/settings/credits>, click **Add Credits**, and leave automatic top-up switched off. Pay in a few days before the test, because for the first days after that a new account may send only a few requests a minute to some models. For the whole test, set the credit limit of the key in step 1 to **14**. If OpenRouter made a key for you when you signed up, do not use it. Its limit is $100.

**Google AI Studio:** open <https://aistudio.google.com/api-keys>, sign in with a Google account and accept the terms. Next to your project, click **Set up billing** and fill in your details and your card. If you may choose between Prepay and Postpay, take **Prepay**, and leave auto-reload switched off. Then open <https://aistudio.google.com/spend>, click **Edit spend cap** under **Monthly spend cap** and enter **12**. The free level is not enough. It allows only 20 requests a day, and Google may use what you say there to improve its products.

**Alibaba** refuses accounts from India, so its Qwen voice is reached through OpenRouter ([decision 0003](../docs/decisions/0003-qwen-through-openrouter.md)).

## Not needed now: an account at Alibaba

If Alibaba ever accepts your account, the lab can reach its Qwen voice directly. It then appears in the lists as a second Qwen model, "straight from Alibaba". Everything has to be in the region **Singapore**.

1. Set the cap first: open <https://modelstudio.console.alibabacloud.com/costing-balance/budget>, click **Set Budget**, enter the amount and switch on **Stop Service When Budget Reached**.
2. Make a key at <https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key>. It is shown only once and goes into `DASHSCOPE_API_KEY`.
3. Copy the **Workspace ID** of the workspace that the key belongs to, from <https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/workspace>. It goes into `DASHSCOPE_WORKSPACE_ID`. A new workspace needs the scope **International**, because this voice is offered only there.
