# Your part of Phase 1

The app and its server are built and tested. The server now needs a home, and a few accounts that only you can open. Everything here is free.

**To try the app for the first time, steps 1, 2, 6 and 8 are enough.** The others can follow in the same week. Until then, step 6 says "missing" behind Google, Backup and Watcher, and that is right.

**When you have done steps 3, 4 and 5, do step 6 once more.** Only then does the server get their keys. It asks only for what is still missing.

| Step | What for |
|---|---|
| 1. A web address | The app finds the test server |
| 2. Emails | The codes for signing in |
| 3. Google | "Continue with Google" |
| 4. A storage | The nightly copies of the database |
| 5. An alarm for the copies | You get an email if one is missing |
| 6. The server | One line that sets everything up |
| 7. A look from outside | You get an email if the server is down |
| 8. The app | Gate 1 |

Keep the keys from steps 2 to 5 in your password manager until step 6. **Never paste a key into the chat.** The names of the buttons can differ a little from what you see here.

## 1. A web address

Your server does not answer strangers. So Beckon comes to it through Cloudflare, most likely like your other websites ([more about this](decisions/0008-through-cloudflare.md)).

1. Open [dash.cloudflare.com](https://dash.cloudflare.com), choose your domain `jainavinfotech.in`, and open **DNS**, then **Records**.
2. Click **Add record**, enter the following, and click **Save**:

   | Type | Name | IPv4 address | Proxy status |
   |---|---|---|---|
   | A | `beckon-staging` | The IP address of your server in Mumbai: four numbers with dots. Your hosting company shows it in its control panel, beside the server | On, so that it says **Proxied** and the cloud is orange |

3. Wait five minutes before you go on with step 6. Whoever asks for the address too early may be told for half an hour that it does not exist.

**If you already have a line `staging.beckon` from the first try, do not add a new one.** Click **Edit** at its right end, change the name to `beckon-staging`, turn on the switch under Proxy status, and click **Save**. This also hides the address of your server again.

## 2. Emails: Resend

1. Open an account at [resend.com](https://resend.com) with the company's email address.
2. Open **Domains**, choose **Add domain**, and enter `beckon.jainavinfotech.in`. If you may choose a region, take Tokyo.
3. Resend shows three or four records. One button adds them to Cloudflare. You can also copy them to the same place as in step 1.
4. Wait until the domain says **Verified**. That often takes a quarter of an hour.
5. Open **API keys** and create a key with **Sending access** for this domain only. Save it. It starts with `re_`.

## 3. Google

1. Open [console.cloud.google.com](https://console.cloud.google.com) with the company's Google account, and create a project named `Beckon Test`.
2. In the menu, open **Google Auth platform**, then **Branding**, and click **Get started**. The app name is `Beckon`. Enter an email address for support.
3. For the audience, choose **External**. Never choose "Personal": that cannot be changed later.
4. Enter an email address that somebody reads, agree to the policy, and click **Create**.
5. Open **Clients**, then **Create client**. The type is **Desktop app**, and the name `Beckon for Windows`.
6. Click **Download JSON** at once and keep the file safe, because Google never shows the secret again.
7. Open **Audience**, and under **Test users** add the Google address of everybody who will try the app, also your own. Leave the status on "Testing".

Step 6 asks for two things from this file. Open it with Notepad. The client ID stands behind `client_id`, and the client secret behind `client_secret`: it starts with `GOCSPX-`. Copy each one without the quotation marks.

## 4. A storage: Backblaze B2

1. Open an account for **B2 Cloud Storage** at [backblaze.com](https://www.backblaze.com/cloud-storage). Choose the region **EU Central**, because it cannot be changed later. Switch on the sign-in with two steps.
2. Create a bucket: choose **Private**, and switch **Object Lock** on. Note its name and its **endpoint**, such as `s3.eu-central-003.backblazeb2.com`.
3. Open the settings of its Object Lock. For the default retention, choose the mode **Compliance** and enter **14** days. Look at the number twice before you save it: nobody can delete a copy earlier then, not even you.
4. In its **Lifecycle settings**, choose your own rules and add these two. Without them the copies would stay for ever, although deleted accounts have to be gone after 30 days.

   | File path | Days till hide | Days till delete |
   |---|---|---|
   | `daily/` | 14 | 1 |
   | `weekly/` | 28 | 1 |

5. Open **Application keys** and add a key for this one bucket, with the access **Write only**. Save the `keyID` and the `applicationKey`.

The copies are locked before they leave your server. Step 6 shows you the only key that opens them. Without that key, the copies are worthless.

## 5. An alarm for the copies: Healthchecks.io

1. Open an account at [healthchecks.io](https://healthchecks.io), and add a check named `Nightly backup`, with a period of **1 day** and a grace time of **2 hours**.
2. Copy its address. It starts with `https://hc-ping.com/`.

## 6. The server

Sign in to your server as before, and paste this line:

```bash
d=$(mktemp -d) && git clone --quiet --depth 1 https://github.com/nanu1605/beckon.git "$d" && sudo bash "$d/infra/staging/set-up.sh"
```

1. It looks at what is there and asks for your keys. A key stays invisible while you paste it.
2. It says exactly what it would change, and does nothing before you type `yes`. For your other projects it means one thing: their open live connections, such as chats, are cut once and connect again. So choose a quiet moment.
3. If you have the storage from step 4, it now shows the key for the backups. Save it in your password manager, and best also on paper. Only then type `saved`. If it ever shows you another one, that one counts from then on.
4. Wait until you see the word RESULT. That can take several minutes, and sometimes nothing moves. Leave the window open.

**Then copy everything from RESULT on, and send it to me.** Nothing in it is secret. If the line "Web address" does not say "works, through Cloudflare", stop here and wait for my answer: the app cannot work yet.

You can paste the line again at any time. It asks only for what is still missing. To enter a key once more, put ` --ask-again` at its end: then it asks for all of them, and where you press only Enter, the present one stays.

## 7. A look from outside: UptimeRobot

1. Open an account at [uptimerobot.com](https://uptimerobot.com).
2. Add a monitor of the type **HTTP(s)** with the address `https://beckon-staging.jainavinfotech.in/health`, every 5 minutes, and tick your email address. If you already have one with an older address, open it, click **Edit** and change the address.

## 8. The app: Gate 1

1. On your PC, open **Windows Security**, then **App & browser control**, then **Smart App Control settings**. If it says **On**, stop and tell me: it would block the installer, because the app is not signed before Phase 9. If it says "Off" or "Evaluation", go on. Windows 10 does not have this setting: go on there too.
2. Download the installer to your PC. I send it to you in the chat.
3. Start it. Windows says that it has protected your PC, because the app is not signed yet. Click **More info**, then **Run anyway**. It must not ask for an administrator. If an older Beckon is already there, leave everything as the installer suggests it: click **Next** on each page, and **OK** when it says that Beckon is running.
4. Sign in, and look around:

   - The orb stands at the bottom right. Drag it somewhere else.
   - Press **Alt + Shift + Space** in any program, type something and press Enter. The answer is a fixed sentence: the assistant itself comes in Phase 2.
   - Press Esc. You are back in the program where you were.
   - In the main window, choose another shortcut.
   - The small icon beside the clock opens the main window. With a right click on it, you can quit the app. Windows may keep it behind the little arrow.

After a restart of your PC, start the app yourself. It starts together with Windows from Phase 5 on.

Then tell me what you think. After your go-ahead, Phase 2 begins: the voice.

## If something does not work

| What you see | What to do |
|---|---|
| `fatal:` right after you have pasted the line of step 6 | GitHub could not be reached. Wait a minute and paste the line again |
| "Stopped: ..." | Send it to me. Nothing was changed |
| "It is not finished yet" | Send me what stands below "4. WORKING", but never a line with `AGE-SECRET-KEY` |
| Web address: "does not exist yet" | Do step 1, wait half an hour, and do step 6 again |
| Web address: "leads straight to this machine" | The cloud in step 1 has to be orange. Change it, wait five minutes, and do step 6 again |
| Web address: "does not work yet", for another reason | Send me RESULT. The line "Details" tells me where it is stuck |
| The app says that the server doesn't answer | Open `https://beckon-staging.jainavinfotech.in/health` in your browser. If you see `"status":"ok"`, you probably have an older app: install the newest one that I sent. Otherwise do step 6 again and send me RESULT |
| Emails: "does not work: ... not verified" | In Resend, the domain has to say "Verified" (step 2). Then do step 6 again |
| Emails: "API key is invalid", or Google: "does not know this client ID" | The key is wrong. Do step 6 again with ` --ask-again` at the end of the line |
| Emails or Google: "does not work", for another reason | Do step 6 again in a while. If it still says the same, send me RESULT |
| Backup: "did not work: ... 403" | The key from step 4 is wrong, or it is not for this bucket. Make a new one with **Write only**, and do step 6 again with ` --ask-again` |
| Backup: "did not work", for another reason | Send me RESULT |
| No email with a code | Look in the spam folder |
| Google says that access is blocked | Add this Google address under "Test users" in step 3 |
| You want the version before back | On the server: `sudo bash /opt/beckon-staging/update.sh --back` |
