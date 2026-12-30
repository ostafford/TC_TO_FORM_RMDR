# Clock-out Form Reminder

Connecteam integration: reminds staff who clock out without submitting the
Compliance Form, then escalates. Domain terms are in `GLOSSARY.md`; the
shared Connecteam/Cloudflare playbook is `../CLAUDE.md`.

## Agent skills

### Issue tracker

GitHub Issues on ostafford/TC_TO_FORM_RMDR, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Lessons

Read `docs/agents/lessons.md` before you plan a change: mistakes earlier runs
made here. It also says when to add one, in the same pull request as the work.

### Who does what

- **Agents, on their own:** triage issues, add `ready-for-agent` once an issue
  says what "done" means and how to test it, build, test, review, file follow-up
  issues and open the pull request.
- **Okky:** reads and merges every pull request, and settles what an agent
  couldn't make clear.
- **Going live** is a separate step after the merge. Okky approves it each time.

In an unattended run nobody answers. Where a skill asks a person, make a
sensible choice and record it in the pull request, or on the issue when
triaging. Finish in the same run rather than handing over to a background agent,
which ends when the run does.

**Stuck:** after three tries that leave an issue unclear, or its checks failing,
stop. Comment on the issue, starting "Stuck:", with what you tried and the one
question Okky needs to answer. Then swap its label for `ready-for-human`. Okky
settles it, perhaps with `grill-me` or `wayfinder`, and labels it again.

### Rules that win over any skill

You may start any skill in `.claude/skills/`. Being able to start one isn't
permission for every step in it. Whatever a skill says:

- Leave merging into `main`, pushing to `main` and deploying to Okky.
- Leave `.claude/hooks/`, `.claude/settings.json`, GitHub's rules and existing
  tests as strict as they are.
- Leave issues open. Merging a pull request that says "Closes #" closes its
  issue. Treat one you'd close as `wontfix` as stuck.

### Which skill, when

- **Something is broken:** `diagnosing-bugs`, then `tdd` for the fix.
- **Building a ticket:** `implement`, which uses `tdd` and `code-review`. For a
  whole spec with tickets, `implement-spec`.
- **Checking a branch before its pull request:** `code-review`.
- **Writing the pull request:** `pr` for evidence and merge danger, under a
  plain-English summary.
- **A fact from outside the repo:** `research`.
- **A design question that needs trying out:** `prototype`. For the shape of a
  module, `codebase-design`.
- **A new term or a lasting decision:** `domain-modeling`.
- **An issue that isn't ready to build:** `triage`.
- **A plan to split up:** `to-spec`, then `to-tickets`. If the way there isn't
  clear yet, `wayfinder`.
- **The same mistake twice, or a run that went badly:** `retro`, then a lesson.
- **The code has become hard to change:** `improve-codebase-architecture`.
- **Editing this file, a lesson or a skill:** `writing-for-agents`.
- **Steps only a person can do:** `wizard`.
- **Not sure:** `ask-matt`.

The rest are for planning with a person (`grill-me`, `grill-with-docs`,
`loop-me`), teaching, writing articles or other kinds of repo. `docs/agents/` is
already set up, so `setup-matt-pocock-skills` has nothing to do here.

## Merging

Never merge a pull request, turn on auto-merge or push to `main`. Okky does
that on GitHub. `.claude/hooks/no-merge.mjs` blocks it, but not in every kind
of session, so this holds even where nothing stops you. Open the pull request,
say it's ready, and stop.

## Tests

The agreed seam is the Worker as a black box: `test/worker/`, driven through
`harness.ts` (signed webhooks in, cron ticks, a fake Connecteam out). A few
pure unit tests sit below it on purpose (`chooseShift`, `escalationRecipients`,
`isQuiet`, `readSettings`). When a refactor breaks one, move its unique cases
to the black box before deleting it (#78).
