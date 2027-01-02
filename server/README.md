# Beckon's server

Accounts, devices, the connection to the apps, the assistant that talks and answers what is typed, and what it can do (spec sections 7 to 12).

| Folder | What is in it |
|---|---|
| `src/app.ts` | Puts everything together. All addresses of the HTTP interface are here (12.6) |
| `src/auth/` | Signing in with Google and with a code by email, and the tokens (12.2, 17.4) |
| `src/devices/` | One PC and one phone for each account, and moving to another one (12.3) |
| `src/gateway/` | The connection of each app, and the messages that wait while it is down (12.4) |
| `src/users/`, `src/plans/` | The account, its settings, and the plan with its limits |
| `src/conversation/` | A conversation from the first word to the summary: turns, interruptions, greetings, what is typed, and what is remembered (7, 8.4, 8.5). `briefing.ts` finds the weather and a headline for the first greeting of a day, and `suggestions.ts` says by rule which buttons stand under an answer (16.3) |
| `src/voice/` | The voice behind one interface (8.6): hearing, thinking and speaking at OpenRouter, and the same at Together AI as the reserve (8.7). `claims.ts` keeps the assistant from saying that something was done which was not |
| `src/actions/` | What the assistant can do (10). `actions.ts` puts it together, `desk.ts` decides about every wish, `requests.ts` hands it to the PC and waits, `outside.ts` and `asked.ts` keep strangers' texts from giving orders (17.2), `helpers.ts` asks the other models. Reminders, memory and routines live here, and so does the page Activity. `lists.ts` is what the pages of the app show of them and change by hand, with the same limits as by voice (13.4) |
| `src/tasks/` | Longer tasks (9, 11). `tasks.ts` keeps all of them, `run.ts` does one from its plan to its end, `tools.ts` says what a planner may call, `planner.ts` asks the planners one after the other, `router.ts` decides what is hard, `research.ts` writes reports from the web, `sums.ts` works out every sum, and `private.ts` keeps what stands in files away from search companies |
| `src/usage/` | Voice minutes, typed messages, longer tasks, the cost of every request, and the ceilings of a day (8.9, 12.12) |
| `prompts/` | Who the assistant is and what it is told (Appendix A) |
| `commands/` | The command test set, the texts of strangers and the longer tasks, against the real models (18.3, 18.9). Needs a key, and costs about three rupees, for the longer tasks about five |
| `src/mail/` | Emails, also the news for the owner. The service can be changed in one place |
| `src/jobs/` | Deletes what is no longer needed, once an hour |
| `src/backup/` | Locks the nightly copy of the database and puts it into a storage elsewhere (12.12). `infra/staging` starts it |
| `src/lib/log.ts` | The log. Only a fixed list of fields gets through, and never any content (5.5) |
| `migrations/` | The tables. They run by themselves at every start |
| `data/` | Domains of throwaway email addresses, and Hindi words in Roman letters |

## Working on it

It needs Node 22.19 or later and the programs of PostgreSQL 16 or later. Node runs the TypeScript files directly, so there is no build.

```
npm ci
npm run typecheck
npm test
```

The tests start a database of their own and play Google, the email service and the companies of the voice themselves. No key and no internet are needed. With `TEST_DATABASE_URL` they use that server instead, as on GitHub.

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
| `OPENROUTER_API_KEY` | For the voice. Without it, the assistant can neither talk nor answer, also if the reserve has a key |
| `TOGETHER_API_KEY` | For the reserve. Without it, there is none |
| `OWNER_EMAIL` | Who gets news about the server itself, such as a voice that has failed |
| `PORT` | 8080 if it is missing |

The nightly copy has settings of its own (`BACKUP_...` in `infra/staging/compose.yml`), which the server never sees.

What the owner can change without a new version stands in the database: the table `plans` with all limits, the table `settings`, and the table `price_table`. In `settings`, the rows `conversation`, `money`, `acting`, `voice`, `helpers` and `tasks` need to hold only what differs from the standard.

## What an app can ask for over HTTP

All of it but `/health` stands under `/v1`, and nearly all of it belongs to the one who is signed in. What is sent and answered is described in `shared/protocol/http.json`.

| Address | What it is |
|---|---|
| `GET /app/config`, `/health` | Without a sign-in |
| `POST /auth/google`, `/auth/email/start`, `/auth/email/verify`, `/auth/refresh`, `/auth/signout` | Signing in and out |
| `GET`, `PATCH /me` | The account, the plan and the settings |
| `GET`, `POST /devices`, `DELETE /devices/:id` | The devices, and moving to another one |
| `GET`, `POST /reminders`, `PATCH`, `DELETE /reminders/:id` | Reminders and timers. A deleted one is cancelled, as by voice |
| `GET`, `POST`, `DELETE /memories`, `PATCH`, `DELETE /memories/:id` | What the assistant remembers. Secrets are refused |
| `GET`, `POST /routines`, `PUT`, `DELETE /routines/:id`, `POST /routines/:id/run` | Routines, and running one |
| `GET`, `DELETE /activity` | What the assistant has done. Longer tasks that are over go with it, because they hold the same step by step |
| `DELETE /conversations` | Deletes everything that was said, with its summaries, the greetings and the longer tasks that are over. One that is still open keeps what it was asked for, and goes when it is over |
| `POST /actions/:id/content` | A text or a picture that belongs to the result of an action |
| `GET /connect` | The connection that stays open (12.4) |

## Rules that are easy to break

- A refusal that has to leave a trace, such as a wrong code that is counted, is **returned** from a transaction and never thrown inside it. An error undoes everything.
- No text of an error goes into the log. Only its kind, its code and its place do.
- Whatever strangers may have written goes to a model only through `fromOutside`, and says so to the conversation (`outside: true`). An action that forgets it would let a document give orders.
- A step of a longer task is done only when one of its actions has worked. What a planner says about it proves nothing (7.6).
- In the messages of a task, every call has its answer before anything else is said. Most hosts refuse any other order, and the task could never go on.
- What a task has read stands in no conversation without the mark for text from outside, and no whole document is ever written into `tasks.work`.
- Whatever somebody changes on a page has to reach the conversation (`byHand`), and a conversation that is going on has to be told its facts and routines anew (`knowsAnew`). Otherwise the assistant goes on with what was so before.
- The sentences for the model, such as "Ask the user", never reach a page. A page gets a `Problem`, which says what to do.
- A page shows Hindi in the letters that the user reads, and sends it back in them. What comes back unchanged must not replace what is kept (`reader.ts`).
- Whatever works through a whole list of a user gives others their turn in between (`inTurns`). There is one thread for everybody, and while one list is read, every voice stands still.
- What stands on a button counts as the user's own words once it is clicked. So nothing that a model or a stranger has written may get into one (`suggestions.ts`).
- An open connection outlives the 15 minutes of its token. So whoever signs a device out also closes its connection.
