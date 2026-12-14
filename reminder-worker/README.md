# reminder-worker

A Cloudflare Worker that sends the 5h/1h/30min/10min push reminders for
the Family Task App, running outside Firebase entirely (so it never
needs the paid Blaze plan — see the main repo's `README.md`). It runs
on a cron trigger every minute, reads Firestore directly over its REST
API using a Firebase service account, and sends pushes via FCM's HTTP
v1 API. No Firebase/Google SDKs — only `fetch` and Web Crypto.

## What it does, each run

1. Mint (or reuse a cached) Google OAuth2 access token from the service
   account, scoped to `datastore` and `firebase.messaging`.
2. Query the `tasks` collection group across every family for tasks
   that are still `pending`/`seen`/`accepted` with `nextReminderAt` due.
3. For each one, look up its assignees' device tokens
   (`users/{uid}/devices`) and send a **data-only** FCM push to each —
   see "Message format" below. A token that comes back `UNREGISTERED`
   (or a 404) gets its device doc deleted.
4. Advance that task's `nextReminderAt` to the next offset (5h → 1h →
   30m → 10m → `null`), via an update mask that touches only that one
   field — nothing else on the task is ever written.

Everything is capped to stay under the free plan's ~50 subrequests per
invocation: it fetches at most 40 due tasks and stops starting new work
once it's used about 40 requests, leaving the rest for next minute's
run (nothing is lost — a task that's still due just gets picked up
again).

## Message format this worker sends

`web/src/sw.ts` builds the notification it shows entirely from the
push's `data` fields, and will show **two** notifications per push if
the message also has a top-level `notification` field (the FCM SW SDK
auto-displays that one in addition) — so every message here is
data-only, with:

| `data` field | Value                                           |
|--------------|--------------------------------------------------|
| `title`      | `Напомняне: <task title>`                        |
| `body`       | e.g. `Остава 1 час до крайния срок.`             |
| `taskId`     | opens that task when the notification is clicked |
| `familyId`   | switches to that family first if needed          |
| `reminder`   | offset label (`5h`/`1h`/`30m`/`10m`)              |

`webpush.headers` are set to `Urgency: high`, `TTL: 3600`.

## Setup

```bash
cd reminder-worker
npm install
npx wrangler login
```

Get a service account key: Firebase console → Project settings →
Service accounts → **Generate new private key**. This downloads a JSON
file — don't commit it anywhere, and don't retype or reformat it by
hand (e.g. manually collapsing it to one line risks mangling the
private key).

Set it as a Worker secret by piping the downloaded file straight in,
so its exact bytes reach Wrangler with nothing hand-edited in between:

PowerShell:

```powershell
Get-Content <path-to-downloaded-file>.json -Raw | npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
```

(macOS/Linux equivalent: `cat <file>.json | npx wrangler secret put FIREBASE_SERVICE_ACCOUNT`.)

The project id is already set as a plain `[vars]` entry in
`wrangler.toml` (`notificationsapp-7e55c`) since it isn't sensitive.

### Local testing

`.dev.vars` is a plain `KEY=value` file, so the JSON has to be on a
single physical line in it — unlike the secret above, this one can't
be piped in as-is. Build it with PowerShell instead of retyping the
key by hand:

```powershell
"FIREBASE_SERVICE_ACCOUNT=" + ((Get-Content <path-to-downloaded-file>.json -Raw | ConvertFrom-Json) | ConvertTo-Json -Compress) | Set-Content .dev.vars -Encoding utf8
```

Then:

```bash
npm run dev
```

`wrangler dev` doesn't fire cron triggers on a timer locally — trigger
the `scheduled()` handler manually against the dev server in another
terminal:

```bash
curl "http://127.0.0.1:8787/__scheduled?cron=*+*+*+*+*"
```

Watch the terminal running `npm run dev` for the `[worker]`/`[fcm]` log
lines. Nothing here ever logs the service account, a signed JWT, an
access token, or an FCM device token — only step names, counts, and
booleans.

### Deploying

```bash
npm run deploy
```

Not run as part of building this — deploy it yourself once you've
reviewed it.

### IAM note

The service account needs read/write access to Firestore and
permission to send via FCM. The default Firebase Admin SDK service
account (`firebase-adminsdk-...@<project>.iam.gserviceaccount.com`,
already created automatically for every Firebase project) already has
both by default — you don't need to create a new one or grant anything
extra unless you're using a custom service account with trimmed-down
roles.

## Known limitation: rescheduled deadlines

`nextReminderAt` is computed once, at task creation, against the
task's original `deadline` (see `web/src/context/TaskContext.tsx`). If
a task's deadline is later renegotiated through the propose/accept-
deadline flow (`effectiveDeadline`), nothing — neither the browser
client nor this worker — recomputes `nextReminderAt` against the new
date. Reminders will keep counting down to the *original* deadline.
Fixing this would mean the browser client recomputing and writing a
fresh `nextReminderAt` when a deadline proposal is accepted (currently
not possible from the client either way, since `firestore.rules`
locks that field after creation — it would need its own narrow rule
clause, mirroring the `verify`/`archive`/`cancel` pattern already used
for other single-purpose writes). Not fixed here since it's a
pre-existing gap in the overall system, not something introduced by
this worker.
