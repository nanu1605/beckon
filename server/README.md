# Beckon's server

Accounts, devices and the connection to the apps (spec section 12). The assistant itself comes in Phase 2.

| Folder | What is in it |
|---|---|
| `src/app.ts` | Puts everything together. All addresses of the HTTP interface are here (12.6) |
| `src/auth/` | Signing in with Google and with a code by email, and the tokens (12.2, 17.4) |
| `src/devices/` | One PC and one phone for each account, and moving to another one (12.3) |
| `src/gateway/` | The connection of each app, and the messages that wait while it is down (12.4) |
| `src/users/`, `src/plans/` | The account, its settings, and the plan with its limits |
| `src/mail/` | Emails. The service can be changed in one place |
| `src/jobs/` | Deletes what is no longer needed, once an hour |
| `src/backup/` | Locks the nightly copy of the database and puts it into a storage elsewhere (12.12). `infra/staging` starts it |
| `src/lib/log.ts` | The log. Only a fixed list of fields gets through, and never any content (5.5) |
| `migrations/` | The tables. They run by themselves at every start |
| `data/` | Domains of throwaway email addresses |

## Working on it

It needs Node 22.19 or later and the programs of PostgreSQL 16 or later. Node runs the TypeScript files directly, so there is no build.

```
npm ci
npm run typecheck
npm test
```

The tests start a database of their own and play Google and the email service themselves. No key and no internet are needed. With `TEST_DATABASE_URL` they use that server instead, as on GitHub.

## Settings

| Name | What it is |
|---|---|
| `BECKON_ENV` | `local`, `staging` or `production` |
| `DATABASE_URL` | Where the database is |
| `TOKEN_KEY` | 32 or more random bytes in base64. Changing it signs everybody out for a moment: the apps get new tokens by themselves |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | For "Continue with Google". Without them, only email works |
| `MAIL_PROVIDER` | `resend`, `none`, or `folder` for local use |
| `MAIL_API_KEY`, `MAIL_FROM`, `MAIL_REPLY_TO` | For the email service |
| `MAIL_DAILY_LIMIT` | Codes in 24 hours, all users together. 100 if it is missing |
| `PORT` | 8080 if it is missing |

The nightly copy has settings of its own (`BACKUP_...` in `infra/staging/compose.yml`), which the server never sees.

What the owner can change without a new version stands in the database: the table `plans` with all limits, and the table `settings`.

## Rules that are easy to break

- A refusal that has to leave a trace, such as a wrong code that is counted, is **returned** from a transaction and never thrown inside it. An error undoes everything.
- No text of an error goes into the log. Only its kind, its code and its place do.
- An open connection outlives the 15 minutes of its token. So whoever signs a device out also closes its connection.
