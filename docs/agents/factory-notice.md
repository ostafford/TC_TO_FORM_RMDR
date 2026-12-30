# Factory notice

A small GitHub script with no AI. It tells Claude when there's news for Okky, so
nothing has to look at the repo every hour.

| What happens | What it writes |
| --- | --- |
| A pull request opens | `Pull request #12 opened.` |
| Its tests fail | `Tests failed on pull request #12, commit 0123456.` |
| An issue gets `ready-for-human` and has a `Stuck:` comment | `Ticket #34 is stuck.` |

It writes that line on the **inbox**: one draft pull request that stays open and
is never merged. A Claude task watches the inbox, so a new line wakes it. The
task then reads GitHub itself and tells Okky in plain words.

With no inbox open, the script does nothing and passes.

## Shared and per project

- **Shared, the same in every repo:** `.github/actions/factory-notice/` and its
  test. When the shared factory repo exists, the folder moves there and `uses:`
  in the workflow points to it.
- **Per project:** `.github/workflows/factory-notice.yml`, which names the tests
  workflow, the inbox branch and the stuck label.

## Safety

- It uses only the token GitHub makes for each run. There's no key to store.
- The token can read code and issues and comment on pull requests. It can't
  change code.
- The line holds only numbers and a commit id. Titles, comments and branch names
  never go in, because on a public repo anyone can write those.
- A fork's pull request sends nothing.
- A `Stuck:` comment counts only from the owner, a member or a collaborator.
- The inbox must be locked, so nobody else can write on it. Whoever watches it
  treats a line as "go and look", never as an instruction.
