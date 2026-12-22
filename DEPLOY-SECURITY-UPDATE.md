# Deploying the security and Sheets update

Do these steps in order, in one sitting (about 20 minutes). Until step 6 is done,
the Google Sheet may not update; nothing is lost, because Cloudflare KV keeps
every registration and the Worker rewrites the sheet every hour.

## 1. Make three new secret values

Open PowerShell and run each command. Keep the three results in a safe place
(a password manager), not in this repository.

**a) Admin password hash.** Choose a NEW admin password. The old one is known
to anyone who opened `/app.js` or `/worker.js` on the live site, so do not reuse it.

```powershell
$p = Read-Host "New admin password"; -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($p)) | ForEach-Object { $_.ToString("x2") })
```

The output (64 letters/digits) is `ADMIN_PASSWORD_HASH`. You log in with the
password itself, as before.

**b) Apps Script secret** (`GAS_SECRET`) and **c) Telegram webhook secret**
(`TELEGRAM_WEBHOOK_SECRET`): run this twice, once for each:

```powershell
$b = New-Object byte[] 30; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) -replace '[+/=]',''
```

## 2. Update the Sheets Apps Script

1. Open the Apps Script project bound to the Google Sheet.
2. Replace all of its code with `appscripts mockform.txt`.
3. Project Settings (gear) → Script Properties → Add property:
   `SHARED_SECRET` = the value from 1b.
4. Deploy → Manage deployments → pencil (edit) on the existing deployment →
   Version: **New version** → Deploy. Editing the existing deployment keeps the
   same URL, so the Worker does not need a new address.

## 3. Update the Drive results Apps Script

Same as step 2, with `appscripts for drive uploads mockform.txt`, and the same
`SHARED_SECRET` value from 1b.

## 4. Store the Worker secrets

From the `mockform-main` folder:

```powershell
npx wrangler secret put ADMIN_PASSWORD_HASH
```

```powershell
npx wrangler secret put GAS_SECRET
```

```powershell
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

Paste the matching value from step 1 when asked.

## 5. Deploy the Worker

```powershell
npx wrangler deploy
```

Only the `public/` folder is published now (index.html, app.js, style.css,
combination.html, fonts). Source code, tests, reports and the Apps Script
copies are no longer downloadable.

## 6. Tell Telegram about the webhook secret

Open this address in a browser, with your bot token and the value from 1c
filled in (do it right after step 5; until then the bot ignores messages):

```
https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://mockform.gretogg77.workers.dev/bot&secret_token=<TELEGRAM_WEBHOOK_SECRET>
```

It should answer `"ok":true`.

## 7. Check it worked

- `https://mockform.gretogg77.workers.dev/worker.js` → **404** (was the full source).
- Admin console (`/#/admin`) → log in with the NEW password; the old one is refused.
- Register a test student → the Registrations sheet shows the row within a few
  seconds, phone as `+998 90 123 45 67`, `Confirmed` = Pending. Press the
  Telegram button → `Confirmed` becomes Yes. Cancel it → the row disappears.
- Send `/stats` to the bot from the admin account → still answers.
- Take a test with `combination.html` → the Results sheet gets one row with
  Listening and Reading for that candidate number and test.

## What changed, in short

- **Security:** source no longer public; admin password checked only by the
  Worker (secret); Apps Scripts require a shared secret; Drive script only
  returns result files; unknown `/api` requests no longer reach Apps Script;
  Telegram links need a private code issued at registration (a phone number or
  candidate number can no longer take over someone's registration and results);
  forged Telegram updates are refused.
- **Registrations sheet:** now a full mirror of the Worker's data, rewritten
  after every change and once an hour. Phone shows as text. Columns you add by
  hand are kept (matched by CandidateNumber).
- **Results:** the test pages post to `/api/results/submit` (no admin password
  needed). One row per candidate + test, updated instead of duplicated; Writing,
  Speaking and Overall typed by teachers are never overwritten.
- **New test date:** saving a new test date after the old test day is over
  clears the old registrations and the sheet immediately (results are kept).
- **Cleanup keeps what results need:** candidate number → phone/name and the
  Telegram links are kept after cleanup, so students still get results from the
  bot later, and old candidate numbers are never reused.
- **Reminders:** a reminder whose hour was missed still goes out up to 6 hours
  late (never after the test starts); the payment reminder no longer repeats.
- **Bugs fixed:** results notifications sent to a list instead of a chat;
  "registered" shown to a student who lost a double-booked speaking slot;
  duplicate `loadDeadline` in app.js.

## Tests

```powershell
node --test tests/qa.test.mjs
```

50 tests (31 original + 19 new).

## Registrations and results: one store (December 2026)

Registrations, results, test history, assignments and Telegram links are kept in
the Durable Object `Roster`. It copies itself into KV about 5 seconds after a
change. KV is only a backup now: **an edit made directly in KV is overwritten.**
Use the admin console. The first request after the update fills the object from KV.

## The results page (`/results`)

`public/results.html`, `results.css`, `results.js`. It updates by itself every few seconds.

- **A candidate** enters the candidate number and the phone they registered with: the same proof the bot asks for. After 8 wrong tries for a number the page waits 15 minutes.
- **The test computer** opens it with the secret id of the test just finished. That shows this one test only.
- **Staff** signed in on the admin page (same tab) see everybody, live. "Get teacher's marks" brings Writing, Speaking and Overall over from the Google Sheet.
