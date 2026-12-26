# Your part of Phase 1

The app and its server are built and tested. The server now needs a home, and a few accounts that only you can open. Everything here is free.

**To try the app for the first time, steps 1, 2, 6 and 8 are enough.** The others can follow in the same week. Step 6 can be repeated at any time: it only asks for what is still missing.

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

Open the place where you manage the domain `jainavinfotech.in`, and add one record:

| Type | Name | Value |
|---|---|---|
| A | `staging.beckon` | The IP address of your server in Mumbai |

If this is at Cloudflare, click on the orange cloud beside the record, so that it turns grey ("DNS only"). Otherwise there is no certificate for this address.

## 2. Emails: Resend

1. Open an account at [resend.com](https://resend.com) with the company's email address.
2. Open **Domains**, choose **Add domain**, and enter `beckon.jainavinfotech.in`. If you may choose a region, take Tokyo.
3. Resend shows three or four records. If your domain is at Cloudflare, one button adds them. Otherwise copy them to the same place as in step 1.
4. Wait until the domain says **Verified**. That often takes a quarter of an hour.
5. Open **API keys** and create a key with **Sending access** for this domain only. Save it. It starts with `re_`.

## 3. Google

1. Open [console.cloud.google.com](https://console.cloud.google.com) with the company's Google account, and create a project named `Beckon Test`.
2. In the menu, open **Google Auth platform**, then **Branding**, and click **Get started**. The app name is `Beckon`. Enter an email address for support.
3. For the audience, choose **External**. Never choose "Personal": that cannot be changed later.
4. Enter an email address that somebody reads, agree to the policy, and click **Create**.
5. Open **Clients**, then **Create client**. The type is **Desktop app**, and the name `Beckon for Windows`.
6. Click **Download JSON** at once and keep the file safe. It holds the client ID and the client secret, and Google never shows the secret again.
7. Open **Audience**, and under **Test users** add the Google address of everybody who will try the app, also your own. Leave the status on "Testing".

## 4. A storage: Backblaze B2

1. Open an account for **B2 Cloud Storage** at [backblaze.com](https://www.backblaze.com/cloud-storage). Choose the region **EU Central**, because it cannot be changed later. Switch on the sign-in with two steps.
2. Create a bucket. It is **private**, and **Object Lock** is on. Note its name and its **endpoint**, such as `s3.eu-central-003.backblazeb2.com`.
3. In the settings of its Object Lock, set the standard to **14 days**, mode **compliance**. Nobody can delete a copy earlier then, not even you.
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
cd ~ && (git -C beckon pull --quiet || git clone --quiet https://github.com/nanu1605/beckon.git) && sudo bash beckon/infra/staging/set-up.sh
```

It looks at what is there and asks for your keys. Then it says exactly what it would change, and does nothing without your yes. For your other projects it means one thing: their open live connections, such as chats, are cut once and connect again. So choose a quiet moment.

If you have the storage from step 4, it also shows the key for the backups once. Save it in your password manager, and best also on paper.

**Then copy everything from the word RESULT on, and send it to me.** Nothing in it is secret. If it says "Stopped", send me that instead. Nothing was changed then.

## 7. A look from outside: UptimeRobot

1. Open an account at [uptimerobot.com](https://uptimerobot.com).
2. Add a monitor of the type **HTTP(s)** with the address `https://staging.beckon.jainavinfotech.in/health`, every 5 minutes, and tick your email address.

## 8. The app: Gate 1

1. On your PC, open **Windows Security**, then **App & browser control**, then **Smart App Control settings**. If it says **On**, stop and tell me: it would block the installer, because the app is not signed before Phase 9.
2. Download the installer. I send you the link in the chat. You have to be signed in to GitHub, and it comes as a zip file.
3. Open the zip file and start the installer. Windows says that it has protected your PC, because the app is not signed yet. Click **More info**, then **Run anyway**. It must not ask for an administrator.
4. Sign in, and look around:

   - The orb stands at the bottom right. Drag it somewhere else.
   - Press **Alt + Shift + Space** in any program, type something and press Enter. The answer is a fixed sentence: the assistant itself comes in Phase 2.
   - Press Esc. You are back in the program where you were.
   - In the main window, choose another shortcut.
   - The small icon beside the clock opens the main window. Windows may keep it behind the little arrow.

Then tell me what you think. After your go-ahead, Phase 2 begins: the voice.

## If something does not work

| What you see | What to do |
|---|---|
| "Stopped: ..." in step 6 | Send it to me. Nothing was changed |
| "Web address: does not answer yet" | Check step 1. The certificate can take a few minutes after that. Then start step 6 again |
| "Backup: did not work: ... 403" | The key in step 4 is not for this bucket, or not "Write only". Make a new one, and run the line of step 6 with ` --ask-again` at its end |
| No email with a code | Look in the spam folder. In Resend, the domain has to say "Verified" |
| Google says that access is blocked | Add this Google address under "Test users" in step 3 |
| You want the version before back | On the server: `sudo bash /opt/beckon-staging/update.sh --back` |
