# Runbook: Clock-out Form Reminder

How to deploy, update and tear down one **Deployment**. Terms follow
`GLOSSARY.md`. The setup wizard (`npm run setup`, `npm run setup -- --step
NAME` to rerun one step) does these steps for you; this page is the manual
equivalent and the reference for what the wizard does. So far the wizard
covers the Cloudflare account and the Connecteam API key (#37), and the
time zone, Compliance Form, Shift Date Question, "where to find it" phrase,
Grace Period, escalation delay and Quiet Hours (#38), and the escalation
recipients, Reminder Task, sender, Alerts Channel and the Shift Entry tip
(#39), then the settings summary, "Turn it on" and the test message (#40),
and rerunning one step (#41).

## Deploying

### Where the Deployment's values live

`wrangler.jsonc` is the **template**, the same for every client: its vars are
blank and its `database_id` is a placeholder. **Don't put real values in it,
and don't deploy it directly.** Each Deployment's own values live in the
git-ignored `.dev.vars` (copy `.dev.vars.example`; `D1_DATABASE_ID` is the
database). `npm run deploy` runs `scripts/deploy-config.ts`, which builds
`wrangler.deploy.json` (also git-ignored) from the two, then deploys that.

**Keep a copy of `.dev.vars` somewhere safe**, such as a password manager, and
update it after every setup step you rerun. Nothing else has all of it: it isn't
on GitHub, and Cloudflare never shows a secret's value again. If it's lost,
`npm run dev-vars:restore` rebuilds the database id and the settings from the
live Worker, but not `CT_API_KEY` or `CT_WEBHOOK_SECRET`.

Why: values kept in the tracked config were silently reset to the blank
template by ordinary git use (a branch switch, a discard, a pull), and a plain
`wrangler deploy` then pushed blank settings and a dead database id to the live
Worker. It deployed cleanly and then did nothing (playbook, `../CLAUDE.md`). A
file git ignores can't be reset that way.

Before anything changes, `deploy:config --check-live` refuses when:

- `.dev.vars` is missing the database id or a required setting, or a setting is
  in the wrong form (it names each one);
- that database isn't on the Cloudflare account wrangler is logged in to
  (wrong account, or a stale id);
- the deploy would point the live Worker at a **different** database
  (`--allow-database-change` for a deliberate move);
- the live Worker is missing `CT_API_KEY` or `CT_WEBHOOK_SECRET` (it names
  which). Without both it deploys cleanly and then does nothing. It reads the
  names from `wrangler secret list`, never the values. On a first deploy there's
  no Worker to hold them yet, so it warns instead: set both right after.
  (The setup wizard passes `--secrets-follow` where it stores both right after
  its deploy, so a first run stopped between the deploy and the secrets can be
  rerun.)

It lists, without blocking, any setting the deploy would change on the live
Worker. A raw `npx wrangler deploy` of the template fails on its placeholder
`database_id`. Every other remote command that finds the database or the Worker
through the config (`d1 migrations`, `d1 export`, `d1 execute`, `secret put`)
also takes `--config wrangler.deploy.json`.

### First deploy

```bash
# Log in to the account the Deployment runs on, and check it's the right one
npx wrangler login
npx wrangler whoami

# One D1 database. Add the id it prints to .dev.vars as D1_DATABASE_ID=<id>
npx wrangler d1 create clock-out-form-reminder

# Fill in the rest of .dev.vars, then build and check the config
npm run deploy:config -- --check-live
npm run db:migrate

# Verify, then deploy (it warns that the new Worker has no secrets yet)
npm run typecheck && npm test
npm run deploy

# Secrets, now that the Worker exists
npx wrangler secret put CT_API_KEY --config wrangler.deploy.json
npx wrangler secret put CT_WEBHOOK_SECRET --config wrangler.deploy.json

# Confirm: the live Worker has both secrets and this database
npm run deploy:config -- --check-live
```

The Workers **Paid** plan is required (ADR-0002). Then subscribe the
webhooks (next section).

The wizard's "Turn it on" step does all of this in this order: keep (or make)
`CT_WEBHOOK_SECRET`, reuse the database already saved or named
`clock-out-form-reminder` (else create it), `deploy:config --check-live`,
migrations, deploy, the secrets, then the webhooks. Secrets go after the
deploy because `secret put` on a Worker that doesn't exist yet stops to ask
whether to create one.

### Subscribing the webhooks

Three subscriptions, all to the Worker's `https://…workers.dev/webhook`, each
with `"secretKey": "<CT_WEBHOOK_SECRET>"` and `"isDisabled": false`, created with
`POST /settings/v1/webhooks` (per the docs; the wizard sends exactly these):

| `featureType` | `entityId` | `eventTypes` |
|---|---|---|
| `time_activity` | `null` (every time clock) | `clock_in`, `clock_out`, `auto_clock_out`, `admin_add`, `admin_edit`, `admin_delete`, and the eight `admin_approved_*` / `auto_approved_*` events (`scripts/lib/wizard-turn-on.ts`) |
| `forms` | the Compliance Form id | `form_submission` |
| `tasks` | the task board id (left out with no board) | `task_completed` |

**Register once.** A second `POST` adds a second subscription and every event
arrives twice. To change one, `PUT /settings/v1/webhooks/<id>` with the same
body. A rerun of the wizard does that (`npm run setup -- --step webhook`
does only that, after listing what it will change): it updates the
subscriptions whose `url` is this Worker's, adds any missing, and removes
repeats. It never touches another integration's.

### Updating

Rerun the wizard's step: `npm run setup -- --step NAME` (see `--help`). It
saves the new value, then says what the change affects, counted from the
live database (Shifts in progress, escalations held, open Reminder Tasks),
and asks before applying it. On a yes it runs the checking deploy below,
stores a changed key on the Worker, and moves the form or
task board webhook when that changed. On a no, `.dev.vars` goes back as it
was.

**At each go-live:**

1. Before it, run `npm run sandbox:upgrade`. It goes live from the live commit to
   the code you have checked out, on made-up data, and stops with an error if the new
   migrations lose a record or change a value there. It can't tell for a table it
   shows with 0 records before. Until the new app takes over, messages are checked
   against the live commit's own story, so new wording passes. It leaves out
   anyone new, anyone whose day changed, and anyone who has a message about them
   added, dropped or moved from one side of 10:05 PM to the other, and says who and
   why. Until step 2 is done, their stories aren't tried against the waiting
   migrations, and the new app's messages about them aren't checked. So read that
   list before going live. If Priya, Sam or Olive is on it, fewer webhooks reach the
   apps after the migrations too. It stops with an error in four cases:
   - Nobody with a message is left, such as after a fix that adds a message for
     everyone.
   - No Escalation is left to check, such as after a change to who gets Escalations
     that touches everyone they're about. `npm test` runs the rehearsal too, so it
     fails as well until step 2 is done.
   - No Escalation after the go-live is left to check, such as after a change that
     touches everyone in the 7:00 AM Escalation Summaries. `npm test` fails then too,
     until step 2 is done.
   - Every Admin is left out, as Escalations then have nobody to go to. Changing one
     Admin's entry at a time avoids this: do a go-live and step 2 before the next.
2. After it, put the commit you deployed (`git rev-parse HEAD`) in
   [`sandbox/app/live.ts`](../sandbox/app/live.ts), through a pull request.
   Otherwise the next rehearsal starts from the wrong app.

By hand: change the value in `.dev.vars`, then:

```bash
npm run db:migrate
npm run deploy
```

Always in that order: a release's code expects its own migrations applied.
Deployed first, it can answer every webhook with a 500 until they are (0014,
#81, adds a column each delivery is recorded with), and Connecteam retries a
delivery at most 3 times before it's lost.

**Before archiving the current Compliance Form**, run
`npm run setup -- --step form`, choose the new form and apply the change. Only
then archive the old one. Archiving a form that's still the Compliance Form
raises no Failure Alert: Connecteam's API returns an archived form like any
other, so Reminders and Escalations carry on for a form staff can't submit. For
the same reason the wizard's list includes archived and draft forms, unmarked:
pick one that's published and that staff can see.

### Deploying from a cloud session

A Claude Code cloud session can deploy an update without a local machine. Set up
once, on this project's own cloud environment:

- **Cloudflare token.** In Cloudflare, Manage Account → Account API tokens:
  Workers Editor on this one Worker (scope "Specified Workers"), and D1 Edit on
  the account, for migrations. Save it as a network secret for
  `api.cloudflare.com`, never in the repo or the chat.
- **Connecteam key**, as a network secret for `api.connecteam.com`, header
  `X-API-KEY`: only for the integration tests.

The session's proxy adds both to its requests, so commands get a placeholder.
Then, with merged `main` checked out:

```bash
export CLOUDFLARE_API_TOKEN=proxy-injected
export CLOUDFLARE_ACCOUNT_ID=<the account id, from the Cloudflare dashboard>
npm run dev-vars:restore
npm run deploy:config -- --check-live
npm run typecheck && npm test
npm run sandbox:upgrade
CT_API_KEY=proxy-injected NODE_USE_ENV_PROXY=1 npm run test:integration
npm run db:migrate
npm run deploy
```

The integration tests skip the bad-key check there, because the proxy would
replace the bad key with the real one. Afterwards, update the live commit
([Updating](#updating)).

**Don't run the setup wizard from a cloud session**, and never put the
placeholder in `.dev.vars`: the wizard stores that file's `CT_API_KEY` on the
Worker. A first deploy, or a changed secret, still needs the real values.

### After the Integrator Relay was removed (#67)

The support link and its relay are gone, and Quiet Hours are always 9 pm to
7 am. A Deployment set up before that changes on its next deploy: the checking
deploy lists `QUIET_HOURS_FROM`, `QUIET_HOURS_UNTIL` and any `INTEGRATOR_*`
settings as removed, and custom quiet hours become 9 pm to 7 am. The old
values left in `.dev.vars` are ignored; delete them when convenient.

If a relay was ever deployed (`clock-out-form-reminder-relay`), it stops
hearing from every Deployment and opens a "missed check-in" issue for each
after 36 hours. Tear it down once, with its Durable Object:

```bash
npx wrangler delete clock-out-form-reminder-relay
```

Then close any issues it opened, and on each Deployment that had a support
link, remove its leftover secret:

```bash
npx wrangler secret delete INTEGRATOR_RELAY_SECRET --config wrangler.deploy.json
```

Reading the live database, e.g. for a backup:

```bash
npm run deploy:config && npx wrangler d1 export clock-out-form-reminder --remote --output=backup.sql --config wrangler.deploy.json
```

`backup.sql` holds employee names (in Reminder Tasks and the sends not
delivered), so keep it private and don't share it. Git ignores it.

## What is deleted, and when

Once a day the Worker deletes finished records older than **90 days** (#145).
It's fixed, not a setting, and **it can't be undone**.

| Record | Deleted 90 days after |
|---|---|
| A Shift that's submitted, escalated or was known too late to check, with its Shift Segments (deleted ones too), send claims and Reminder Task record | it ended, or its submission was credited if that's later |
| A Shift deleted in Connecteam | it ended, or it was deleted if it has no recorded end |
| A webhook delivery | it arrived (the last clock-out one is always kept) |
| A manual break | it ended, or it started if it never did |
| The note that a Shift Segment or manual break was deleted, kept so an older delivery can't bring it back (#151) | it was deleted |
| A record the sweep found | it was last found |
| A send not delivered | the all clear that listed it |

Never deleted, however old: a Shift that's still clocked in or on a break, in its Grace Period or
awaiting an Escalation (unless it was deleted in Connecteam), one whose Reminder
Task is still open, the manual breaks such a Shift may need, and a send no all
clear has listed yet. Nothing in
Connecteam is touched.

Submissions credited before migration 0016 count as credited when it ran, so
those Shifts stay until 90 days after it.

It works in batches of 100, one a minute until it has caught up. The cron's log
line shows what went, as `cleanup`; a failure is logged as `cleanup_failed`,
doesn't stop Reminders, and is tried again the next day.

After a Shift is removed:

- A late submission for it counts for another Shift that needs one, by the usual
  rules, or for nothing.
- A late edit to it sends nothing, because it ended more than 24 hours ago. One
  exception: a record over 90 days old moved to a time within the last day is
  checked as a new Shift.

**Before the first deploy that has this, back up the database** (the command
under "After the Integrator Relay was removed", above). The first cleanup runs
within a minute of that deploy.

## Tests

GitHub Actions runs `npm run typecheck` and `npm test` on every push and pull
request (`.github/workflows/test.yml`), the setup wizard's Bash tests
included. `npm run test:integration` doesn't run there: it needs a real
Connecteam API key in `.dev.vars`, so run it by hand.

**Before a release, run `npm run test:integration`** against the demo
account. It's read-only. Besides the calls the Worker makes, it checks the
assumptions the fake Connecteam makes that matter most (#93): an archived
user is found by id only with `userStatus=all`, form submissions come back
newest first, time activities are filtered on each record's local start
date, and a bad key gets 403. A failure there means Connecteam has changed
and the fake no longer matches it, so the worker tests may pass while the
live Worker misbehaves: fix the fake (and the code) before releasing. It
needs an archived user, two submissions or more on the Compliance Form, and
a time clock record in the last 60 days.

## Tearing down / starting over

> **Deleting the Worker alone is not a reset.** Deleting
> `clock-out-form-reminder` leaves its D1 database behind. A re-run of the setup
> then reuses the old database, and its Shifts, send claims and Reminder Task
> ids carry over into what was meant to be a clean Deployment. Delete the
> database too.

> **Check the account first.** These commands delete by name, and every
> Deployment uses the same names. Run `npx wrangler whoami` and confirm it's the
> account you mean to clear.

This Deployment Worker has **no queues** (ADR-0002), so there are no queue
consumers to detach: delete the Worker, then the database. **Starting over** on
the same Connecteam account is steps 1 to 4. **Removing for good** adds step 5.

1. **Back up the database (optional).** It holds runtime state only (Shifts,
   send claims, credited submission ids, Reminder Task ids), never form answers:

   ```bash
   npm run deploy:config && npx wrangler d1 export clock-out-form-reminder --remote --output=backup.sql --config wrangler.deploy.json
   ```

   That state includes employee names (in Reminder Tasks and the sends not
   delivered), so keep `backup.sql` private and don't share it. Git ignores it.

2. **Delete this Deployment's Connecteam webhooks first**, so Connecteam stops
   posting to a URL that's about to disappear. There are three: the
   `time_activity`, `form_submission` and `task_completed` subscriptions whose
   `url` is this Worker's `/webhook`. Find their ids, then delete each:

   ```bash
   curl -sS -H "X-API-KEY: $CT_API_KEY" https://api.connecteam.com/settings/v1/webhooks
   curl -sS -X DELETE -H "X-API-KEY: $CT_API_KEY" https://api.connecteam.com/settings/v1/webhooks/<id>
   ```

   Leave any other webhook alone: other integrations on the account have their own.

3. **Delete the Worker.** This also removes its secrets and its one-minute
   cron. `--dry-run` first shows what it would do:

   ```bash
   npx wrangler delete clock-out-form-reminder --dry-run
   npx wrangler delete clock-out-form-reminder
   ```

4. **Delete the D1 database.** This is the step that makes it a real reset, and
   it **cannot be undone**:

   ```bash
   npx wrangler d1 delete clock-out-form-reminder
   ```

   A fresh setup creates a new database; put its id in `.dev.vars`
   (`D1_DATABASE_ID`). The next deploy would otherwise stop, saying the database
   isn't on the account.

5. **Removing for good only:**
   - **API key:** revoke the Connecteam API key (Settings → API keys). On a
     restart, keep it.
   - **Local files:** delete `.dev.vars` (it holds the keys and names the
     client's accounts), or the whole clone.

**Leave these in Connecteam either way:** the Compliance Form, the custom
publisher, the task board and the Alerts Channel. A restart reuses them, and
deleting them is the client's decision, not part of a teardown. Open Reminder
Tasks stay on the board until someone closes them.
