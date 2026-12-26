# 0006: Working choices for the foundations

**Date:** 26 December 2026
**Decided by:** Claude Code, as defaults the owner is told about at Gate 1 and can change

The specification leaves these open, or asks to check them first. Numbers in brackets are its sections.

## Services

| Choice | Why |
|---|---|
| Emails go through **Resend**, from `beckon.jainavinfotech.in` | Free for 100 a day, without a card, and it can be used on the same day. The address is separate, so the company's other mail is not affected. Before launch, Zoho ZeptoMail is the second one to set up: about ₹150 for 10,000 emails |
| The nightly copies go to **Backblaze B2** in Amsterdam | Free up to 10 GB. The server's key can only add files, and for 14 days nobody can delete one. B2 has no place in India, but the copies are locked with the owner's key before they leave the server |
| **UptimeRobot** looks at the server from outside, and **Healthchecks.io** notices a missing copy | Both are free, and a company may use them. One of them alone cannot do both |

On 26 December, the set-up on the owner's server checked the key of Resend and put the first copy into the storage. Each of the four can be replaced in one place.

## The test server (12.12)

| Choice | Why |
|---|---|
| The server fetches the newest tested version by itself, every three minutes. GitHub does not log in to it | The server can only be reached through the owner's own tunnel, and this way no key for it lies at GitHub. If a new version does not start, the one before comes back by itself. The settings, the limits and the scripts change only when the owner runs the set-up |
| A database change only ever adds what the version before can do without | Otherwise the way back would not work |
| The web server that is already there gets one more address, after the owner's yes. Beckon meets it in a network of its own | Beckon shares no network with the other projects and does not find their programs by name. It can still reach what the machine itself has open, such as a port that another project has opened for everybody. If that web server uses other settings than its file says, the script stops before it changes anything. How the address leads there is in [decision 0008](0008-through-cloudflare.md) |
| 14 daily and 4 weekly copies, not 8 | Deleted data has to be gone after 30 days (12.10). Already named in the [spec review](../spec-review.md) |

## The server

| Choice | Why |
|---|---|
| Google opens an account only for addresses at Gmail or of a company that uses Google Workspace. Everybody else signs in with a code | Google goes on naming an address that has long belonged to somebody else. That person would keep a key to the new holder's account |
| One internet address can ask for 20 codes a day, and all together for 100 | Otherwise one stranger could use up the emails of the whole day |
| An older refresh token is accepted for 10 minutes | If the answer of the server gets lost, the PC would otherwise be signed out as if its token had been stolen |

## The Windows app

| Choice | Why |
|---|---|
| Installer for one user, made with NSIS, 4 MB | It never asks for an administrator. WebView2 is part of Windows 11 and of nearly every Windows 10. Where it is missing, the installer fetches it for this user only |
| The pages are made with Preact | The smallest way to build them. The specification leaves it open (5.1) |
| The shortcuts use `global-hotkey` 0.11 directly, not Tauri's plugin | The plugin holds an older one that notices a release up to 50 ms late and does not say when a shortcut is taken |
| `windows` 0.62, not the newest 0.101 | It is the one that Tauri 2.13 uses. Two of them would not fit together |
| Tapping the shortcut again leaves the bar open | The specification closes it only with Esc or a click elsewhere (7.9, 13.2). What was typed before a click elsewhere is still there when the bar opens again |
| An answer stays for 6 seconds and 0.06 seconds more for each letter | The 6 seconds of 13.2 begin when speech ends, and reading takes about as long as listening |
| Started by hand, the main window opens. Started with Windows, it will stay closed (Phase 5) | Otherwise nothing seems to happen after a click on the icon |
| The small windows have no soft shadow | They are cut to their shape, so that a click beside them goes to the program below. A shadow would need a wide strip around them that swallows clicks |
| No text names the product directly | The name can still change (17.9). It stands in `shared/app-identity.json` (5.4). The settings of the installer repeat it, and a test compares the two |

The shortcuts and the look of the small windows were for the owner to decide: [decision 0007](0007-shortcuts-and-small-windows.md).
