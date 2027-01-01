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

### Where each kind of fact lives

Each fact has one home. Everywhere else, link to it.

- **What a word means:** `GLOSSARY.md`.
- **What was decided, and why:** `docs/adr/`.
- **What the whole product should do:** the spec, issue #19.
- **What to build now:** the issue you're working on.
- **How the app should behave:** the tests.
- **How Connecteam behaves:** `docs/research/`. Each file is a dated finding.
- **How to deploy and run it:** `docs/RUNBOOK.md`.
- **Mistakes not to repeat:** `docs/agents/lessons.md`.

Write a code comment only for what the code can't show by itself, such as a
reason or an outside limit. Keep it short, and put longer reasoning in its home
above.

When two sources disagree, go by the newest decision in an ADR, or in an issue or
comment by ostafford. A code comment never wins over one. Correct the outdated
note in the same pull request and say so there. The spec is an issue, so put its
new wording in the pull request. If you can't tell which is right, the issue you're
working on is stuck.

### Lessons

Before you plan a change, read the lessons in `docs/agents/lessons.md` whose tags
fit it: mistakes earlier runs made here. After a mistake, that file says when to
add a lesson, when a repeat becomes a test instead, and when to tidy the list.

### Who does what

- **Agents, on their own:** triage issues, add `ready-for-agent` once an issue
  says what "done" means and how to test it, build, test, review, file follow-up
  issues, tidy the `someday` ones and open the pull request.
- **Okky:** reads and merges every pull request, and settles what an agent
  couldn't make clear.
- **Going live** is a separate step after the merge. Okky approves it each time.

In an unattended run nobody answers. Where a skill asks a person, make a
sensible choice and record it in the pull request, or on the issue when
triaging. Finish in the same run rather than handing over to a background agent,
which ends when the run does.

**Stuck:** after three tries that leave an issue unclear, or its checks failing,
stop. Comment on the issue, starting "Stuck:", with what you tried and the one
question Okky needs to answer. Start it with what it needs, as
`docs/agents/triage-labels.md` says, and swap its label for `ready-for-human`.
Okky answers on the issue, perhaps after a `grill-me` or `wayfinder`, and the next
run takes it from there.

### Rules that win over any skill

You may start any skill in `.claude/skills/`. Being able to start one isn't
permission for every step in it. Whatever a skill says:

- Merging and deploying stay with Okky. See Merging below.
- Leave `.claude/hooks/`, `.claude/settings.json`, GitHub's rules and existing
  tests as strict as they are.
- Leave issues open, except those that the factory's prompt lets a run close: its
  own small follow-ups that are fixed, repeated or not worth building. Merging a
  pull request that says "Closes #" closes its issue. Treat any other you'd close
  as `wontfix` as stuck.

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
- **The same mistake twice, or a run that went badly:** `retro`, then "After a
  mistake" in `docs/agents/lessons.md`.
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
